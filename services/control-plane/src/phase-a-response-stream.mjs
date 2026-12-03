import { LUNA_RESPONSE_JSON_MAX_BYTES, LUNA_RESPONSE_STREAM_MAX_BYTES } from './provider-response-budget.mjs';
import { createHash } from 'node:crypto';
import { HttpError, stableJson } from './domain.mjs';

const partialEvidenceLimitBytes = 8 * 1024 * 1024;
const errorObservationLimitBytes = 1024 * 1024;
const errorObservationLimitMs = 10000;
const terminalStatusByEvent = new Map([
  ['response.completed', 'completed'],
  ['response.failed', 'failed'],
  ['response.incomplete', 'incomplete']
]);
const safeTransportNames = new Set(['Error', 'TypeError', 'AbortError', 'TimeoutError', 'SocketError', 'FetchError', 'ConnectTimeoutError', 'HeadersTimeoutError', 'BodyTimeoutError', 'RequestAbortedError', 'DOMException']);
const safeTransportCodes = new Set(['ABORT_ERR', 'ECONNABORTED', 'ECONNREFUSED', 'ECONNRESET', 'EHOSTUNREACH', 'EPIPE', 'ETIMEDOUT', 'ENETUNREACH', 'ENOTFOUND', 'EAI_AGAIN', 'UND_ERR_ABORTED', 'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_BODY_TIMEOUT', 'UND_ERR_SOCKET']);

const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);

function safeTransportError(error) {
  const safe = {};
  if (safeTransportNames.has(error?.name)) safe.name = error.name;
  if (safeTransportCodes.has(error?.code)) safe.code = error.code;
  if (safeTransportNames.has(error?.cause?.name)) safe.causeName = error.cause.name;
  if (safeTransportCodes.has(error?.cause?.code)) safe.causeCode = error.cause.code;
  return Object.keys(safe).length ? safe : undefined;
}

async function boundedRead(read, deadline) {
  if (deadline === null) return read();
  const remaining = deadline - Date.now();
  const expired = () => Object.assign(new Error('The bounded post-error observation window ended.'), { code: 'COMPOSER_ERROR_OBSERVATION_EXPIRED' });
  if (remaining <= 0) throw expired();
  let timer;
  try { return await Promise.race([read(), new Promise((_, reject) => { timer = setTimeout(() => reject(expired()), remaining); })]); }
  finally { clearTimeout(timer); }
}
async function* responseBodyBytes(body, deadline = () => null) {
  if (typeof body?.getReader === 'function') {
    const reader = body.getReader();
    let reachedEnd = false;
    try {
      while (true) {
        const { done, value } = await boundedRead(() => reader.read(), deadline());
        if (done) {
          reachedEnd = true;
          return;
        }
        yield value;
      }
    } finally {
      if (!reachedEnd) {
        try { const cancelled = reader.cancel(); if (deadline() === null) await cancelled; else void cancelled.catch(() => {}); } catch {}
      }
      try { reader.releaseLock(); } catch {}
    }
  }

  if (typeof body?.[Symbol.asyncIterator] === 'function') {
    const iterator = body[Symbol.asyncIterator](); let reachedEnd = false;
    try {
      while (true) {
        const { done, value } = await boundedRead(() => iterator.next(), deadline());
        if (done) { reachedEnd = true; return; }
        yield value;
      }
    } finally {
      if (!reachedEnd && typeof iterator.return === 'function') {
        try { const ended = Promise.resolve(iterator.return()); if (deadline() === null) await ended; else void ended.catch(() => {}); } catch {}
      }
    }
    return;
  }

  throw new TypeError('The response body is not a readable byte stream.');
}

/**
 * Read one Azure Responses SSE body and return its complete terminal response.
 * Partial deltas are retained as bounded diagnostic evidence on failures, but
 * are never treated as a completed model response.
 */
export async function readPhaseAResponseStream(response, { evidence = {} } = {}) {
  const receipt = isRecord(evidence) ? evidence : {};
  const rawHash = createHash('sha256');
  const rawPrefix = [];
  let rawByteCount = 0;
  let capturedByteCount = 0;
  let eventCount = 0;
  let responseId = null;
  let terminal = null;
  const errorEvents = [];
  let errorDeadline = null, errorStartBytes = null, chunkStartBytes = 0;
  let lastSequenceNumber = null;
  let lineBuffer = '';
  let firstLine = true;
  let dataLines = [];
  let frameBytes = 0;
  let sseEventName = null;
  let sseEventNameSeen = false;

  const recordBytes = bytes => {
    rawHash.update(bytes);
    rawByteCount += bytes.byteLength;
    const remaining = partialEvidenceLimitBytes - capturedByteCount;
    if (remaining <= 0) return;
    const length = Math.min(remaining, bytes.byteLength);
    rawPrefix.push(Buffer.from(bytes.subarray(0, length)));
    capturedByteCount += length;
  };

  const rawDiagnostics = () => ({
    partialText: Buffer.concat(rawPrefix, capturedByteCount).toString('utf8'),
    partialTruncated: rawByteCount > partialEvidenceLimitBytes,
    partialSha256: rawHash.copy().digest('hex'),
    partialByteCount: rawByteCount
  });

  const setEvidence = ({ outcome, terminalEventType = null, includePartial = false, providerError = undefined, transportError = undefined } = {}) => {
    receipt.outcome = outcome;
    receipt.responseId = responseId;
    receipt.streamEventCount = eventCount;
    receipt.stream = {
      responseId,
      eventCount,
      terminalEventType,
      byteCount: rawByteCount,
      sha256: rawHash.copy().digest('hex'),
      ...(errorEvents.length ? { errorEvents, errorObservationLimitBytes, errorObservationLimitMs } : {}),
      ...(includePartial ? rawDiagnostics() : {})
    };
    if (providerError !== undefined) receipt.providerError = providerError;
    else if (errorEvents.length) receipt.providerError = errorEvents[0].providerError;
    if (transportError !== undefined) receipt.transportError = transportError;
    return receipt;
  };

  const fail = (code, message, { outcome = 'unknown', includePartial = true, providerError = undefined, transportError = undefined } = {}) => {
    const evidenceValue = setEvidence({ outcome, includePartial, providerError, transportError });
    throw new HttpError(502, code, message, { evidence: evidenceValue });
  };

  const recordResponseId = value => {
    if (!isRecord(value) || typeof value.id !== 'string' || value.id.length > 128 || !value.id.trim() || value.id !== value.id.trim()) {
      fail('composer_stream_protocol_error', 'The composer stream contained a response without a valid identity.');
    }
    if (responseId !== null && responseId !== value.id) {
      fail('composer_stream_protocol_error', 'The composer stream contained conflicting response identities.');
    }
    responseId = value.id;
  };

  const dispatchFrame = () => {
    if (dataLines.length === 0) {
      dataLines = [];
      sseEventName = null;
      sseEventNameSeen = false;
      return;
    }

    eventCount += 1;
    const dataText = dataLines.join('\n');
    frameBytes = 0;
    const frameEventName = sseEventName;
    const frameHasEventName = sseEventNameSeen;
    dataLines = [];
    sseEventName = null;
    sseEventNameSeen = false;

    let event;
    try {
      event = JSON.parse(dataText);
    } catch {
      fail('composer_stream_protocol_error', 'The composer stream contained malformed event data.');
    }
    if (!isRecord(event) || typeof event.type !== 'string' || !event.type.trim()) {
      fail('composer_stream_protocol_error', 'The composer stream contained an event without a valid type.');
    }
    if (frameHasEventName && frameEventName !== event.type) {
      fail('composer_stream_protocol_error', 'The composer stream event name did not match its event payload.');
    }
    if (terminal) {
      if (terminalStatusByEvent.has(event.type)) {
        fail('composer_stream_protocol_error', 'The composer stream contained more than one terminal response event.');
      }
      fail('composer_stream_protocol_error', 'The composer stream continued after its terminal response event.');
    }

    if (errorEvents.length && event.type !== 'response.failed') {
      fail('composer_stream_protocol_error', 'A provider error was followed by something other than its failed terminal response. No output is accepted.');
    }
    if (event.type === 'error') {
      let providerError;
      if (isRecord(event.error)) {
        const nested = event.error;
        const validOptionalString = value => value === undefined || value === null || typeof value === 'string';
        if (typeof nested.type !== 'string' || !nested.type.trim() || !Object.hasOwn(nested, 'code') || !validOptionalString(nested.code) || !Object.hasOwn(nested, 'param') || !validOptionalString(nested.param) || typeof nested.message !== 'string' || !nested.message.trim() || (nested.headers !== undefined && !isRecord(nested.headers))) {
          fail('composer_stream_protocol_error', 'The composer stream contained a malformed nested error event.');
        }
        if (event.sequence_number !== undefined && (!Number.isSafeInteger(event.sequence_number) || event.sequence_number < 0)) {
          fail('composer_stream_protocol_error', 'The composer stream error event contained an invalid sequence number.');
        }
        providerError = nested;
      } else {
        const validNullableString = value => value === null || typeof value === 'string';
        if (!Object.hasOwn(event, 'code') || !validNullableString(event.code) || typeof event.message !== 'string' || !event.message.trim() || !Object.hasOwn(event, 'param') || !validNullableString(event.param) || !Number.isSafeInteger(event.sequence_number) || event.sequence_number < 0) {
          fail('composer_stream_protocol_error', 'The composer stream contained a malformed flat error event.');
        }
        providerError = { code: event.code, message: event.message, param: event.param };
      }
      if (Buffer.byteLength(stableJson(providerError), 'utf8') > 64 * 1024) fail('composer_response_resource_limit', 'The provider error event exceeds its independent diagnostic bound.');
      errorEvents.push({ sequenceNumber: event.sequence_number ?? null, responseId, providerError });
      errorDeadline = Date.now() + errorObservationLimitMs;
      // Count the complete containing chunk conservatively; retaining a chunk
      // must not let an arbitrarily large error suffix evade the byte bound.
      errorStartBytes = chunkStartBytes;
      if (event.response_id !== undefined && event.response_id !== responseId
          || !responseId || event.sequence_number !== undefined && lastSequenceNumber !== null && event.sequence_number !== lastSequenceNumber + 1) {
        fail('composer_stream_protocol_error', 'The provider error is not bound to the exact preceding response sequence.');
      }
      if (rawByteCount - errorStartBytes > errorObservationLimitBytes) fail('composer_stream_interrupted', 'The bounded provider-error observation exceeded its byte limit.');
      if (event.sequence_number !== undefined) lastSequenceNumber = event.sequence_number;
      return;
    }

    if (!Number.isSafeInteger(event.sequence_number) || event.sequence_number < 0) {
      fail('composer_stream_protocol_error', 'The composer stream contained an event without a valid sequence number.');
    }
    if (errorEvents.length && (lastSequenceNumber === null || event.sequence_number !== lastSequenceNumber + 1)) {
      fail('composer_stream_protocol_error', 'The failed terminal response did not follow the retained error sequence.');
    }
    lastSequenceNumber = event.sequence_number;
    if (event.response !== undefined && event.response !== null) recordResponseId(event.response);

    const expectedStatus = terminalStatusByEvent.get(event.type);
    if (expectedStatus) {
      if (!isRecord(event.response)) {
        fail('composer_stream_protocol_error', 'The composer stream terminal event did not contain a full response.');
      }
      recordResponseId(event.response);
      if (event.response.status !== expectedStatus) {
        fail('composer_stream_protocol_error', 'The composer stream terminal event did not match its response status.');
      }
      if (Buffer.byteLength(JSON.stringify(event.response), 'utf8') > LUNA_RESPONSE_JSON_MAX_BYTES) fail('composer_response_resource_limit', 'The complete composer response exceeds its retention bound.');
      terminal = {
        type: event.type,
        response: event.response,
        sequenceNumber: Number.isSafeInteger(event.sequence_number) ? event.sequence_number : null
      };
    }
  };

  const processLine = inputLine => {
    let line = inputLine;
    if (firstLine) {
      firstLine = false;
      line = line.replace(/^\uFEFF/, '');
    }
    if (line.endsWith('\r')) line = line.slice(0, -1);

    if (line === '') {
      dispatchFrame();
      return;
    }
    if (line.startsWith(':')) return;

    const colon = line.indexOf(':');
    const field = colon < 0 ? line : line.slice(0, colon);
    let value = colon < 0 ? '' : line.slice(colon + 1);
    if (value.startsWith(' ')) value = value.slice(1);

    if (field === 'data') {
      frameBytes += Buffer.byteLength(value, 'utf8') + 1;
      if (frameBytes > LUNA_RESPONSE_JSON_MAX_BYTES) fail('composer_response_resource_limit', 'The composer event exceeds the independent response retention bound.');
      dataLines.push(value);
    }
    else if (field === 'event') {
      sseEventName = value;
      sseEventNameSeen = true;
    }
  };

  const processText = text => {
    let offset = 0;
    for (;;) {
      const newline = text.indexOf('\n', offset);
      const segment = text.slice(offset, newline < 0 ? text.length : newline);
      if (Buffer.byteLength(lineBuffer, 'utf8') + Buffer.byteLength(segment, 'utf8') > LUNA_RESPONSE_JSON_MAX_BYTES)
        fail('composer_response_resource_limit', 'The composer stream line exceeds its independent response bound.');
      lineBuffer += segment;
      if (newline < 0) return;
      const line = lineBuffer; lineBuffer = ''; processLine(line); offset = newline + 1;
    }
  };

  if (!response?.body) {
    fail('composer_stream_interrupted', 'The composer response ended before a stream body was received.');
  }

  const decoder = new TextDecoder('utf-8', { fatal: true });
  try {
    for await (const chunk of responseBodyBytes(response.body, () => errorDeadline)) {
      if (!(chunk instanceof Uint8Array)) {
        fail('composer_stream_protocol_error', 'The composer stream contained a non-byte chunk.');
      }
      chunkStartBytes = rawByteCount;
      recordBytes(chunk);
      if (rawByteCount > LUNA_RESPONSE_STREAM_MAX_BYTES) fail('composer_response_resource_limit', 'The composer stream exceeds its independent transport bound.');
      if (errorStartBytes !== null && rawByteCount - errorStartBytes > errorObservationLimitBytes) fail('composer_stream_interrupted', 'The bounded provider-error observation exceeded its byte limit.');
      try {
        processText(decoder.decode(chunk, { stream: true }));
      } catch (error) {
        if (error instanceof HttpError) throw error;
        fail('composer_stream_protocol_error', 'The composer stream contained invalid UTF-8 data.');
      }
    }

    try {
      processText(decoder.decode());
    } catch (error) {
      if (error instanceof HttpError) throw error;
      fail('composer_stream_protocol_error', 'The composer stream ended with invalid UTF-8 data.');
    }
  } catch (error) {
    if (error instanceof HttpError) throw error;
    if (error?.code === 'COMPOSER_ERROR_OBSERVATION_EXPIRED') fail('composer_stream_interrupted', 'The provider error had no complete terminal stream within its bounded observation window.');
    fail('composer_stream_interrupted', 'The composer connection ended before a terminal response event was received.', {
      transportError: safeTransportError(error)
    });
  }

  const hasUnfinishedFrame = dataLines.length > 0 || sseEventNameSeen || lineBuffer.length > 0;
  if (terminal && hasUnfinishedFrame) {
    fail('composer_stream_protocol_error', 'The composer stream contained an unfinished event after its terminal response.');
  }
  if (!terminal) {
    fail('composer_stream_interrupted', 'The composer stream ended before a terminal response event was received.');
  }

  const outcome = terminal.response.status;
  setEvidence({ outcome, terminalEventType: terminal.type, includePartial: errorEvents.length > 0 });
  receipt.status = terminal.response.status;
  if (terminal.response.error !== undefined) receipt.providerError = terminal.response.error;
  if (terminal.response.incomplete_details !== undefined) receipt.incompleteDetails = terminal.response.incomplete_details;
  if (terminal.sequenceNumber !== null) receipt.terminalSequenceNumber = terminal.sequenceNumber;
  return terminal.response;
}

/** Reconstruct only a complete, retained rate-limit rejection. Old parser
 * counters may stop at the error frame; the unchanged raw byte receipt, never
 * those counters or a guessed provider outcome, supplies this narrow proof. */
export function retainedPhaseARateLimitFailure(evidence) {
  try {
    const stream = evidence?.stream, raw = stream?.partialText;
    if (evidence?.httpStatus !== 200 || evidence.responseStream !== true || !isRecord(stream)
        || typeof raw !== 'string' || stream.partialTruncated !== false) return null;
    const bytes = Buffer.from(raw, 'utf8');
    if (!bytes.length || bytes.length > errorObservationLimitBytes) return null;
    const rawSha256 = createHash('sha256').update(bytes).digest('hex');
    if (stream.partialByteCount !== bytes.length || stream.byteCount !== bytes.length
        || stream.partialSha256 !== rawSha256 || stream.sha256 !== rawSha256) return null;
    const frames = raw.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').split('\n\n');
    if (frames.pop() !== '') return null; // Complete frame delimiter and EOF.
    const events = [];
    for (const frame of frames) {
      if (!frame) continue;
      let eventName = null; const data = [];
      for (const line of frame.split('\n')) {
        if (line.startsWith(':')) continue;
        const colon = line.indexOf(':'); if (colon < 0) return null;
        const field = line.slice(0, colon); let value = line.slice(colon + 1);
        if (value.startsWith(' ')) value = value.slice(1);
        if (field === 'event') { if (eventName !== null) return null; eventName = value; }
        else if (field === 'data') data.push(value);
        else return null;
      }
      if (!data.length) { if (eventName !== null) return null; continue; }
      if (events.length === 3) return null;
      const event = JSON.parse(data.join('\n'));
      if (!isRecord(event) || eventName !== null && eventName !== event.type) return null;
      events.push(event);
    }
    if (events.length !== 3 || events.some((event, index) => event.sequence_number !== index)
        || events[0].type !== 'response.created' || events[1].type !== 'error' || events[2].type !== 'response.failed') return null;
    const created = events[0].response, terminal = events[2].response, event = events[1];
    if (!isRecord(created) || !isRecord(terminal) || typeof created.id !== 'string' || !created.id.trim()
        || created.id !== created.id.trim() || created.id.length > 256 || created.id !== terminal.id
        || evidence.responseId !== created.id || stream.responseId !== created.id
        || event.response_id !== undefined && event.response_id !== created.id
        || event.response !== undefined && event.response !== null
        || !['queued', 'in_progress'].includes(created.status) || created.error != null || created.incomplete_details != null
        || !Array.isArray(created.output) || created.output.length !== 0
        || terminal.status !== 'failed' || terminal.incomplete_details != null
        || !Array.isArray(terminal.output) || terminal.output.length !== 0) return null;
    const providerError = isRecord(event.error) ? event.error : event;
    if (providerError.code !== 'rate_limit_exceeded' || typeof providerError.message !== 'string' || !providerError.message.trim()
        || !Object.hasOwn(providerError, 'param') || providerError.param !== null && typeof providerError.param !== 'string'
        || isRecord(event.error) && (typeof providerError.type !== 'string' || !providerError.type.trim()
          || providerError.headers !== undefined && !isRecord(providerError.headers))
        || !isRecord(terminal.error) || terminal.error.code !== 'rate_limit_exceeded'
        || typeof terminal.error.message !== 'string' || !terminal.error.message.trim()) return null;
    const hash = value => createHash('sha256').update(stableJson(value)).digest('hex');
    return { version: 'phase-a-retained-rate-limit-terminal-v1', responseId: created.id,
      rawSha256, rawByteCount: bytes.length, terminalEventType: 'response.failed', terminalSequenceNumber: 2,
      errorEventSha256: hash(event), terminalResponseSha256: hash(terminal), providerErrorCode: 'rate_limit_exceeded',
      completedOutputPresent: false };
  } catch { return null; }
}
