import { HttpError, rendererRequest, requireUuid, sha256Hex, stableJson, stableUuid, validateGenerationInput } from './domain.mjs';
import { previewDecisionTraits, validateSongPlanDocument } from './song-plan.mjs';
import {supersedeAppliedProduction} from './production-archive.mjs';
import {rebindSongRootDependencies} from './song-root-dependencies.mjs';
import { assessRendererCapabilities } from './renderer-snapshot.mjs';

const previewSlots = ['A', 'B', 'C'];

function invalid(path, message, code = 'invalid_preview') {
  throw new HttpError(400, code, `${path}: ${message}`);
}

function object(value, path, allowedKeys) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid(path, 'must be an object.');
  const unknown = Object.keys(value).filter(key => !allowedKeys.includes(key));
  if (unknown.length) invalid(path, `contains unknown field(s): ${unknown.join(', ')}.`);
  return value;
}

function text(value, path, { max, required = true } = {}) {
  if (typeof value !== 'string' || (required && !value.trim()) || value.length > max || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value)) {
    invalid(path, `must be ${required ? 'non-empty and ' : ''}plain text no longer than ${max} characters.`);
  }
  return value;
}

function idArray(value, path, max = 16) {
  if (!Array.isArray(value) || value.length > max) invalid(path, `must be an array with at most ${max} entries.`);
  const normalized = value.map((item, index) => text(item, `${path}[${index}]`, { max: 80 }).trim());
  const folded = normalized.map(item => item.toLocaleLowerCase('en-US'));
  if (new Set(folded).size !== folded.length) invalid(path, 'must not contain duplicates.');
  return normalized;
}

function normalizedKey(value, path) {
  const key = text(value, path, { max: 80 }).trim();
  if (!/^[\p{L}\p{N}][\p{L}\p{N}_ -]*$/u.test(key)) invalid(path, 'must be a readable trait name.');
  return key;
}

export function validatePreviewSetInput(value) {
  const body = object(value, 'body', ['planRevisionId', 'sectionDefinitionId', 'sectionInstanceId', 'context', 'constraints', 'candidates']);
  const context = object(body.context, 'context', ['lyrics', 'instrumentalOnly', 'style', 'tempoBpm', 'feltPulse', 'settings']);
  if (context.lyrics !== null && typeof context.lyrics !== 'string') invalid('context.lyrics', 'must be exact lyric text or null.');
  if (typeof context.lyrics === 'string' && context.lyrics.length > 40000) invalid('context.lyrics', 'must be no longer than 40000 characters.');
  if (typeof context.lyrics === 'string' && /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(context.lyrics)) invalid('context.lyrics', 'must not contain control characters.');
  const instrumentalOnly = context.instrumentalOnly ?? false;
  if (typeof instrumentalOnly !== 'boolean') invalid('context.instrumentalOnly', 'must be a boolean.');
  text(context.style, 'context.style', { max: 600 });
  const tempoBpm = context.tempoBpm == null ? null : Number(context.tempoBpm);
  if (tempoBpm != null && (!Number.isInteger(tempoBpm) || tempoBpm < 30 || tempoBpm > 300)) invalid('context.tempoBpm', 'must be an integer in [30, 300].');
  const feltPulse = context.feltPulse == null ? null : text(context.feltPulse, 'context.feltPulse', { max: 120 });
  const settings = object(context.settings, 'context.settings', [
    'cot', 'guidance_scale', 'num_inference_steps', 'semantic_min_tokens', 'semantic_max_tokens'
  ]);
  const cot = settings.cot;
  if (!['off', 'melody', 'full'].includes(cot)) invalid('context.settings.cot', 'must be off, melody, or full.');
  const guidance = Number(settings.guidance_scale);
  if (!Number.isFinite(guidance) || guidance < 0 || guidance > 20) invalid('context.settings.guidance_scale', 'must be in [0, 20].');
  const steps = Number(settings.num_inference_steps);
  if (!Number.isInteger(steps) || steps < 1 || steps > 128) invalid('context.settings.num_inference_steps', 'must be an integer in [1, 128].');
  const minTokens = Number(settings.semantic_min_tokens);
  const maxTokens = Number(settings.semantic_max_tokens);
  if (!Number.isInteger(minTokens) || !Number.isInteger(maxTokens) || minTokens < 0 || maxTokens < minTokens || maxTokens > 1024) {
    invalid('context.settings.semantic_*_tokens', 'must be ordered integers in [0, 1024] for short section previews.');
  }
  const normalizedContext = {
    lyrics: context.lyrics,
    instrumentalOnly,
    style: context.style,
    tempoBpm,
    feltPulse,
    settings: {
      cot,
      guidance_scale: guidance,
      num_inference_steps: steps,
      semantic_min_tokens: minTokens,
      semantic_max_tokens: maxTokens
    }
  };

  const constraints = object(body.constraints, 'constraints', ['locked', 'allowedToVary']);
  const locked = idArray(constraints.locked, 'constraints.locked');
  const allowedToVary = idArray(constraints.allowedToVary, 'constraints.allowedToVary');
  const lockedSet = new Set(locked.map(item => item.toLocaleLowerCase('en-US')));
  const varySet = new Set(allowedToVary.map(item => item.toLocaleLowerCase('en-US')));
  if (!lockedSet.has('lyrics')) invalid('constraints.locked', 'must include lyrics for Step 6; lyric text cannot be mutated.');
  if (allowedToVary.some(item => /lyric/i.test(item))) invalid('constraints.allowedToVary', 'must not allow lyric rewriting.');
  if ([...lockedSet].some(item => varySet.has(item))) invalid('constraints', 'a trait cannot be both locked and allowed to vary.');

  if (!Array.isArray(body.candidates) || body.candidates.length !== 3) invalid('candidates', 'must contain exactly A, B, and C.');
  const candidates = body.candidates.map((raw, index) => {
    const path = `candidates[${index}]`;
    const candidate = object(raw, path, ['slot', 'seed', 'mutation']);
    if (candidate.slot !== previewSlots[index]) invalid(`${path}.slot`, `must equal ${previewSlots[index]} and candidates must be ordered A, B, C.`);
    if (!Number.isSafeInteger(candidate.seed) || candidate.seed < 0 || candidate.seed >= 2 ** 53) invalid(`${path}.seed`, 'must be a non-negative safe integer.');
    const mutation = object(candidate.mutation, `${path}.mutation`, ['description', 'changes']);
    const description = text(mutation.description, `${path}.mutation.description`, { max: 240 });
    if (/lyric/i.test(description)) invalid(`${path}.mutation.description`, 'must not request lyric changes or rewriting.');
    const rawChanges = object(mutation.changes, `${path}.mutation.changes`, Object.keys(mutation.changes || {}));
    const changes = {};
    const seenAxes = new Set();
    for (const [rawKey, rawValue] of Object.entries(rawChanges)) {
      const key = normalizedKey(rawKey, `${path}.mutation.changes key`);
      const folded = key.toLocaleLowerCase('en-US');
      if (seenAxes.has(folded)) invalid(`${path}.mutation.changes`, 'must not contain duplicate trait names.');
      seenAxes.add(folded);
      if (!varySet.has(folded)) invalid(`${path}.mutation.changes.${key}`, 'must be listed in constraints.allowedToVary.');
      if (/lyric/i.test(key)) invalid(`${path}.mutation.changes.${key}`, 'cannot rewrite lyric text.');
      const treatment = text(rawValue, `${path}.mutation.changes.${key}`, { max: 240 });
      if (/lyric/i.test(treatment)) invalid(`${path}.mutation.changes.${key}`, 'must not request lyric changes or rewriting.');
      changes[key] = treatment;
    }
    if (!Object.keys(changes).length) invalid(`${path}.mutation.changes`, 'must change at least one allowed treatment axis; seed-only variants are not previews.');
    return { slot: candidate.slot, seed: candidate.seed, mutation: { description, changes } };
  });
  if (new Set(candidates.map(candidate => stableJson(candidate.mutation))).size !== 3) {
    invalid('candidates', 'A, B, and C must have distinct treatment mutations, not only different seeds.');
  }

  return {
    planRevisionId: requireUuid(body.planRevisionId, 'planRevisionId'),
    sectionDefinitionId: requireUuid(body.sectionDefinitionId, 'sectionDefinitionId'),
    sectionInstanceId: body.sectionInstanceId == null ? null : requireUuid(body.sectionInstanceId, 'sectionInstanceId'),
    context: normalizedContext,
    constraints: { locked, allowedToVary },
    candidates
  };
}

export function previewSectionFromDocument(documentValue, input) {
  const document = validateSongPlanDocument(documentValue);
  const definition = document.sectionDefinitions.find(item => item.id.toLowerCase() === String(input.sectionDefinitionId).toLowerCase());
  if (!definition) throw new HttpError(400, 'preview_section_not_found', 'sectionDefinitionId does not exist in the selected PlanRevision.');
  let instance = null;
  if (input.sectionInstanceId) {
    instance = document.sectionInstances.find(item => item.id.toLowerCase() === String(input.sectionInstanceId).toLowerCase());
    if (!instance || instance.sectionDefinitionId.toLowerCase() !== definition.id.toLowerCase()) {
      throw new HttpError(400, 'preview_section_not_found', 'sectionInstanceId does not identify an instance of the selected section definition.');
    }
  }
  for (const field of ['lyricsText', 'style', 'tempoBpm', 'feltPulse']) {
    const sectionSource = instance && Object.hasOwn(instance, field) ? instance : definition;
    if (Object.hasOwn(sectionSource, field) && input.context[
      field === 'lyricsText' ? 'lyrics' : field
    ] !== sectionSource[field]) {
      throw new HttpError(409, 'preview_context_mismatch', `context.${field === 'lyricsText' ? 'lyrics' : field} must exactly match the selected immutable PlanRevision section value.`, {
        field
      });
    }
  }
  if (input.context.instrumentalOnly) {
    if (definition.lyricsState !== 'intentionally_instrumental') {
      throw new HttpError(400, 'instrumental_plan_state_required', 'Instrumental only requires the selected immutable section to be marked intentionally_instrumental.');
    }
    if (input.context.lyrics !== '[Instrumental]') throw new HttpError(400, 'invalid_instrumental_mode', 'Instrumental only must submit the exact [Instrumental] marker.');
    if (sectionValue(definition, instance, 'lyricsText') != null) {
      throw new HttpError(400, 'instrumental_plan_state_required', 'Instrumental only cannot bypass lyrics stored on the selected immutable section.');
    }
  } else {
    if (definition.lyricsState === 'intentionally_instrumental') {
      throw new HttpError(400, 'instrumental_mode_required', 'This section is marked intentionally_instrumental; use the explicit Instrumental only option.');
    }
    if (typeof input.context.lyrics !== 'string' || !input.context.lyrics.trim()) {
      throw new HttpError(400, 'preview_lyrics_required', 'Enter the exact section lyrics before Preview. Use Instrumental only only for a section marked intentionally_instrumental.');
    }
    if (input.context.lyrics === '[Instrumental]') {
      throw new HttpError(400, 'instrumental_mode_required', 'The [Instrumental] marker is reserved for the explicit Instrumental only option.');
    }
  }
  return { document, definition, instance };
}

function sectionValue(definition, instance, field) {
  return instance && Object.hasOwn(instance, field) ? instance[field] : definition[field] ?? null;
}

export function previewSectionSnapshot(definition, instance) {
  const sectionValue = field => instance && Object.hasOwn(instance, field)
    ? instance[field]
    : Object.hasOwn(definition, field) ? definition[field] : null;
  return {
    sectionDefinitionId: definition.id,
    sectionInstanceId: instance?.id || null,
    name: definition.name,
    kind: definition.kind,
    status: definition.status,
    lyricsState: definition.lyricsState,
    lyricsText: sectionValue('lyricsText'),
    musicalNotes: definition.musicalNotes,
    preserveState: definition.preserveState,
    style: sectionValue('style'),
    tempoBpm: sectionValue('tempoBpm'),
    feltPulse: sectionValue('feltPulse'),
    abcState: definition.abc.state,
    abcAssetId: definition.abc.assetId || null,
    occurrence: instance?.occurrence ?? null,
    treatment: instance?.treatment ?? null,
    definitionSnapshot: {
      id: definition.id,
      name: definition.name,
      kind: definition.kind,
      status: definition.status,
      lyricsState: definition.lyricsState,
      lyricsText: definition.lyricsText ?? null,
      musicalNotes: definition.musicalNotes,
      preserveState: definition.preserveState,
      style: definition.style ?? null,
      tempoBpm: definition.tempoBpm ?? null,
      feltPulse: definition.feltPulse ?? null,
      abcState: definition.abc.state,
      abcAssetId: definition.abc.assetId || null
    },
    instanceSnapshot: instance ? {
      id: instance.id,
      sectionDefinitionId: instance.sectionDefinitionId,
      order: instance.order,
      occurrence: instance.occurrence,
      treatment: instance.treatment,
      lyricsText: instance.lyricsText ?? null,
      style: instance.style ?? null,
      tempoBpm: instance.tempoBpm ?? null,
      feltPulse: instance.feltPulse ?? null
    } : null
  };
}

export function previewSectionMatchesSnapshot(definition, instance, snapshot) {
  return stableJson(previewSectionSnapshot(definition, instance)) === stableJson(snapshot);
}

export function previewApplyBaseMatches({ sourcePlanRevisionId, baseRevisionId, currentRevisionId }) {
  const current = String(currentRevisionId || '').toLowerCase();
  return Boolean(current)
    && String(sourcePlanRevisionId || '').toLowerCase() === current
    && String(baseRevisionId || '').toLowerCase() === current;
}

function compileStyle({ context, constraints, definition, instance, mutation, abc }) {
  const lines = [
    context.style,
    `Section: ${definition.name} (${definition.kind}).`,
    ...(definition.musicalNotes ? [`Notes: ${definition.musicalNotes}`] : []),
    ...(instance?.treatment ? [`Occurrence: ${instance.treatment}`] : []),
    `Lyrics: ${definition.lyricsState}; preserve: ${definition.preserveState}.`,
    ...(context.tempoBpm == null ? [] : [`Tempo: ${context.tempoBpm} BPM.`]),
    ...(context.feltPulse ? [`Felt pulse: ${context.feltPulse}.`] : []),
    `Lock: ${constraints.locked.join(', ')}.`,
    `Vary: ${constraints.allowedToVary.join(', ')}.`,
    ...(context.instrumentalOnly ? ['Instrumental only: no human vocal, speech, or humming; [Instrumental] is intentional.'] : ['Sing the exact supplied lyrics; do not add, omit, repeat, replace, translate, or rewrite words.']),
    ...(abc ? ['Use submitted ABC; keep melody and harmony unchanged across A/B/C.'] : []),
    'Short section-only audition, not a full song.',
    `Candidate: ${mutation.description}`,
    ...Object.entries(mutation.changes).map(([axis, treatment]) => `${axis}: ${treatment}.`)
  ];
  return lines.join('\n');
}

export function compilePreviewCandidates({ songId, projectId, previewSetId, sourcePlanRevisionId, input, definition, instance, abc, modelId = 'yue2-q4' }) {
  const abcText = abc?.text ?? null;
  if (abcText != null) {
    if (input.context.settings.cot === 'off') throw new HttpError(400, 'invalid_preview_abc', 'ABC conditioning requires cot mode melody or full.');
    const locked = new Set(input.constraints.locked.map(value => value.toLocaleLowerCase('en-US')));
    const allowed = new Set(input.constraints.allowedToVary.map(value => value.toLocaleLowerCase('en-US')));
    if (!locked.has('melody') || !locked.has('harmony') || allowed.has('melody') || allowed.has('harmony')) {
      throw new HttpError(400, 'invalid_preview_abc', 'ABC conditioning requires melody and harmony locked across all candidates.');
    }
  }
  return input.candidates.map(candidate => {
    const generationId = stableUuid(`${previewSetId}:generation:${candidate.slot}`);
    const lyrics = input.context.lyrics;
    const request = {
      lyrics,
      seed: candidate.seed,
      options: {
        style: compileStyle({ context: input.context, constraints: input.constraints, definition, instance, mutation: candidate.mutation, abc: abcText }),
        cot: input.context.settings.cot,
        guidance_scale: input.context.settings.guidance_scale,
        num_inference_steps: input.context.settings.num_inference_steps,
        semantic_min_tokens: input.context.settings.semantic_min_tokens,
        semantic_max_tokens: input.context.settings.semantic_max_tokens,
        ...(abcText == null ? {} : { abc: abcText })
      }
    };
    const rendererCapabilities = assessRendererCapabilities(request);
    const stylePolicyViolation = rendererCapabilities.limitations.find(item => item.code === 'compiled_style_policy_exceeded');
    if (stylePolicyViolation) {
      throw new HttpError(400, 'compiled_preview_too_long', `Candidate ${candidate.slot}: ${stylePolicyViolation.detail} Shorten the visible section notes or style.`, { slot: candidate.slot, rendererCapabilities });
    }
    const idempotencyKey = `${previewSetId}:${candidate.slot}`;
    const generationInput = validateGenerationInput({ projectId, songId, clientGenerationId: generationId, request }, idempotencyKey);
    const submitted = rendererRequest(generationId, generationInput.request, modelId);
    const compiledRequestHash = sha256Hex(stableJson({
      compilerVersion: 1,
      sourcePlanRevisionId,
      sectionDefinitionId: input.sectionDefinitionId,
      sectionInstanceId: input.sectionInstanceId,
      context: input.context,
      abc: abc ? { source: abc.source, assetId: abc.assetId, sha256: abc.sha256 } : null,
      constraints: input.constraints,
      mutation: candidate.mutation,
      request: generationInput.request
    }));
    return {
      slot: candidate.slot,
      seed: candidate.seed,
      mutation: candidate.mutation,
      request: generationInput.request,
      requestHash: generationInput.requestHash,
      compiledRequestHash,
      submittedSettings: {
        model: modelId,
        client_generation_id: generationId,
        request: generationInput.request,
        submitted_request_sha256: submitted.submitted_request_sha256,
        ...(submitted.submitted_abc_sha256 ? { submitted_abc_sha256: submitted.submitted_abc_sha256 } : {}),
        rendererCapabilities,
        preview: {
          previewSetId,
          slot: candidate.slot,
          sourcePlanRevisionId,
          sectionDefinitionId: input.sectionDefinitionId,
          sectionInstanceId: input.sectionInstanceId,
          compiledRequestHash
        }
      },
      submittedRequestSha256: submitted.submitted_request_sha256,
      submittedAbcSha256: submitted.submitted_abc_sha256 || null,
      generationId,
      idempotencyKey
    };
  });
}

export function validatePreviewDecision(value) {
  const body = object(value, 'body', ['closestCandidateId', 'keepTraits', 'changeTraits', 'note']);
  if (!Object.hasOwn(body, 'closestCandidateId')) invalid('closestCandidateId', 'is required; use null to record None.', 'invalid_preview_decision');
  const closestCandidateId = body.closestCandidateId == null ? null : body.closestCandidateId;
  const keepTraits = Array.isArray(body.keepTraits) ? [...body.keepTraits] : invalid('keepTraits', 'must be an array.');
  const changeTraits = Array.isArray(body.changeTraits) ? [...body.changeTraits] : invalid('changeTraits', 'must be an array.');
  for (const [name, list] of [['keepTraits', keepTraits], ['changeTraits', changeTraits]]) {
    if (list.length > previewDecisionTraits.size || list.some(trait => !previewDecisionTraits.has(trait)) || new Set(list).size !== list.length) {
      invalid(name, `must contain unique supported traits: ${[...previewDecisionTraits].join(', ')}.`);
    }
  }
  const overlap = keepTraits.filter(trait => changeTraits.includes(trait));
  if (overlap.length) invalid('traits', 'a trait cannot be both kept and changed.', 'invalid_preview_decision');
  const note = body.note == null ? null : text(body.note, 'note', { max: 1000, required: false });
  return { closestCandidateId, keepTraits, changeTraits, note };
}

export function appendPreviewDirection(documentValue, { previewSetId, sourcePlanRevisionId, sectionDefinitionId, sectionInstanceId, candidateId, decision, baseRevisionId }) {
  const document = validateSongPlanDocument(documentValue);
  const direction = {
    previewSetId,
    sourcePlanRevisionId,
    sectionDefinitionId,
    sectionInstanceId: sectionInstanceId || null,
    candidateId: candidateId || null,
    keepTraits: [...decision.keepTraits],
    changeTraits: [...decision.changeTraits],
    note: decision.note,
    status: 'direction_only'
  };
  const next = {
    ...document,
    previewDirections: [...(document.previewDirections || []), direction]
  };
  supersedeAppliedProduction(document,next,{baseRevisionId});
  if(document.rootDependencies)next.rootDependencies=rebindSongRootDependencies(document,next);
  return validateSongPlanDocument(next);
}
