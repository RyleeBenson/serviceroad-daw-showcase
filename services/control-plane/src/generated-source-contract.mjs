import { HttpError, sha256Hex, stableJson } from './domain.mjs';
import { validateSourceSampleMapping } from './source-sample-profile.mjs';
import { RAW_STYLE_POLICY, stylePolicyLimit } from './request-style-policy.mjs';
import { compilePitchedSourceCaptureAbc } from './source-capture-abc.mjs';
import { compileConventionalPitchedSourceCaptureAbc } from './source-capture-abc-v2.mjs';

const VERSION = 'generated-performer-source-v1';
const LEGACY_PITCHED_VERSION = 'generated-performer-source-pitched-abc-v2';
const PITCHED_VERSION = 'generated-performer-source-pitched-abc-v3';
const hash = value => sha256Hex(stableJson(value));
const fail = message => { throw new HttpError(409, 'generated_source_contract_unsupported', message); };
const clone = value => structuredClone(value);

/** Server-only derivation from an already validated saved Plan. This is a
 * request for an instrument candidate, never a source-isolation certificate. */
export function deriveGeneratedSourceContract({ plan, step }) {
  if (step?.operation?.kind !== 'generate_recording') return null;
  // Fresh plans distinguish music from a capture ingredient. Dependency shape
  // is not permission to rewrite a riff into one isolated note and silence.
  // Keep version 1 semantics intact for exact retained-request recovery.
  // Every Plan from v2 on declares generationPurpose (audio-plan-contract validates it).
  if (Number.isSafeInteger(plan?.schemaVersion) && plan.schemaVersion >= 2) {
    if (step.generationPurpose === 'musical_candidate') return null;
    if (step.generationPurpose !== 'instrument_source') fail('The generation purpose is missing or changed.');
  } else if (plan?.schemaVersion !== 1) fail('Unknown generated-source Plan version.');
  const consumers = plan.steps.filter(item => item.operation?.kind === 'perform_composed_part'
    && item.operation.soundSource?.kind === 'step_output' && item.operation.soundSource.stepId === step.id);
  if (!consumers.length) return null;
  const savedStep = plan.steps.find(item => item.id === step.id);
  if (!savedStep || hash(savedStep) !== hash(step)) fail('The instrument source must be the exact saved generation step.');
  if (!step.operation.instrumental) fail('This source performer requires an instrumental note or hit; the saved vocal request was not changed.');
  const durationSeconds = step.operation.durationSeconds;
  if (!Number.isFinite(durationSeconds) || durationSeconds < 4 || durationSeconds > 30)
    fail('A generated instrument source must fit the existing 4–30 second generation and source-analysis envelope. The saved duration was not shortened.');
  const mappings = consumers.map(item => ({ stepId: item.id, sampleIntent: validateSourceSampleMapping(item.operation.sampleIntent) }));
  const kind = mappings[0].sampleIntent.kind;
  if (mappings.some(item => item.sampleIntent.kind !== kind)) fail('The same generated source cannot serve incompatible pitched and percussion source requests.');
  let requestedRootMidi = null, allowableRootMidi = null, hitName = null;
  if (kind === 'pitched') {
    // The actual estimator searches 32–2000 Hz. This request chooses a root
    // within that range and every consumer's allowed transposition interval.
    let low = 24, high = 95;
    for (const { sampleIntent: mapping } of mappings) {
      for (const note of mapping.supportedMidiNotes) {
        low = Math.max(low, note - mapping.maxTransposeSemitones);
        high = Math.min(high, note + mapping.maxTransposeSemitones);
      }
    }
    if (low > high) fail('These saved parts have no common measurable source pitch within all requested transposition limits. Choose compatible source requirements rather than silently changing the parts.');
    allowableRootMidi = { minimum: low, maximum: high };
    requestedRootMidi = Math.round((low + high) / 2);
  } else {
    hitName = mappings[0].sampleIntent.hitName;
    if (mappings.some(item => item.sampleIntent.hitName !== hitName)) fail('The same generated hit has incompatible named percussion roles. Separate sound sources are required.');
  }
  // Reserve the selector's 80 ms quiet close, a 10 ms envelope alignment,
  // one 40 ms semantic frame and the native 64/48000-second decoder edge.
  // This is advisory output planning, not fabricated silence or a new gate.
  const trailingQuietSeconds = Math.ceil((0.08 + 0.01 + 0.04 + 64 / 48000) * 25) / 25;
  const decayCompleteBySeconds = Math.round((Math.min(durationSeconds, kind === 'pitched' ? 10 : 5) - trailingQuietSeconds) * 1000) / 1000;
  const requestedReleaseBySeconds = kind === 'pitched' ? Math.floor(decayCompleteBySeconds * 500) / 1000 : null;
  const captureScore = kind === 'pitched' ? compileConventionalPitchedSourceCaptureAbc({ rootMidi: requestedRootMidi,
    durationSeconds, releaseBySeconds: requestedReleaseBySeconds }) : null;
  const body = { version: captureScore ? PITCHED_VERSION : VERSION, planSha256: hash(plan), sourceStepId: step.id, operationSha256: hash(step.operation),
    consumers: mappings.map(item => ({ ...clone(item), sampleIntentSha256: hash(item.sampleIntent) })),
    kind, allowableRootMidi, requestedRootMidi, hitName, durationSeconds,
    window: { requestedReleaseBySeconds,
      requestedDecayCompleteBySeconds: decayCompleteBySeconds, requestedTrailingQuietSeconds: trailingQuietSeconds,
      measuredSelectorQuietSeconds: 0.08, originalMaximumPreserved: true },
    sampling: { semantic_min_tokens: 0, semantic_max_tokens: Math.floor(durationSeconds * 25) },
    ...(captureScore ? { captureScore } : {}),
    claims: { conditioning: captureScore ? 'supplied_native_single_note_rest_abc_and_text' : 'text_requested_single_event', rootPurpose: 'source_capture_only', compositionKeyChanged: false, isolatedInstrumentVerified: false,
      naturalEndingVerified: false, sampleSuitability: 'measurement_required', paddingAllowed: false, fadeAllowed: false } };
  return { ...body, contractSha256: hash(body) };
}

/** Preserve all prior transmitted direction; fail instead of clipping it to
 * fit the provider. The actual sampler and native audition remain mandatory. */
function assertGeneratedSourceContract(contract) {
  const { contractSha256, ...body } = contract ?? {};
  if (![VERSION, LEGACY_PITCHED_VERSION, PITCHED_VERSION].includes(body.version) || contractSha256 !== hash(body)) fail('The generated-source conditioning contract has changed.');
  if ([LEGACY_PITCHED_VERSION, PITCHED_VERSION].includes(body.version)) {
    const compiler = body.version === LEGACY_PITCHED_VERSION ? compilePitchedSourceCaptureAbc : compileConventionalPitchedSourceCaptureAbc;
    const expected = compiler({ rootMidi: contract.requestedRootMidi,
      durationSeconds: contract.durationSeconds, releaseBySeconds: contract.window.requestedReleaseBySeconds });
    if (contract.kind !== 'pitched' || stableJson(expected) !== stableJson(contract.captureScore))
      fail('The supplied source capture score differs from the exact admitted root and window.');
  } else if (contract.captureScore !== undefined) fail('A historical text-source contract cannot gain new score conditioning.');
}

function sourceDirectionSuffix(contract) {
  const rootName = contract.kind === 'pitched' ? `${['C','C#','D','D#','E','F','F#','G','G#','A','A#','B'][contract.requestedRootMidi % 12]}${Math.floor(contract.requestedRootMidi / 12) - 1}` : null;
  const note = contract.kind === 'pitched'
    ? `Capture one stable ${rootName} note only (MIDI ${contract.requestedRootMidi}); release by ${contract.window.requestedReleaseBySeconds}s.`
    : `One ${contract.hitName} hit only.`;
  const direction = `${note} One attack near the start; no retriggers, chords, backing or vocals. Let the whole sound decay to silence by ${contract.window.requestedDecayCompleteBySeconds}s, then remain silent through the ${contract.durationSeconds}s window; at least ${contract.window.requestedTrailingQuietSeconds}s quiet after decay. Do not sustain through the end.`;
  return `\nInstrument source: ${direction}`;
}

// Kept byte-identical to the historical wrapper. Shared by admission and dispatch.
export function generatedRecordingRoleSuffix({ requestedRole, tempoBpm, instrumental }) {
  return `\nRequested role: ${requestedRole}.${tempoBpm ? ` Target tempo: ${tempoBpm} BPM.` : ''} ${instrumental ? 'Instrumental, no vocals.' : 'Perform the supplied lyric text.'}`;
}

export const GENERATED_SOURCE_STYLE_BUDGET_VERSION = 'generated-source-style-budget-v1';
export const generatedSourceStyleBudgetInstructions = 'SOURCE STYLE BUDGET v1: For a generate_recording step used as a composed-part sound source, the COMPLETE provider style limit is 1000 UTF-16 code units, not just the raw style field limit of 660. The server adds the exact Requested role/tempo line and dynamic single-event/release/decay/quiet-window instructions. The 400-character style suggestion is not a guarantee: a long percussion hitName or requestedRole consumes this same budget. Keep role and hit names concise but musically specific; never abbreviate away owner requirements. Before saving a new Plan the server derives the source contract and reports exact rawStyleMaximum, used and remaining counts for every generated source. An over-budget proposal is retained and blocked before any source generation; it is never silently shortened.';

export const generatedSourceStyleBudgetInstructionsV2 = generatedSourceStyleBudgetInstructions.replace('For a generate_recording step used as a composed-part sound source,', 'For an instrument_source capture only,');

/** Pure exact pre-admission budget. Counts match the existing provider .length gate. */
export function generatedSourceStyleBudget({ contract, style, requestedRole, tempoBpm, instrumental }) {
  assertGeneratedSourceContract(contract);
  if (typeof style !== 'string' || !style.trim()) fail('A source style must retain its complete nonempty direction.');
  const roleCharacters = generatedRecordingRoleSuffix({ requestedRole, tempoBpm, instrumental }).length;
  const sourceCharacters = sourceDirectionSuffix(contract).length;
  const providerMaximum = stylePolicyLimit(RAW_STYLE_POLICY);
  const rawStyleMaximum = Math.min(660, providerMaximum - roleCharacters - sourceCharacters);
  return { version: GENERATED_SOURCE_STYLE_BUDGET_VERSION, sourceStepId: contract.sourceStepId,
    sourceContractSha256: contract.contractSha256, unit: 'utf16_code_units', providerMaximum,
    roleCharacters, sourceCharacters, rawStyleMaximum, used: style.length, remaining: rawStyleMaximum - style.length,
    completeCharacters: style.length + roleCharacters + sourceCharacters, fits: style.length <= rawStyleMaximum };
}

export function validateGeneratedSourcePlanStyles(plan) {
  const budgets = {};
  for (const step of plan.steps) {
    const contract = deriveGeneratedSourceContract({ plan, step });
    if (!contract) continue;
    const budget = generatedSourceStyleBudget({ contract, ...step.operation });
    budgets[step.id] = budget;
    if (!budget.fits) {
      const error = new HttpError(409, 'generated_source_style_budget_exceeded',
        `Source ${step.id} has ${budget.used} style characters; its exact remaining style allowance is ${budget.rawStyleMaximum} after ${budget.roleCharacters + budget.sourceCharacters} mandatory characters (${budget.providerMaximum} total limit). Nothing was truncated or generated.`);
      error.sourceStyleBudget = budget;
      throw error;
    }
  }
  return budgets;
}

export function compileGeneratedSourceRequest({ contract, style }) {
  assertGeneratedSourceContract(contract);
  if (typeof style !== 'string' || !style.trim()) fail('The generated-source conditioning contract has changed.');
  const transmittedStyle = `${style}${sourceDirectionSuffix(contract)}`;
  if (transmittedStyle.length > stylePolicyLimit(RAW_STYLE_POLICY)) fail('The complete source direction and required ending instructions exceed the generator style limit. Nothing was truncated or generated.');
  const binding = { ...clone(contract), originalTransmittedStyleSha256: sha256Hex(style), transmittedStyleSha256: sha256Hex(transmittedStyle) };
  return { style: transmittedStyle, ...clone(contract.sampling),
    ...(contract.captureScore ? { cot: contract.captureScore.cot, abc: contract.captureScore.abc } : {}),
    sourceContract: { ...binding, conditioningSha256: hash(binding) } };
}
