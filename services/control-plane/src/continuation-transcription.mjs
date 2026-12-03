import { HttpError, requireUuid, sha256Hex, stableJson } from './domain.mjs';
import { parseAuthorTranscriptionResponse, AUTHOR_TRANSCRIPTION_PROTOCOL } from './audio-transcription-author-response.mjs';
import { validateNativeYue2Abc } from './native-yue2-abc-validation.mjs';
import { parseMusicReferenceAbc } from './music-reference-abc.mjs';

const hash = value => sha256Hex(stableJson(value));
const same = (a, b) => typeof a === 'string' && typeof b === 'string' && a.toLowerCase() === b.toLowerCase();
const fail = (message, code = 'continuation_transcription_changed') => { throw new HttpError(409, code, message); };
const notes = abc => parseMusicReferenceAbc(Buffer.from(abc)).tracks.map(track => ({ id: track.id,
  events: track.events.map(event => ({ kind: event.kind, midi: event.midi ?? null, midiPitches: event.midiPitches ?? null,
    startQuarterNotes: event.startQuarterNotes, durationQuarterNotes: event.durationQuarterNotes })) }));

/** Header spelling is the only automatic projection. Music tokens, note clocks,
 * pickup and explicit padding are preserved. More complex incompatibility is a
 * precise blocker rather than a fabricated melody or another model invocation. */
export function normalizeContinuationAbcHeaders(original) {
  let abc = original.replace(/\r\n/g, '\n');
  const lines = abc.replace(/\n$/, '').split('\n');
  if (lines[0] === 'X:1' && !lines[1]?.startsWith('T:')) lines.splice(1, 0, 'T:');
  let header = true;
  for (let i = 0; i < lines.length; i++) {
    if (/^K:/.test(lines[i])) header = false;
    const match = /^V:\s*(Vocal|Ins)(?:\s+.*)?$/.exec(lines[i]);
    if (!match) continue;
    const name = match[1];
    if (header) {
      const declaration = name === 'Vocal' ? 'clef=treble name="Vocal Melody" snm="Vocal"' : 'clef=treble name="Ins Melody" snm="Inst."';
      const tail = lines[i].replace(/^V:\s*(Vocal|Ins)/, '').trim();
      if (tail && tail !== declaration) fail('Unqualified voice attributes cannot be discarded by header normalization.', 'continuation_native_notation_unsupported');
    } else if (lines[i].replace(/^V:\s*(Vocal|Ins)/, '').trim()) fail('Music voice switches cannot carry unverified attributes.');
    lines[i] = header ? name === 'Vocal' ? 'V: Vocal clef=treble name="Vocal Melody" snm="Vocal"' : 'V: Ins clef=treble name="Ins Melody" snm="Inst."' : `V: ${name}`;
  }
  abc = `${lines.join('\n')}\n`;
  if (stableJson(notes(abc)) !== stableJson(notes(original))) fail('Header normalization changed retained musical events.');
  return abc;
}

/** Mirror the pinned inspect_abc_score/fitting policy, not a guessed global
 * minimum. The native inspector uses the LAST standalone meter and tempo for
 * its whole-score estimate, including when the retained source changes meter. */
export function inspectContinuationScoreTiming(abc) {
  const checked = validateNativeYue2Abc(abc);
  if (checked.status !== 'validated') fail('Native duration admission requires valid source notation.', 'continuation_native_notation_unsupported');
  abc = abc.replace(/\r\n/g, '\n');
  const meters = [...abc.matchAll(/^M:([1-9][0-9]*)\/([1-9][0-9]*)$/gm)];
  const tempos = [...abc.matchAll(/^Q:1\/4=([1-9][0-9]*)$/gm)];
  const meter = meters.at(-1), bpm = Number(tempos.at(-1)[1]);
  // Keep the same operation order as generation.cpp:713–715, then :841–842.
  const nativeScoreSeconds = checked.barCount * Number(meter[1]) * 60 * 4 / (bpm * Number(meter[2]));
  const canonical = checked.nominalDurationSeconds.n / checked.nominalDurationSeconds.d;
  return { version: 'continuation-score-timing-v1', barCount: checked.barCount,
    nativeTimingBasis: 'last-standalone-meter-and-tempo', nativeScoreDurationSeconds: nativeScoreSeconds,
    nativeSecondsPerBar: nativeScoreSeconds / checked.barCount,
    canonicalTimelineDuration: checked.nominalDurationSeconds, canonicalTimelineDurationSeconds: canonical,
    nativeMinusCanonicalSeconds: nativeScoreSeconds - canonical,
    nativeCanonicalTimingAgree: Math.abs(nativeScoreSeconds - canonical) < 1e-6,
    nativeMeter: { numerator: Number(meter[1]), denominator: Number(meter[2]) }, nativeTempoBpm: bpm,
    nativeMeterChangeAdherenceVerified: false, exactAcousticClock: false };
}

export function continuationDurationPolicy({ abc, mode = 'abc_prefix', extension = {} }) {
  const timing = inspectContinuationScoreTiming(abc), minimum = timing.nativeSecondsPerBar;
  const requested = extension.durationSeconds ?? extension.naturalMaxSeconds ?? 180;
  const applies = mode === 'abc_prefix' && !(extension.targetBars > 0);
  if (applies && requested > 0 && requested < minimum) fail(
    `This source's native continuation planner adds at least one ${minimum}-second bar; the requested ${requested}-second new-score ceiling is shorter. The source and transcription remain saved; no continuation was dispatched.`,
    'continuation_native_bar_minimum');
  return { requestedAddedScoreCeilingSeconds: requested, nativeMinimumAddedScoreSeconds: minimum,
    nativeCeilingApplicable: applies, nativeTimingBasis: timing.nativeTimingBasis,
    nativeMeter: timing.nativeMeter, nativeTempoBpm: timing.nativeTempoBpm,
    exactRenderedDuration: false, semanticFrameRateHz: 25, decoderEndDeficitFrames: 64, noPosthocTrim: true };
}

export function compileContinuationConditioning({ songId, source, reference, attempt, conditioning = { mode: 'abc_prefix' }, expected = null }) {
  songId = requireUuid(songId, 'songId');
  const { id, contentHash, createdAt, ...body } = reference ?? {};
  requireUuid(id, 'transcriptionReferenceId');
  if (hash(body) !== contentHash || !same(reference.songId ?? reference.sourceAsset?.songId, songId)) fail('The source transcription reference changed or belongs to another Song.');
  if (expected && (!same(id, expected.transcriptionReferenceId) || contentHash !== expected.transcriptionContentHash
      || !same(reference.provenance?.transcriptionRequestId, expected.transcriptionRequestId))) fail('The requested transcription identity is stale.');
  const record = reference.transcription, { recordHash, ...recordBody } = record ?? {}, selection = record?.selection;
  if (!record || hash(recordBody) !== recordHash || record.kind !== 'audio_transcription'
      || !same(record.sourceAsset?.assetId, source.assetId) || !same(record.sourceAsset?.songId, songId)
      || record.sourceSha256 !== source.sha256 || record.sourceAsset?.sha256 !== source.sha256
      || Number(selection?.startSample) !== source.region.startSample || Number(selection?.endSample) !== source.region.endSample
      || selection?.sampleRateHz !== source.region.sampleRateHz || Number(record.decodedSource?.sampleCount) !== source.decodedSampleCount
      || sha256Hex(record.rawAbc ?? '') !== record.rawAbcSha256 || sha256Hex(record.currentAbc ?? '') !== record.currentAbcSha256) fail('The exact source/range/transcription record no longer matches.');
  const selectedIdentity = { sourceAsset: record.sourceAsset, sourceSha256: record.sourceSha256, selection: record.selection, decodedSource: record.decodedSource };
  if (hash(selectedIdentity) !== record.selectionHash || !/^[a-f0-9]{64}$/.test(record.extractionHash ?? '')) fail('Transcription source selection or extraction identity is invalid.');
  // Corrections remain valuable user data; they cannot inherit original event
  // mapping authentication without a separately qualified correction mapping.
  if (record.currentAbc !== record.rawAbc) fail('Corrected notation needs its own source-event mapping before native continuation.', 'continuation_corrected_notation_unmapped');
  const identity = attempt?.identity, preparation = identity?.options?.preparation;
  if (attempt?.status !== 'completed' || !attempt.result || !same(identity?.songId, songId)
      || !same(identity.requestId, reference.provenance?.transcriptionRequestId) || identity.sourceSha256 !== source.sha256
      || Number(identity.selection?.startSample) !== source.region.startSample || Number(identity.selection?.endSample) !== source.region.endSample
      || identity.selection?.sampleRateHz !== source.region.sampleRateHz || identity.options?.providerIdentity?.protocol !== AUTHOR_TRANSCRIPTION_PROTOCOL
      || preparation?.sourceSha256 !== source.sha256 || !same(preparation?.sourceAsset?.assetId, source.assetId)
      || !same(preparation?.sourceAsset?.songId, songId) || preparation.selectionHash !== record.selectionHash
      || preparation.timeOrigin !== 'relative-to-exact-source-selection' || preparation.originalPreserved !== true) fail('An authenticated completed transcription of this exact selected source is required.');
  const parsed = parseAuthorTranscriptionResponse(attempt.rawResponse ?? attempt.result.evidence?.rawResponse,
    { identity: identity.options.providerIdentity, preparedInput: { receipt: preparation } });
  if (!parsed.outcome.usable || parsed.usage.reportedInference.tokenSaturated || parsed.rawAbc !== record.rawAbc
      || parsed.evidence.projectionReportSha256 !== record.evidence?.projection?.reportSha256) fail('Completed transcription is incomplete or differs from the retained source-event projection.');
  const originalAbc = record.rawAbc, prefix = normalizeContinuationAbcHeaders(originalAbc), validation = validateNativeYue2Abc(prefix);
  if (validation.status !== 'validated') fail(`Source ABC cannot be passed to native continuation: ${validation.reason}`, 'continuation_native_notation_unsupported');
  let abc = prefix, mode = conditioning.mode;
  if (mode === 'complete_abc') {
    if (conditioning.totalScoreConfirmed !== true || typeof conditioning.abc !== 'string') fail('Complete ABC must describe the total source-plus-extension score.');
    abc = conditioning.abc;
    if (!abc.endsWith('\n')) fail('Complete native ABC must retain its terminal newline.');
    const complete = validateNativeYue2Abc(abc);
    if (complete.status !== 'validated') fail(complete.reason, 'continuation_native_notation_unsupported');
    const n = complete.nominalDurationSeconds, sourceSeconds = (source.region.endSample - source.region.startSample) / source.region.sampleRateHz;
    if (n.n / n.d <= sourceSeconds) fail('Complete ABC does not extend beyond the selected recording.');
  } else if (mode !== 'abc_prefix') fail('Exactly one ABC conditioning path is required.');
  const durationPolicy = continuationDurationPolicy({ abc: prefix, mode, extension: expected?.extension });
  const report = parsed.evidence.projectionReport;
  return { schemaVersion: 'serviceroad.continuation.conditioning.v1', mode, abc, sha256: sha256Hex(abc), symbolicMode: 'full',
    ...(mode === 'complete_abc' ? { totalScoreConfirmed: true } : {}),
    source: structuredClone(source), referenceId: id, referenceContentHash: contentHash, transcriptionRequestId: identity.requestId,
    extractionHash: record.extractionHash, transcriptionRecordHash: recordHash, rawResponseSha256: parsed.evidence.rawResponse.bodySha256,
    originalAbc, originalAbcSha256: record.rawAbcSha256, prefixAbc: prefix, prefixAbcSha256: sha256Hex(prefix),
    transformation: { version: 'native-vocal-ins-header-normalization-v1', originalSha256: record.rawAbcSha256,
      outputSha256: sha256Hex(prefix), musicalEventsUnchanged: true, pickupRemoved: false, inventedPadding: false },
    timeOrigin: preparation.timeOrigin, notationLeadingQuarterNotes: report.notationLeadingQuarterNotes,
    notationPadding: structuredClone(report.notationPadding ?? []), projectionExtentSeconds: report.projectionExtentSeconds,
    projectionReportSha256: parsed.evidence.projectionReportSha256, losses: structuredClone(report.losses),
    sourceDurationSeconds: (source.region.endSample - source.region.startSample) / source.region.sampleRateHz,
    durationPolicy,
    claims: { semanticPrefixFromText: false, exactAcousticClock: false, musicalAcceptance: false, acousticSeam: false } };
}
