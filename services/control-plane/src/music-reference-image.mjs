import { assertComposerDispatchEnabled } from './provider-dispatch.mjs';
import { createHash } from 'node:crypto';
import { invokePhaseALuna } from './phase-a-provider.mjs';
import { rational } from './music-reference-rational.mjs';
import { sha256Hex, stableJson } from './domain.mjs';

const IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp']);

export const lunaImageScoreSchema = Object.freeze({
  type: 'object',
  additionalProperties: false,
  properties: {
    pageNumber: { type: 'integer', minimum: 1 },
    status: { type: 'string', enum: ['readable', 'partially_readable', 'unreadable'] },
    measures: {
      type: 'array',
      maxItems: 128,
      items: {
        type: 'object',
        additionalProperties: false,
        properties: {
          measureNumber: { type: 'integer', minimum: 1 },
          staff: { type: 'string' },
          bounds: { $ref: '#/$defs/bounds' },
          events: {
            type: 'array',
            maxItems: 256,
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                kind: { type: 'string', enum: ['note', 'rest', 'chord'] },
                pitchName: { type: ['string', 'null'] },
                midi: { type: ['integer', 'null'], minimum: 0, maximum: 127 },
                chordSymbol: { type: ['string', 'null'] },
                midiPitches: { type: 'array', items: { type: 'integer', minimum: 0, maximum: 127 }, maxItems: 12 },
                startWholeNotes: { $ref: '#/$defs/rational' },
                durationWholeNotes: { $ref: '#/$defs/rational' },
                bounds: { $ref: '#/$defs/bounds' },
                confidence: { type: 'number', minimum: 0, maximum: 1 },
                ambiguity: { type: ['string', 'null'] }
              },
              required: ['kind', 'pitchName', 'midi', 'chordSymbol', 'midiPitches', 'startWholeNotes', 'durationWholeNotes', 'bounds', 'confidence', 'ambiguity']
            }
          },
          ambiguity: { type: ['string', 'null'] }
        },
        required: ['measureNumber', 'staff', 'bounds', 'events', 'ambiguity']
      }
    },
    ambiguities: { type: 'array', items: { type: 'string' }, maxItems: 128 }
  },
  required: ['pageNumber', 'status', 'measures', 'ambiguities'],
  $defs: {
    rational: {
      type: 'object', additionalProperties: false,
      properties: { numerator: { type: 'integer', minimum: 0 }, denominator: { type: 'integer', minimum: 1 } },
      required: ['numerator', 'denominator']
    },
    bounds: {
      type: 'object', additionalProperties: false,
      properties: { x: { type: 'number', minimum: 0, maximum: 1 }, y: { type: 'number', minimum: 0, maximum: 1 }, width: { type: 'number', minimum: 0, maximum: 1 }, height: { type: 'number', minimum: 0, maximum: 1 } },
      required: ['x', 'y', 'width', 'height']
    }
  }
});

export const lunaImageScoreInstructions = [
  'Extract only visible musical notation from this one score page for a human to review.',
  'Do not infer or complete obscured notes, measures, meter, key, lyrics, tempo, repeats, or missing symbols.',
  'Return coordinates normalized to the page image in the range 0 to 1, with a separate page and printed measure number for every event.',
  'Use exact rational whole-note onset and duration only when the notation is legible; otherwise omit the event and describe the ambiguity.',
  'Do not claim that a score was heard or rendered. Every result remains an unapproved extraction suggestion.'
].join(' ');

function positiveRational(value, path, allowZero = true) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new TypeError(`${path} must be a rational pair.`);
  const numerator = Number(value.numerator);
  const denominator = Number(value.denominator);
  if (!Number.isSafeInteger(numerator) || numerator < (allowZero ? 0 : 1) || !Number.isSafeInteger(denominator) || denominator < 1) {
    throw new TypeError(`${path} must contain non-negative integer numerator and positive integer denominator.`);
  }
  const divisor = (a, b) => { while (b) [a, b] = [b, a % b]; return a || 1; };
  const common = divisor(numerator, denominator);
  return rational(numerator / common, denominator / common);
}

function validateBounds(bounds, path) {
  if (!bounds || typeof bounds !== 'object' || Array.isArray(bounds)) throw new TypeError(`${path} must contain normalized page coordinates.`);
  const normalized = {};
  for (const key of ['x', 'y', 'width', 'height']) {
    const value = bounds[key];
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1) throw new TypeError(`${path}.${key} must be in [0,1].`);
    normalized[key] = Number(value.toFixed(6));
  }
  if (normalized.x + normalized.width > 1.000001 || normalized.y + normalized.height > 1.000001) throw new TypeError(`${path} extends beyond the page image.`);
  return normalized;
}

function normalizeValue(value, pageNumber) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new TypeError('Luna score result must be an object.');
  if (value.pageNumber !== pageNumber) throw new TypeError('Luna score result pageNumber does not match the requested page.');
  if (!['readable', 'partially_readable', 'unreadable'].includes(value.status)) throw new TypeError('Luna score result status is invalid.');
  if (!Array.isArray(value.measures) || value.measures.length > 128) throw new TypeError('Luna score result measures must be an array of at most 128 entries.');
  if (!Array.isArray(value.ambiguities) || value.ambiguities.length > 128 || value.ambiguities.some(item => typeof item !== 'string')) throw new TypeError('Luna score ambiguities must be strings.');
  const measures = value.measures.map((measure, index) => {
    if (!Number.isSafeInteger(measure.measureNumber) || measure.measureNumber < 1 || typeof measure.staff !== 'string') throw new TypeError(`measures[${index}] must retain a printed measure number and staff label.`);
    if (!Array.isArray(measure.events) || measure.events.length > 256) throw new TypeError(`measures[${index}].events must be an array of at most 256 entries.`);
    return {
      pageNumber,
      measureNumber: measure.measureNumber,
      staff: measure.staff,
      bounds: validateBounds(measure.bounds, `measures[${index}].bounds`),
      ambiguity: measure.ambiguity == null ? null : String(measure.ambiguity),
      events: measure.events.map((event, eventIndex) => {
        if (!['note', 'rest', 'chord'].includes(event.kind)) throw new TypeError(`measures[${index}].events[${eventIndex}].kind is unsupported.`);
        const startWholeNotes = positiveRational(event.startWholeNotes, 'event.startWholeNotes');
        const durationWholeNotes = positiveRational(event.durationWholeNotes, 'event.durationWholeNotes', false);
        if (!Number.isFinite(event.confidence) || event.confidence < 0 || event.confidence > 1) throw new TypeError('Event confidence must be a number in [0,1].');
        if (event.kind === 'note' && !((Number.isInteger(event.midi) && event.midi >= 0 && event.midi <= 127) || (typeof event.pitchName === 'string' && event.pitchName.trim()))) {
          throw new TypeError('A note suggestion must contain a readable pitch name or MIDI pitch.');
        }
        const validMidiChord = Array.isArray(event.midiPitches) && event.midiPitches.length >= 2
          && event.midiPitches.every((pitch, pitchIndex, pitches) => Number.isInteger(pitch) && pitch >= 0 && pitch <= 127 && (!pitchIndex || pitch > pitches[pitchIndex - 1]));
        if (event.kind === 'chord' && !((typeof event.chordSymbol === 'string' && event.chordSymbol.trim()) || validMidiChord)) {
          throw new TypeError('A chord suggestion must contain a chord symbol or at least two MIDI pitches.');
        }
        return {
          kind: event.kind,
          pitchName: event.pitchName == null ? null : String(event.pitchName),
          midi: event.midi == null ? null : event.midi,
          chordSymbol: event.chordSymbol == null ? null : String(event.chordSymbol),
          midiPitches: Array.isArray(event.midiPitches) ? [...event.midiPitches] : [],
          startWholeNotes,
          durationWholeNotes,
          bounds: validateBounds(event.bounds, `measures[${index}].events[${eventIndex}].bounds`),
          confidence: Number(event.confidence.toFixed(4)),
          ambiguity: event.ambiguity == null ? null : String(event.ambiguity),
          sourceLocation: { page: pageNumber, measure: measure.measureNumber, staff: measure.staff }
        };
      })
    };
  });
  return { status: value.status, pageNumber, measures, ambiguities: value.ambiguities.map(item => item.slice(0, 500)) };
}

/** Create a multimodal GPT-6 Luna score-image request without performing a provider call. */
export function buildLunaImageScoreRequest({ imageBytes, contentType, sourceSha256, pageNumber, pageImageSha256 = null }) {
  if (!Buffer.isBuffer(imageBytes) && !(imageBytes instanceof Uint8Array)) throw new TypeError('imageBytes must contain the rasterized source page.');
  const mediaType = String(contentType || '').split(';')[0].trim().toLowerCase();
  if (!IMAGE_TYPES.has(mediaType)) throw new TypeError('Score image must be PNG, JPEG, or WebP.');
  if (imageBytes.length < 1 || imageBytes.length > 20 * 1024 * 1024) throw new TypeError('Score page image must be 1 byte to 20 MiB.');
  if (typeof sourceSha256 !== 'string' || !/^[0-9a-f]{64}$/i.test(sourceSha256)) throw new TypeError('sourceSha256 must identify the original linked score asset.');
  if (!Number.isSafeInteger(pageNumber) || pageNumber < 1 || pageNumber > 10_000) throw new TypeError('pageNumber must be a positive integer.');
  const actualPageHash = sha256Hex(Buffer.from(imageBytes));
  if (pageImageSha256 != null && pageImageSha256.toLowerCase() !== actualPageHash) throw new TypeError('pageImageSha256 does not match the raster image bytes.');
  const input = { kind: 'score_image_page', sourceSha256: sourceSha256.toLowerCase(), pageNumber, pageImageSha256: actualPageHash, contentType: mediaType };
  const content = [
    { type: 'input_text', text: stableJson(input) },
    { type: 'input_image', image_url: `data:${mediaType};base64,${Buffer.from(imageBytes).toString('base64')}` }
  ];
  return { model: 'gpt-6-luna', reasoningEffort: 'max', store: false, instructions: lunaImageScoreInstructions, input, schema: lunaImageScoreSchema, content, pageImageSha256: actualPageHash };
}

/** Invoke the injected Phase A Luna provider for one raster page; retain evidence and review locations. */
export async function extractLunaScorePage(request, { invoke = invokePhaseALuna } = {}) {
  assertComposerDispatchEnabled();
  if (typeof invoke !== 'function') throw new TypeError('invoke must be the Phase A Luna provider adapter.');
  const result = await invoke({
    instructions: request.instructions,
    input: request.input,
    schema: request.schema,
    content: request.content
  });
  const evidence = result?.evidence;
  if (!evidence || typeof evidence !== 'object') throw new TypeError('Provider response must include retained request/response evidence.');
  const evidenceJson = stableJson(evidence);
  const evidenceSha256 = createHash('sha256').update(evidenceJson).digest('hex');
  let normalized;
  try { normalized = normalizeValue(result?.value, request.input.pageNumber); }
  catch (error) {
    error.providerEvidence = evidence;
    error.providerEvidenceSha256 = evidenceSha256;
    error.pageNumber = request.input.pageNumber;
    throw error;
  }
  return {
    schemaVersion: 1,
    kind: 'score_page_extraction',
    sourceSha256: request.input.sourceSha256,
    pageNumber: request.input.pageNumber,
    pageImageSha256: request.pageImageSha256,
    model: 'gpt-6-luna',
    reasoningEffort: 'max',
    extraction: normalized,
    providerEvidence: evidence,
    providerEvidenceSha256: evidenceSha256,
    reviewState: 'needs_review',
    claims: { exactSourcePreserved: true, exactScoreTranscribed: false, humanMusicalReviewRecorded: false }
  };
}

export async function analyzeLunaScoreImagePage(options, dependencies) {
  const request = buildLunaImageScoreRequest(options);
  return extractLunaScorePage(request, dependencies);
}
