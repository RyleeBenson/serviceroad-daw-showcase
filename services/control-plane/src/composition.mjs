import { createHash } from 'node:crypto';
import { HttpError, requireUuid } from './domain.mjs';
import { validateCompositionScore } from './composition-score.mjs';
import { validateConnectedSongComposition } from './connected-song-composition-bridge.mjs';
import { validateCompositionV3 } from './composition-v3.mjs';
import {
  harmonyBassMatchesSymbol,
  harmonyVoicingIncludesDefiningTones,
  harmonyVoicingMatchesSymbol,
  isSupportedHarmonySymbol
} from './composition-harmony.mjs';
import { RENDERER_CAPABILITY_POLICY } from './renderer-snapshot.mjs';

const semanticFramesPerSecond = RENDERER_CAPABILITY_POLICY.renderer.outputFramesPerSecond;

function invalid(path, message) {
  throw new HttpError(400, 'invalid_plan', `${path}: ${message}`);
}

function object(value, path, keys) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid(path, 'must be an object.');
  const unknown = Object.keys(value).filter(key => !keys.includes(key));
  if (unknown.length) invalid(path, `contains unknown field(s): ${unknown.join(', ')}.`);
  return value;
}

function text(value, path, max, { required = true } = {}) {
  if (typeof value !== 'string' || (required && !value.trim()) || value.length > max || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value)) {
    invalid(path, `must be ${required ? 'non-empty and ' : ''}plain text no longer than ${max} characters.`);
  }
  return value;
}

function integer(value, path, minimum, maximum) {
  if (!Number.isSafeInteger(value) || value < minimum || value > maximum) invalid(path, `must be an integer in [${minimum}, ${maximum}].`);
  return value;
}

function number(value, path, minimum, maximum) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < minimum || value > maximum) invalid(path, `must be a finite number in [${minimum}, ${maximum}].`);
  return value;
}

function uuid(value, path) {
  try { requireUuid(value, path); }
  catch { invalid(path, 'must be a stable UUID.'); }
  return value.toLowerCase();
}

function fraction(value, path) {
  object(value, path, ['numerator', 'denominator']);
  const numerator = integer(value.numerator, `${path}.numerator`, 1, 1_000_000_000);
  const denominator = integer(value.denominator, `${path}.denominator`, 1, 1_000_000_000);
  return { numerator, denominator };
}

function durationSeconds(tempoMap, sections, meter) {
  let numerator = 0n;
  let denominator = 1n;
  const changes = [...tempoMap].sort((a, b) => a.bar - b.bar);
  for (let index = 0; index < changes.length; index += 1) {
    const change = changes[index];
    const nextBar = changes[index + 1]?.bar ?? sections.at(-1).firstBar + sections.at(-1).barCount;
    const bars = BigInt(nextBar - change.bar);
    const partNumerator = bars * BigInt(meter.numerator) * 240n;
    const partDenominator = BigInt(meter.denominator) * BigInt(change.bpm);
    numerator = numerator * partDenominator + partNumerator * denominator;
    denominator *= partDenominator;
    const gcd = (a, b) => b === 0n ? a : gcd(b, a % b);
    const divisor = gcd(numerator, denominator);
    numerator /= divisor;
    denominator /= divisor;
  }
  if (numerator > BigInt(Number.MAX_SAFE_INTEGER) || denominator > BigInt(Number.MAX_SAFE_INTEGER)) {
    invalid('document.composition.durationSeconds', 'exact tempo-map fraction exceeds safe integer storage.');
  }
  return { numerator: Number(numerator), denominator: Number(denominator) };
}

export function validateCompositionDocument(value, planDocument) {
  if (value?.schemaVersion === 3) {
    return validateCompositionV3(value, planDocument);
  }
  if (value?.schemaVersion === 2) {
    return validateConnectedSongComposition(value, planDocument);
  }
  const composition = object(value, 'document.composition', [
    'schemaVersion', 'reviewState', 'sourcePlanRevisionId', 'sourceIntegrity', 'key', 'meter', 'barCount',
    'durationSeconds', 'semanticFramesAt25Fps', 'tempoMap', 'sections', 'motifs',
    'placements', 'harmony', 'roles', 'rehearsal', 'rendererExport', 'provenance', 'score'
  ]);
  if (composition.schemaVersion !== 1) invalid('document.composition.schemaVersion', 'must equal 1.');
  if (!['draft', 'review_required'].includes(composition.reviewState)) invalid('document.composition.reviewState', 'must be draft or review_required.');
  uuid(composition.sourcePlanRevisionId, 'document.composition.sourcePlanRevisionId');
  const sourceIntegrity = object(composition.sourceIntegrity, 'document.composition.sourceIntegrity', ['planRevisionId', 'canonicalDocumentSha256']);
  if (uuid(sourceIntegrity.planRevisionId, 'document.composition.sourceIntegrity.planRevisionId') !== composition.sourcePlanRevisionId.toLowerCase()) invalid('document.composition.sourceIntegrity.planRevisionId', 'must match sourcePlanRevisionId.');
  if (!/^[a-f0-9]{64}$/.test(sourceIntegrity.canonicalDocumentSha256)) invalid('document.composition.sourceIntegrity.canonicalDocumentSha256', 'must be a lowercase SHA-256 digest of the preserved source Plan document.');
  text(composition.key, 'document.composition.key', 40);

  const meter = object(composition.meter, 'document.composition.meter', ['numerator', 'denominator', 'unit']);
  const meterNumerator = integer(meter.numerator, 'document.composition.meter.numerator', 1, 32);
  const meterDenominator = integer(meter.denominator, 'document.composition.meter.denominator', 1, 32);
  if (meter.unit !== 'quarter-note') invalid('document.composition.meter.unit', 'must equal quarter-note.');
  const ticksPerBar = meterNumerator * 16 / meterDenominator;
  if (!Number.isInteger(ticksPerBar)) invalid('document.composition.meter', 'must be representable on the composition 16th-note grid.');
  const barCount = integer(composition.barCount, 'document.composition.barCount', 1, 4096);
  if (!Array.isArray(composition.sections) || composition.sections.length !== planDocument.sectionInstances.length) {
    invalid('document.composition.sections', 'must map every Plan section instance exactly once.');
  }
  const instanceIds = new Set(planDocument.sectionInstances.map(item => item.id.toLowerCase()));
  const seenInstances = new Set();
  let nextBar = 1;
  for (const [index, raw] of composition.sections.entries()) {
    const path = `document.composition.sections[${index}]`;
    const section = object(raw, path, ['sectionInstanceId', 'name', 'firstBar', 'barCount', 'purpose', 'roles', 'motifIds', 'harmonyNote']);
    const instanceId = uuid(section.sectionInstanceId, `${path}.sectionInstanceId`);
    const expectedInstanceId = planDocument.sectionInstances[index]?.id.toLowerCase();
    if (instanceId !== expectedInstanceId) invalid(`${path}.sectionInstanceId`, 'must match the corresponding Plan occurrence order.');
    if (!instanceIds.has(instanceId) || seenInstances.has(instanceId)) invalid(`${path}.sectionInstanceId`, 'must identify one unique Plan section instance.');
    if (section.firstBar !== nextBar) invalid(`${path}.firstBar`, `must continue the arrangement at bar ${nextBar}.`);
    const length = integer(section.barCount, `${path}.barCount`, 1, 1024);
    text(section.name, `${path}.name`, 160);
    text(section.purpose, `${path}.purpose`, 500);
    if (!Array.isArray(section.roles) || section.roles.length > 16) invalid(`${path}.roles`, 'must be an array with at most 16 instrument roles.');
    section.roles.forEach((role, roleIndex) => text(role, `${path}.roles[${roleIndex}]`, 80));
    if (!Array.isArray(section.motifIds) || section.motifIds.length > 32) invalid(`${path}.motifIds`, 'must be an array with at most 32 motif IDs.');
    section.motifIds.forEach((motifId, motifIndex) => text(motifId, `${path}.motifIds[${motifIndex}]`, 64));
    if (section.harmonyNote !== undefined) text(section.harmonyNote, `${path}.harmonyNote`, 400);
    seenInstances.add(instanceId);
    nextBar += length;
  }
  if (nextBar - 1 !== barCount) invalid('document.composition.barCount', `must equal the section-map total of ${nextBar - 1} bars.`);

  if (!Array.isArray(composition.tempoMap) || composition.tempoMap.length < 1 || composition.tempoMap.length > 128) invalid('document.composition.tempoMap', 'must contain 1 through 128 tempo events.');
  let previousTempoBar = 0;
  for (const [index, raw] of composition.tempoMap.entries()) {
    const path = `document.composition.tempoMap[${index}]`;
    const entry = object(raw, path, ['bar', 'bpm', 'unit', 'feltPulse', 'source']);
    const bar = integer(entry.bar, `${path}.bar`, 1, barCount);
    if (bar <= previousTempoBar) invalid(`${path}.bar`, 'must be strictly increasing.');
    if (index === 0 && bar !== 1) invalid(`${path}.bar`, 'the first tempo event must begin at bar 1.');
    integer(entry.bpm, `${path}.bpm`, 30, 300);
    if (entry.unit !== 'quarter-note') invalid(`${path}.unit`, 'must equal quarter-note.');
    text(entry.feltPulse, `${path}.feltPulse`, 120);
    text(entry.source, `${path}.source`, 160);
    previousTempoBar = bar;
  }

  if (!Array.isArray(composition.motifs) || composition.motifs.length < 1 || composition.motifs.length > 256) invalid('document.composition.motifs', 'must contain 1 through 256 motifs.');
  const motifIds = new Set();
  for (const [index, raw] of composition.motifs.entries()) {
    const path = `document.composition.motifs[${index}]`;
    const motif = object(raw, path, ['id', 'name', 'lengthBars', 'role', 'sourceStatus', 'events', 'ending']);
    const id = text(motif.id, `${path}.id`, 64);
    if (!/^[a-z][a-z0-9_]*$/.test(id) || motifIds.has(id)) invalid(`${path}.id`, 'must be a unique lowercase motif ID.');
    motifIds.add(id);
    text(motif.name, `${path}.name`, 120);
    const lengthBars = integer(motif.lengthBars, `${path}.lengthBars`, 1, 64);
    text(motif.role, `${path}.role`, 80);
    if (!['source_detail', 'draft_choice'].includes(motif.sourceStatus)) invalid(`${path}.sourceStatus`, 'must distinguish source detail from draft choice.');
    if (!Array.isArray(motif.events) || motif.events.length < 1 || motif.events.length > 256) invalid(`${path}.events`, 'must contain 1 through 256 timed events.');
    for (const [eventIndex, rawEvent] of motif.events.entries()) {
      const eventPath = `${path}.events[${eventIndex}]`;
      const event = object(rawEvent, eventPath, ['barOffset', 'start16th', 'duration16ths', 'kind', 'midi', 'role', 'articulation', 'phraseEnd', 'sourceStatus']);
      integer(event.barOffset, `${eventPath}.barOffset`, 0, lengthBars - 1);
      const start16th = integer(event.start16th, `${eventPath}.start16th`, 0, ticksPerBar - 1);
      integer(event.duration16ths, `${eventPath}.duration16ths`, 1, ticksPerBar - start16th);
      if (!['note', 'rest'].includes(event.kind)) invalid(`${eventPath}.kind`, 'must be note or rest.');
      if (event.kind === 'note') integer(event.midi, `${eventPath}.midi`, 24, 96);
      else if (Object.hasOwn(event, 'midi')) invalid(`${eventPath}.midi`, 'must be omitted for a rest.');
      text(event.role, `${eventPath}.role`, 80);
      text(event.articulation, `${eventPath}.articulation`, 80);
      if (event.phraseEnd !== undefined && typeof event.phraseEnd !== 'boolean') invalid(`${eventPath}.phraseEnd`, 'must be a boolean when present.');
      if (event.sourceStatus !== undefined && !['source_detail', 'draft_choice'].includes(event.sourceStatus)) invalid(`${eventPath}.sourceStatus`, 'must distinguish source detail from a technical draft choice.');
    }
    text(motif.ending, `${path}.ending`, 240);
  }
  if (!Array.isArray(composition.placements) || composition.placements.length > 1024) invalid('document.composition.placements', 'must contain at most 1024 motif placements.');
  for (const [index, raw] of composition.placements.entries()) {
    const path = `document.composition.placements[${index}]`;
    const placement = object(raw, path, ['motifId', 'sectionInstanceId', 'firstBar', 'repetitions', 'exactReturn', 'variation']);
    if (!motifIds.has(placement.motifId)) invalid(`${path}.motifId`, 'must reference a motif in this composition.');
    const instanceId = uuid(placement.sectionInstanceId, `${path}.sectionInstanceId`);
    const section = composition.sections.find(item => item.sectionInstanceId.toLowerCase() === instanceId);
    if (!section) invalid(`${path}.sectionInstanceId`, 'must reference a mapped section instance.');
    const motif = composition.motifs.find(item => item.id === placement.motifId);
    const firstBar = integer(placement.firstBar, `${path}.firstBar`, section.firstBar, section.firstBar + section.barCount - 1);
    const repetitions = integer(placement.repetitions, `${path}.repetitions`, 1, 256);
    if (firstBar + motif.lengthBars * repetitions > section.firstBar + section.barCount) invalid(path, 'motif repeats extend beyond their section range.');
    if (typeof placement.exactReturn !== 'boolean') invalid(`${path}.exactReturn`, 'must be a boolean.');
    if (placement.variation !== undefined) text(placement.variation, `${path}.variation`, 240);
  }
  if (!Array.isArray(composition.harmony) || composition.harmony.length > 2048) invalid('document.composition.harmony', 'must contain at most 2048 chord events.');
  const hasExplicitHarmonyScore = Array.isArray(composition.score?.tracks)
    && composition.score.tracks.some(track => track?.id === 'harmony');
  for (const [index, raw] of composition.harmony.entries()) {
    const path = `document.composition.harmony[${index}]`;
    const chord = object(raw, path, ['firstBar', 'barCount', 'start16th', 'duration16ths', 'symbol', 'bassMidi', 'voicingMidi', 'role', 'sourceStatus']);
    const firstBar = integer(chord.firstBar, `${path}.firstBar`, 1, barCount);
    const length = integer(chord.barCount, `${path}.barCount`, 1, barCount);
    if (firstBar + length - 1 > barCount) invalid(path, 'extends beyond the composition.');
    const start16th = chord.start16th === undefined ? null : integer(chord.start16th, `${path}.start16th`, 0, 15);
    const duration16ths = chord.duration16ths === undefined ? null : integer(chord.duration16ths, `${path}.duration16ths`, 1, 16);
    if (start16th !== null && duration16ths !== null && start16th + duration16ths > 16) invalid(path, 'chord event must end within its 16th-note bar grid.');
    text(chord.symbol, `${path}.symbol`, 24);
    if (chord.bassMidi !== undefined) integer(chord.bassMidi, `${path}.bassMidi`, 24, 60);
    if (chord.voicingMidi !== undefined) {
      if (!Array.isArray(chord.voicingMidi) || chord.voicingMidi.length < 2 || chord.voicingMidi.length > 8) invalid(`${path}.voicingMidi`, 'must contain 2 through 8 pitches.');
      chord.voicingMidi.forEach((note, noteIndex) => {
        integer(note, `${path}.voicingMidi[${noteIndex}]`, 24, 88);
        if (noteIndex > 0 && note <= chord.voicingMidi[noteIndex - 1]) invalid(`${path}.voicingMidi`, 'must be strictly ascending with no repeated MIDI pitches.');
      });
      const supportedSymbol = isSupportedHarmonySymbol(chord.symbol);
      const matches = supportedSymbol
        ? hasExplicitHarmonyScore
          ? harmonyVoicingMatchesSymbol(chord.symbol, chord.voicingMidi, chord.bassMidi)
          : harmonyVoicingIncludesDefiningTones(chord.symbol, chord.voicingMidi, chord.bassMidi)
        : !hasExplicitHarmonyScore
          && (chord.bassMidi === undefined || chord.voicingMidi.some(note => note % 12 === chord.bassMidi % 12));
      if (!matches) invalid(`${path}.voicingMidi`, supportedSymbol
        ? 'must include the chord symbol defining tones and agree with its bass note; an explicit harmony score must contain only chord tones.'
        : 'must include its declared bass pitch class; this descriptive harmony label is not a supported chord-symbol spelling.');
    } else if (chord.bassMidi !== undefined) {
      if (hasExplicitHarmonyScore && !isSupportedHarmonySymbol(chord.symbol)) invalid(`${path}.symbol`, 'an explicit harmony score requires a supported chord-symbol spelling.');
      if (isSupportedHarmonySymbol(chord.symbol) && !harmonyBassMatchesSymbol(chord.symbol, chord.bassMidi)) {
        invalid(`${path}.bassMidi`, 'must be a chord tone or the symbol’s explicit slash bass.');
      }
    }
    text(chord.role, `${path}.role`, 160);
    if (!['source_detail', 'draft_choice'].includes(chord.sourceStatus)) invalid(`${path}.sourceStatus`, 'must distinguish a source-defined chord event from a technical draft choice.');
  }
  if (!Array.isArray(composition.roles) || composition.roles.length < 1 || composition.roles.length > 24) invalid('document.composition.roles', 'must contain 1 through 24 instrument roles.');
  for (const [index, raw] of composition.roles.entries()) {
    const path = `document.composition.roles[${index}]`;
    const role = object(raw, path, ['name', 'behavior', 'state']);
    text(role.name, `${path}.name`, 80);
    text(role.behavior, `${path}.behavior`, 600);
    if (!['composed', 'advisory', 'deferred'].includes(role.state)) invalid(`${path}.state`, 'must be composed, advisory, or deferred.');
  }

  const declaredDuration = fraction(composition.durationSeconds, 'document.composition.durationSeconds');
  const calculatedDuration = durationSeconds(composition.tempoMap, composition.sections, meter);
  if (BigInt(declaredDuration.numerator) * BigInt(calculatedDuration.denominator) !== BigInt(calculatedDuration.numerator) * BigInt(declaredDuration.denominator)) {
    invalid('document.composition.durationSeconds', `must equal the tempo-map duration ${calculatedDuration.numerator}/${calculatedDuration.denominator}.`);
  }
  const frames = fraction(composition.semanticFramesAt25Fps, 'document.composition.semanticFramesAt25Fps');
  if (BigInt(frames.numerator) * BigInt(calculatedDuration.denominator) !== BigInt(semanticFramesPerSecond) * BigInt(calculatedDuration.numerator) * BigInt(frames.denominator)) {
    invalid('document.composition.semanticFramesAt25Fps', `must equal exact duration multiplied by ${semanticFramesPerSecond} semantic frames per second.`);
  }

  const rehearsal = object(composition.rehearsal, 'document.composition.rehearsal', ['format', 'abc', 'sha256', 'sectionTunes', 'transitions', 'barCount', 'ticksPerBar', 'label']);
  if (rehearsal.format !== 'abcjs-composition-sketch') invalid('document.composition.rehearsal.format', 'must identify the local ABCJS composition sketch.');
  const abc = text(rehearsal.abc, 'document.composition.rehearsal.abc', 256_000);
  if (!/^[a-f0-9]{64}$/.test(rehearsal.sha256) || createHash('sha256').update(abc, 'utf8').digest('hex') !== rehearsal.sha256) invalid('document.composition.rehearsal.sha256', 'must match the exact ABC sketch bytes.');
  if (rehearsal.barCount !== barCount) invalid('document.composition.rehearsal.barCount', 'must cover the complete composition.');
  if (rehearsal.ticksPerBar !== ticksPerBar) invalid('document.composition.rehearsal.ticksPerBar', 'must match the stated meter and 16th-note grid.');
  text(rehearsal.label, 'document.composition.rehearsal.label', 200);
  if (!Array.isArray(rehearsal.sectionTunes) || rehearsal.sectionTunes.length !== composition.sections.length) invalid('document.composition.rehearsal.sectionTunes', 'must provide one current-revision audition per section.');
  for (const [index, raw] of rehearsal.sectionTunes.entries()) {
    const path = `document.composition.rehearsal.sectionTunes[${index}]`;
    const tune = object(raw, path, ['sectionInstanceId', 'abc', 'sha256']);
    if (tune.sectionInstanceId.toLowerCase() !== composition.sections[index].sectionInstanceId.toLowerCase()) invalid(`${path}.sectionInstanceId`, 'must match the section map order.');
    const tuneAbc = text(tune.abc, `${path}.abc`, 64_000);
    if (!/^[a-f0-9]{64}$/.test(tune.sha256) || createHash('sha256').update(tuneAbc, 'utf8').digest('hex') !== tune.sha256) invalid(`${path}.sha256`, 'must match the exact section ABC bytes.');
  }
  if (!Array.isArray(rehearsal.transitions) || rehearsal.transitions.length > 64) invalid('document.composition.rehearsal.transitions', 'must contain at most 64 named cross-section auditions.');
  const transitionIds = new Set();
  for (const [index, raw] of rehearsal.transitions.entries()) {
    const path = `document.composition.rehearsal.transitions[${index}]`;
    const transition = object(raw, path, ['id', 'label', 'firstBar', 'barCount', 'abc', 'sha256']);
    const id = text(transition.id, `${path}.id`, 64);
    if (!/^[a-z][a-z0-9_]*$/.test(id) || transitionIds.has(id)) invalid(`${path}.id`, 'must be a unique lowercase transition ID.');
    transitionIds.add(id);
    text(transition.label, `${path}.label`, 120);
    const firstBar = integer(transition.firstBar, `${path}.firstBar`, 1, barCount);
    const length = integer(transition.barCount, `${path}.barCount`, 1, barCount);
    if (firstBar + length - 1 > barCount) invalid(path, 'extends beyond the composition.');
    const transitionAbc = text(transition.abc, `${path}.abc`, 64_000);
    if (!/^[a-f0-9]{64}$/.test(transition.sha256) || createHash('sha256').update(transitionAbc, 'utf8').digest('hex') !== transition.sha256) invalid(`${path}.sha256`, 'must match the exact transition ABC bytes.');
  }

  const rendererExport = object(composition.rendererExport, 'document.composition.rendererExport', ['status', 'dialect', 'abc', 'adaptedStyle', 'adaptedLyrics', 'limitations', 'stylePolicy', 'frameBudget']);
  if (rendererExport.status !== 'blocked') invalid('document.composition.rendererExport.status', 'must remain blocked until native-dialect and long-form runtime qualification passes.');
  text(rendererExport.dialect, 'document.composition.rendererExport.dialect', 120);
  if (rendererExport.abc !== null) text(rendererExport.abc, 'document.composition.rendererExport.abc', 256_000);
  text(rendererExport.adaptedStyle, 'document.composition.rendererExport.adaptedStyle', RENDERER_CAPABILITY_POLICY.applicationLimits.compiledStyleMaxUtf16CodeUnits);
  text(rendererExport.adaptedLyrics, 'document.composition.rendererExport.adaptedLyrics', RENDERER_CAPABILITY_POLICY.applicationLimits.lyricsMaxUtf16CodeUnits);
  if (!Array.isArray(rendererExport.limitations) || rendererExport.limitations.length < 1 || rendererExport.limitations.length > 32) invalid('document.composition.rendererExport.limitations', 'must list 1 through 32 explicit loss or qualification items.');
  rendererExport.limitations.forEach((item, index) => text(item, `document.composition.rendererExport.limitations[${index}]`, 500));
  text(rendererExport.stylePolicy, 'document.composition.rendererExport.stylePolicy', 300);
  const frameBudget = object(rendererExport.frameBudget, 'document.composition.rendererExport.frameBudget', [
    'exactFramesNumerator', 'exactFramesDenominator', 'roundedFrames',
    'currentUiDefaultFrames', 'currentUiDefaultSeconds',
    'controlPlaneMaxFrames', 'controlPlaneMaxSeconds',
    'upstreamV081DefaultFrames', 'upstreamV081DefaultSeconds'
  ]);
  integer(frameBudget.exactFramesNumerator, 'document.composition.rendererExport.frameBudget.exactFramesNumerator', 1, 1_000_000_000);
  integer(frameBudget.exactFramesDenominator, 'document.composition.rendererExport.frameBudget.exactFramesDenominator', 1, 1_000_000_000);
  integer(frameBudget.roundedFrames, 'document.composition.rendererExport.frameBudget.roundedFrames', 1, 100_000);
  integer(frameBudget.currentUiDefaultFrames, 'document.composition.rendererExport.frameBudget.currentUiDefaultFrames', 1, 100_000);
  number(frameBudget.currentUiDefaultSeconds, 'document.composition.rendererExport.frameBudget.currentUiDefaultSeconds', 0.001, 100_000);
  integer(frameBudget.controlPlaneMaxFrames, 'document.composition.rendererExport.frameBudget.controlPlaneMaxFrames', 1, 100_000);
  number(frameBudget.controlPlaneMaxSeconds, 'document.composition.rendererExport.frameBudget.controlPlaneMaxSeconds', 0.001, 100_000);
  integer(frameBudget.upstreamV081DefaultFrames, 'document.composition.rendererExport.frameBudget.upstreamV081DefaultFrames', 1, 100_000);
  number(frameBudget.upstreamV081DefaultSeconds, 'document.composition.rendererExport.frameBudget.upstreamV081DefaultSeconds', 0.001, 100_000);
  if (frameBudget.roundedFrames !== Math.round(frameBudget.exactFramesNumerator / frameBudget.exactFramesDenominator)) invalid('document.composition.rendererExport.frameBudget.roundedFrames', 'must be the nearest integer to the exact 25-fps frame count.');
  if (frameBudget.currentUiDefaultSeconds !== frameBudget.currentUiDefaultFrames / semanticFramesPerSecond) invalid('document.composition.rendererExport.frameBudget.currentUiDefaultSeconds', `must equal currentUiDefaultFrames divided by ${semanticFramesPerSecond} fps.`);
  if (frameBudget.controlPlaneMaxSeconds !== frameBudget.controlPlaneMaxFrames / semanticFramesPerSecond) invalid('document.composition.rendererExport.frameBudget.controlPlaneMaxSeconds', `must equal controlPlaneMaxFrames divided by ${semanticFramesPerSecond} fps.`);
  if (frameBudget.upstreamV081DefaultSeconds !== frameBudget.upstreamV081DefaultFrames / semanticFramesPerSecond) invalid('document.composition.rendererExport.frameBudget.upstreamV081DefaultSeconds', `must equal upstreamV081DefaultFrames divided by ${semanticFramesPerSecond} fps.`);
  if (frameBudget.currentUiDefaultFrames !== RENDERER_CAPABILITY_POLICY.applicationLimits.commitPanelDefaultSemanticMaxTokens
      || frameBudget.controlPlaneMaxFrames !== RENDERER_CAPABILITY_POLICY.applicationLimits.generationSemanticMaxTokens
      || frameBudget.upstreamV081DefaultFrames !== RENDERER_CAPABILITY_POLICY.renderer.fallbackSemanticMaxTokens) {
    invalid('document.composition.rendererExport.frameBudget', 'must record the current Commit UI default, control-plane request policy maximum, and checked-out renderer fallback semantic default.');
  }
  if (frameBudget.currentUiDefaultFrames > frameBudget.controlPlaneMaxFrames || frameBudget.upstreamV081DefaultFrames > frameBudget.controlPlaneMaxFrames) invalid('document.composition.rendererExport.frameBudget', 'the UI and upstream defaults must fit within the control-plane validation maximum.');
  if (frameBudget.roundedFrames > frameBudget.controlPlaneMaxFrames) invalid('document.composition.rendererExport.frameBudget.roundedFrames', 'must fit within the control-plane validation maximum; this does not qualify runtime capacity.');
  const exactFrames = fraction(composition.semanticFramesAt25Fps, 'document.composition.semanticFramesAt25Fps');
  if (BigInt(frameBudget.exactFramesNumerator) * BigInt(exactFrames.denominator) !== BigInt(exactFrames.numerator) * BigInt(frameBudget.exactFramesDenominator)) invalid('document.composition.rendererExport.frameBudget', 'must equal the exact frame count derived from the tempo map.');

  if (!Array.isArray(composition.provenance) || composition.provenance.length < 1 || composition.provenance.length > 64) invalid('document.composition.provenance', 'must contain 1 through 64 evidence notes.');
  for (const [index, raw] of composition.provenance.entries()) {
    const path = `document.composition.provenance[${index}]`;
    const source = object(raw, path, ['kind', 'source', 'observation', 'musicalRole', 'confidence', 'relevance']);
    text(source.kind, `${path}.kind`, 60);
    text(source.source, `${path}.source`, 240);
    text(source.observation, `${path}.observation`, 500);
    text(source.musicalRole, `${path}.musicalRole`, 240);
    if (!['high', 'medium', 'low', 'unverified'].includes(source.confidence)) invalid(`${path}.confidence`, 'must state the evidence confidence.');
    text(source.relevance, `${path}.relevance`, 240);
  }

  validateCompositionScore(composition);

  return structuredClone(composition);
}
