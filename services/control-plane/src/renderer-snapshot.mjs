import {RAW_STYLE_POLICY,stylePolicyLimit} from './request-style-policy.mjs';
const comparedKeys = ['modelId', 'backend', 'revision', 'imageDigest'];

// Evidence-backed request and preflight facts. This is an application report,
// not a live renderer capability probe and not a completion prediction.
export const RENDERER_CAPABILITY_POLICY = Object.freeze({
  schemaVersion: 2,
  transport: {
    method: 'POST',
    path: '/v1/tasks/run',
    envelopeFields: ['model', 'client_generation_id', 'request', 'submitted_request_sha256', 'submitted_abc_sha256?'],
    requestFields: ['lyrics', 'seed', 'options'],
    optionFields: ['style', 'cot', 'guidance_scale', 'num_inference_steps', 'semantic_min_tokens', 'semantic_max_tokens', 'abc']
  },
  applicationLimits: {
    lyricsMaxUtf16CodeUnits: 40000,
    compiledStyleMaxUtf16CodeUnits: 1000,
    generationSemanticMaxTokens: 32768,
    previewSemanticMaxTokens: 1024,
    commitPanelSemanticMaxTokens: 32768,
    commitPanelDefaultSemanticMaxTokens: 2048
  },
  renderer: {
    contextTokens: 24576,
    contextEvidence: 'The checked-out YuE2 generation config requires context=24576; deployed sidecar/runtime identity is not probed by preflight.',
    fallbackSemanticMaxTokens: 9000,
    fallbackAbcPlannerMaxTokens: 4096,
    outputFramesPerSecond: 25,
    sampleRateHz: 48000,
    vaeSamplesPerLatentFrame: 1920,
    conditioning: {
      acceptedTextFields: ['lyrics', 'style'],
      explicitAbcRequiresCot: ['melody', 'full'],
      rejectedTaskFields: ['audio_input', 'input_artifacts']
    }
  },
  estimate: {
    method: 'ceil(UTF-8 bytes / 4) per text field',
    calibrated: false,
    caveat: 'Approximate text-size estimate only. This is not YuE2 tokenizer output and excludes hidden prompt/model tokens; exact deployed generation sidecar values are unavailable at preflight.'
  }
});

function requestBody(value) {
  return value && typeof value === 'object' && value.request && typeof value.request === 'object'
    ? value.request
    : value;
}

function estimateTokens(value) {
  return Math.ceil(Buffer.byteLength(typeof value === 'string' ? value : '', 'utf8') / 4);
}

function validCount(value) {
  if (value == null || value === '') return null;
  const count = Number(value);
  return Number.isSafeInteger(count) && count >= 0 ? count : null;
}

function finiteNumber(value) {
  if (value == null || value === '') return null;
  const result = Number(value);
  return Number.isFinite(result) ? result : null;
}

/**
 * Return an evidence-labeled preflight report for a YuE2 request. `request`
 * may be either the request object (`lyrics`, `seed`, `options`) or the outer
 * renderer envelope with that object in `.request`.
 *
 * `targetDurationSeconds` is optional. When supplied, the comparison says only
 * whether the semantic token maximum nominally allows the required number of
 * 25 Hz frames; it does not predict returned WAV duration or completion.
 */
export function assessRendererCapabilities(value, {
  stylePolicy=RAW_STYLE_POLICY,
  targetDurationSeconds = null,
  targetDurationRational = null,
  contextTokens = RENDERER_CAPABILITY_POLICY.renderer.contextTokens
} = {}) {
  const compiledStyleLimit=stylePolicyLimit(stylePolicy);
  const request = requestBody(value) || {};
  const options = request.options && typeof request.options === 'object' && !Array.isArray(request.options) ? request.options : {};
  const lyrics = typeof request.lyrics === 'string' ? request.lyrics : '';
  const style = typeof options.style === 'string' ? options.style : '';
  const abc = typeof options.abc === 'string' ? options.abc : '';
  const abcPresent = abc.length > 0;
  const minSemanticTokens = validCount(options.semantic_min_tokens);
  const maxSemanticTokens = validCount(options.semantic_max_tokens);
  const configuredContextTokens = validCount(contextTokens);
  const lyricsEstimate = estimateTokens(lyrics);
  const styleEstimate = estimateTokens(style);
  const abcEstimate = estimateTokens(abc);
  const estimatedInputTokens = lyricsEstimate + styleEstimate + abcEstimate;
  const cot = options.cot;
  const estimatedAbcPlannerReserveTokens = !abcPresent && ['melody', 'full'].includes(cot)
    ? RENDERER_CAPABILITY_POLICY.renderer.fallbackAbcPlannerMaxTokens
    : 0;
  const semanticOutputReserveTokens = maxSemanticTokens;
  const estimatedTotalContextReservationTokens = semanticOutputReserveTokens == null
    ? null
    : estimatedInputTokens + estimatedAbcPlannerReserveTokens + semanticOutputReserveTokens;
  const nominalMaxAudioSeconds = maxSemanticTokens == null
    ? null
    : maxSemanticTokens / RENDERER_CAPABILITY_POLICY.renderer.outputFramesPerSecond;
  const exactDuration = targetDurationRational && Number.isSafeInteger(targetDurationRational.n)
    && targetDurationRational.n > 0 && Number.isSafeInteger(targetDurationRational.d) && targetDurationRational.d > 0
    ? targetDurationRational : null;
  const targetSeconds = exactDuration ? exactDuration.n / exactDuration.d
    : finiteNumber(targetDurationSeconds) != null && Number(targetDurationSeconds) > 0 ? Number(targetDurationSeconds) : null;
  const requiredSemanticTokens = exactDuration
    ? Number((BigInt(exactDuration.n) * BigInt(RENDERER_CAPABILITY_POLICY.renderer.outputFramesPerSecond) + BigInt(exactDuration.d) - 1n) / BigInt(exactDuration.d))
    : targetSeconds == null ? null : Math.ceil(targetSeconds * RENDERER_CAPABILITY_POLICY.renderer.outputFramesPerSecond);
  const nominalAllowanceCoversTarget = requiredSemanticTokens == null || maxSemanticTokens == null
    ? null
    : maxSemanticTokens >= requiredSemanticTokens;
  const estimatedContextExceeds = configuredContextTokens != null && estimatedTotalContextReservationTokens != null
    ? estimatedTotalContextReservationTokens > configuredContextTokens
    : null;
  const limitations = [];

  if (style.length > compiledStyleLimit) {
    limitations.push({
      code: 'compiled_style_policy_exceeded',
      classification: 'unsupported',
      detail: `Compiled style is ${style.length} UTF-16 code units; Service Road's application policy allows ${compiledStyleLimit} under ${stylePolicy}. This is an application bound, not an upstream parser limit.`
    });
  }
  if (lyrics.length > RENDERER_CAPABILITY_POLICY.applicationLimits.lyricsMaxUtf16CodeUnits) {
    limitations.push({
      code: 'lyrics_policy_exceeded',
      classification: 'unsupported',
      detail: `Lyrics are ${lyrics.length} UTF-16 code units; the control-plane request policy allows ${RENDERER_CAPABILITY_POLICY.applicationLimits.lyricsMaxUtf16CodeUnits}.`
    });
  }
  if (maxSemanticTokens != null && maxSemanticTokens > RENDERER_CAPABILITY_POLICY.applicationLimits.generationSemanticMaxTokens) {
    limitations.push({
      code: 'semantic_request_policy_exceeded',
      classification: 'unsupported',
      detail: `semantic_max_tokens=${maxSemanticTokens} exceeds the control-plane request policy maximum of ${RENDERER_CAPABILITY_POLICY.applicationLimits.generationSemanticMaxTokens}.`
    });
  }
  if (maxSemanticTokens != null && configuredContextTokens != null && maxSemanticTokens > configuredContextTokens) {
    limitations.push({
      code: 'semantic_reserve_exceeds_context',
      classification: 'deferred',
      detail: `semantic_max_tokens=${maxSemanticTokens} exceeds the ${configuredContextTokens}-token source context before input/prompt space is considered. The renderer does not expose a preflight truncation or context-fit result.`
    });
  }
  if (estimatedContextExceeds === true) {
    limitations.push({
      code: 'estimated_context_reservation_exceeds',
      classification: 'deferred',
      detail: `${estimatedTotalContextReservationTokens} estimated input, planner, and output tokens exceed the ${configuredContextTokens}-token source context. This rough estimate is not tokenizer-calibrated; exact runtime fit is unavailable and no text was shortened.`
    });
  }
  if (nominalAllowanceCoversTarget === false) {
    limitations.push({
      code: 'duration_exceeds_output_allowance',
      classification: 'unsupported',
      detail: `The ${maxSemanticTokens}-token semantic maximum nominally allows about ${nominalMaxAudioSeconds.toFixed(2)} seconds at 25 frames per second, below the ${targetSeconds.toFixed(2)}-second composition duration (${requiredSemanticTokens} frames). This identifies an insufficient requested output allowance; raising it does not guarantee that generation finishes.`
    });
  }

  const contextFitClassification = estimatedContextExceeds == null
    ? 'unavailable'
    : estimatedContextExceeds ? 'estimated-over-context' : 'estimated-within-context';
  const textEstimate = structuredClone(RENDERER_CAPABILITY_POLICY.estimate);
  const submittedOptionFields = Object.keys(options);

  return {
    schemaVersion: RENDERER_CAPABILITY_POLICY.schemaVersion,
    modelFamily: 'yue2',
    transport: structuredClone(RENDERER_CAPABILITY_POLICY.transport),
    applicationLimits: {...structuredClone(RENDERER_CAPABILITY_POLICY.applicationLimits),compiledStyleMaxUtf16CodeUnits:compiledStyleLimit},
    submittedSettings: {
      seed: validCount(request.seed),
      cot: typeof cot === 'string' ? cot : null,
      guidanceScale: finiteNumber(options.guidance_scale),
      numInferenceSteps: validCount(options.num_inference_steps),
      semanticMinTokens: minSemanticTokens,
      semanticMaxTokens: maxSemanticTokens,
      optionFields: submittedOptionFields,
      hasExplicitAbc: abcPresent
    },
    rendererEvidence: {
      contextTokens: configuredContextTokens,
      contextSource: RENDERER_CAPABILITY_POLICY.renderer.contextEvidence,
      runtimeConfigurationProbed: false,
      fallbackSemanticMaxTokens: RENDERER_CAPABILITY_POLICY.renderer.fallbackSemanticMaxTokens,
      fallbackAbcPlannerMaxTokens: RENDERER_CAPABILITY_POLICY.renderer.fallbackAbcPlannerMaxTokens,
      effectiveSamplingSidecar: 'unavailable until renderer receipt; preflight does not read model files',
      sourceAudioConditioning: 'not supported: the YuE2 task parser rejects audio_input and input_artifacts'
    },
    textBudget: {
      lyrics: {
        utf16CodeUnits: lyrics.length,
        maxUtf16CodeUnits: RENDERER_CAPABILITY_POLICY.applicationLimits.lyricsMaxUtf16CodeUnits,
        estimatedTokens: lyricsEstimate
      },
      style: {
        utf16CodeUnits: style.length,
        maxUtf16CodeUnits: compiledStyleLimit,
        policy: stylePolicy,
        limitKind: 'Service Road application policy',
        estimatedTokens: styleEstimate
      },
      abc: {
        present: abcPresent,
        utf16CodeUnits: abc.length,
        utf8Bytes: abcPresent ? Buffer.byteLength(abc, 'utf8') : 0,
        estimatedTokens: abcEstimate,
        genericRequestByteLimit: null,
        generatedPlannerFallbackMaxTokens: RENDERER_CAPABILITY_POLICY.renderer.fallbackAbcPlannerMaxTokens,
        note: 'Inline submitted ABC has no general byte cap in the control-plane validator. The 4,096-token figure is only the renderer source fallback for generated ABC planning; an installed sidecar can override it.'
      },
      estimatedInputTokens,
      tokenEstimate: textEstimate
    },
    outputBudget: {
      semanticMinTokens: minSemanticTokens,
      semanticMaxTokens: maxSemanticTokens,
      semanticOutputReserveTokens,
      estimatedAbcPlannerReserveTokens,
      estimatedInputTokens,
      estimatedTotalContextReservationTokens,
      contextTokens: configuredContextTokens,
      estimatedContextRemainingTokens: configuredContextTokens == null || estimatedTotalContextReservationTokens == null
        ? null
        : configuredContextTokens - estimatedTotalContextReservationTokens,
      estimatedContextExceeds,
      contextFitClassification,
      contextFitNote: 'The estimate includes approximate text tokens, a fallback ABC-planner allowance when needed, and the requested semantic maximum. Exact tokenizer results, hidden prefix tokens, the deployed sidecar, and runtime truncation are unavailable; estimated fit is not a guarantee.',
      nominalMaxAudioSeconds,
      durationFramesPerSecond: RENDERER_CAPABILITY_POLICY.renderer.outputFramesPerSecond,
      targetDurationSeconds: targetSeconds,
      requiredSemanticTokensForTarget: requiredSemanticTokens,
      nominalAllowanceCoversTarget,
      durationNote: 'semantic_max_tokens is a maximum output allowance, not a target duration. Actual WAV duration comes from returned audio; it does not prove arrangement completion.'
    },
    requirements: [
      { id: 'request-shape', classification: 'structural', state: 'fields-described', fields: [...RENDERER_CAPABILITY_POLICY.transport.requestFields, ...RENDERER_CAPABILITY_POLICY.transport.optionFields] },
      { id: 'lyrics-style', classification: 'conditioned', state: 'submitted', detail: 'The YuE2 task parser consumes lyrics and style as model inputs; exact lyric or musical adherence is not guaranteed.' },
      { id: 'abc', classification: abcPresent ? 'conditioned' : (['melody', 'full'].includes(cot) ? 'deferred' : 'advisory'), state: abcPresent ? 'submitted' : (['melody', 'full'].includes(cot) ? 'renderer-planned' : 'not-requested'), detail: abcPresent ? 'Submitted ABC is parsed as score input when COT is melody or full.' : (['melody', 'full'].includes(cot) ? 'No explicit ABC is supplied; the renderer may plan ABC using its configured planner budget.' : 'No ABC input or ABC planning was requested.') },
      { id: 'section-directions-and-locks', classification: 'advisory', state: 'text-only', detail: 'Section identity/order, tempo, recurrence, preservation directions, Preview notes, and style instructions are prose; the renderer does not enforce them as hard musical constraints.' },
      { id: 'source-audio-conditioning', classification: 'unsupported', state: 'not-representable', detail: 'The YuE2 request parser rejects audio_input and input_artifacts. Sample, Preview, and Inspiration WAV bytes are not conditioned.' },
      { id: 'hard-musical-locks', classification: 'unsupported', state: 'not-enforced', detail: 'Melody, harmony, recurrence, and arrangement locks are not enforced as hard constraints by this request path.' },
      { id: 'context-and-truncation', classification: 'deferred', state: 'runtime-evidence-required', detail: 'Text token estimates are approximate. Semantic truncation is logged internally but is not returned in the renderer response or receipt.' },
      { id: 'duration-target', classification: 'deferred', state: targetSeconds == null ? 'target-unavailable' : nominalAllowanceCoversTarget ? 'nominally-covered' : 'insufficient-output-allowance', detail: targetSeconds == null ? 'No target duration was supplied to this preflight.' : 'The comparison checks only nominal semantic token allowance; the WAV duration is measured after generation and musical completion remains unverified.' },
      { id: 'musical-completion', classification: 'deferred', state: 'human-review-required', detail: 'Job success and returned audio bytes do not establish that the requested musical arrangement is complete.' }
    ],
    outcomeEvidence: {
      jobSuccess: 'Available from control-plane job/generation status; success means a renderer receipt and valid WAV response passed parsing.',
      audioReturned: 'Available from returned audio outputs and persisted Take assets; separate from job status and musical completion.',
      wavDuration: 'Measured from the returned WAV header/data. It is output duration, not evidence of intended-section completion.',
      generatedAbcTruncation: 'Renderer emits meta.truncated for generated ABC. It is reported only when preserved from the response; older stored results may lack it.',
      semanticTruncation: 'Unavailable in the renderer response/receipt. YuE2 computes it internally and writes a debug log only.',
      musicalCompletion: 'Unavailable from the renderer; requires listening and human review.'
    },
    direct: ['lyrics', 'style', 'seed', 'cot', 'guidance_scale', 'num_inference_steps', 'semantic_min_tokens', 'semantic_max_tokens', ...(abcPresent ? ['abc'] : [])],
    advisory: ['section order and labels', 'section occurrence treatments', 'preserve directions', 'Preview keep/change direction', 'tempo as text', 'textual Inspiration intent'],
    unsupportedConditioning: ['source audio bytes', 'literal sample waveform', 'Preview WAV bytes', 'Flip audio bytes', 'timestamped sample placement', 'hard musical locks'],
    recurrenceGuarantee: 'Shared identity and repeated instructions are represented; exact musical recurrence is not guaranteed by YuE2.',
    limitations
  };
}

/** Keep job success, returned audio, truncation, and musical completion separate. */
export function assessRendererOutcomeEvidence({
  jobStatus = null,
  audioOutputCount = null,
  audioDurationMs = null,
  generatedAbcTruncated = null,
  semanticTruncated = null
} = {}) {
  const count = audioOutputCount == null || audioOutputCount === ''
    ? null
    : Number.isSafeInteger(Number(audioOutputCount)) && Number(audioOutputCount) >= 0 ? Number(audioOutputCount) : null;
  const duration = audioDurationMs == null || audioDurationMs === ''
    ? null
    : Number.isFinite(Number(audioDurationMs)) && Number(audioDurationMs) >= 0 ? Number(audioDurationMs) : null;
  const generatedAbcEvidence = typeof generatedAbcTruncated === 'boolean' ? generatedAbcTruncated : null;
  const semanticEvidence = typeof semanticTruncated === 'boolean' ? semanticTruncated : null;
  const jobExecutionSucceeded = jobStatus == null || jobStatus === '' ? null : jobStatus === 'succeeded';
  const audioReturned = count == null ? null : count > 0;
  return {
    jobExecutionSucceeded,
    audioReturned,
    audioOutputCount: count,
    audioDurationMs: duration,
    generatedAbcTruncated: generatedAbcEvidence,
    semanticTruncated: semanticEvidence,
    musicalCompletion: 'unavailable',
    job: { status: jobStatus || 'unknown', succeeded: jobStatus === 'succeeded' },
    audio: { outputCount: count, returned: audioReturned, durationMs: duration },
    truncation: {
      generatedAbc: generatedAbcEvidence == null ? 'unavailable' : generatedAbcEvidence ? 'truncated' : 'not-truncated',
      semantic: semanticEvidence == null ? 'unavailable' : semanticEvidence ? 'truncated' : 'not-truncated'
    },
    musicalCompletionEvidence: 'No objective musical-completion signal is exposed by the renderer; human review is required.'
  };
}

export function assertRendererSnapshot(claim, runtime) {
  const saved = claim?.generation?.rendererConfiguration;
  if (!saved) throw new Error('Generation has no saved renderer-configuration snapshot; refusing to probe or dispatch the renderer.');
  for (const key of comparedKeys) {
    if (saved[key] !== runtime[key]) {
      throw new Error(`Saved renderer configuration ${key} differs from the worker runtime; refusing to wake or dispatch the renderer.`);
    }
  }
}
