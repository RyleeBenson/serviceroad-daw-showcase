import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { applyCoproducerProposal, getCoproducerHistory, saveCoproducerProposal } from '../src/coproducer-repository.mjs';
import { coproducerAssistantContent, compileCoproducerProposal } from '../src/coproducer.mjs';
import { validateConnectedSong } from '../src/connected-song.mjs';
import { getSongPlan } from '../src/song-plan-repository.mjs';
import { validateConversationProposalIntegrity } from '../src/conversation-proposal-integrity.mjs';
import { sha256Hex, stableJson } from '../src/domain.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const mode = process.argv[2];
if (!['--check', '--persist'].includes(mode)) {
  throw new Error('Usage: node --env-file-if-exists=.env scripts/recover-retained-connected-song.mjs --check|--persist');
}
const evidenceDir = process.env.SR_RECOVERY_EVIDENCE
  || '~/.codex/visualizations/2026/09/27/01a0e04e-5af6-7262-9f46-87f9cd576cc9/bounded-completion-evidence';
const recordPath = path.join(evidenceDir, 'recovery-patch-record.json');
const originalPath = path.join(evidenceDir, 'retained-private-candidate.json');
const recoveredPath = path.join(evidenceDir, 'recovered-private-candidate.json');
const equivalencePath = path.join(evidenceDir, 'abcjs-chord-equivalence.json');
const record = JSON.parse(fs.readFileSync(recordPath, 'utf8'));
const originalBytes = fs.readFileSync(originalPath);
const recoveredBytes = fs.readFileSync(recoveredPath);
const originalCandidate = JSON.parse(originalBytes.toString('utf8'));
const recoveredCandidate = JSON.parse(recoveredBytes.toString('utf8'));
const originalHash = sha256Hex(originalBytes);
const recoveredHash = sha256Hex(recoveredBytes);
const recoveredCanonicalHash = sha256Hex(stableJson(recoveredCandidate));
const expectedSongId = record.source.songId;
const transitionKeys = ['tr_open_pick', 'tr_pick_fast', 'tr_fast_return'];

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

function compareMultisets(left, right) {
  const count = rows => {
    const map = new Map();
    for (const row of rows) {
      const { owner, ...musical } = row;
      const key = stableJson({ ...musical, symbol: normalizeChordLabel(musical.symbol) });
      map.set(key, (map.get(key) || 0) + 1);
    }
    return [...map].sort(([a], [b]) => a.localeCompare(b));
  };
  return stableJson(count(left)) === stableJson(count(right));
}

function normalizeChordLabel(symbol) {
  return symbol === 'D6/9' ? 'D6add9' : symbol;
}

function schedule(song, { expandTransitions = false } = {}) {
  const firstBars = new Map();
  let nextBar = 1;
  for (const section of song.sections) {
    firstBars.set(section.sequenceId.toLowerCase(), nextBar);
    nextBar += section.barCount;
  }
  const phrases = new Map(song.phrases.map(phrase => [phrase.key, phrase]));
  const events = new Map(song.phrases.map(phrase => [phrase.key, []]));
  for (const event of song.phraseEvents) events.get(event.phraseKey).push(event);
  const rows = [];
  for (const placement of song.placements) {
    const phrase = phrases.get(placement.phraseKey);
    const origin = firstBars.get(placement.sequenceId.toLowerCase());
    for (let repetition = 0; repetition < placement.repetitions; repetition += 1) {
      for (const event of events.get(placement.phraseKey)) {
        rows.push({
          voice: phrase.trackKey,
          bar: origin + placement.firstBarOffset + repetition * phrase.lengthBars + event.barOffset,
          start16th: event.start16th,
          duration16ths: event.duration16ths,
          kind: event.kind,
          midi: event.midi == null ? null : event.midi + (event.kind === 'note' ? placement.transposeSemitones : 0),
          drumName: event.drumName ?? null,
          symbol: null,
          voicingMidi: null,
          owner: { kind: 'placement', phraseKey: placement.phraseKey, sequenceId: placement.sequenceId }
        });
      }
    }
  }
  if (expandTransitions) {
    for (const transition of song.transitions) {
      const section = song.sections.find(item => item.sequenceId.toLowerCase() === transition.fromSequenceId.toLowerCase());
      const start = firstBars.get(transition.fromSequenceId.toLowerCase()) + section.barCount - transition.fromBars;
      const phrase = phrases.get(transition.phraseKey);
      for (const event of events.get(transition.phraseKey)) {
        rows.push({
          voice: phrase.trackKey,
          bar: start + event.barOffset,
          start16th: event.start16th,
          duration16ths: event.duration16ths,
          kind: event.kind,
          midi: event.midi,
          drumName: event.drumName ?? null,
          symbol: null,
          voicingMidi: null,
          owner: { kind: 'transition', phraseKey: transition.phraseKey, sequenceId: transition.fromSequenceId }
        });
      }
    }
  }
  for (const chord of song.harmony) {
    rows.push({
      voice: 'harmony',
      bar: firstBars.get(chord.sequenceId.toLowerCase()) + chord.barOffset,
      start16th: chord.start16th,
      duration16ths: chord.duration16ths,
      kind: 'chord',
      midi: null,
      drumName: null,
      symbol: normalizeChordLabel(chord.symbol),
      voicingMidi: chord.voicingMidi
    });
  }
  return rows;
}

function assertRecoveryPatchIsBounded() {
  const expected = structuredClone(originalCandidate);
  const song = expected.operations?.[0]?.song;
  assert(song, 'Retained candidate does not contain the connected-song operation.');
  for (const phraseKey of transitionKeys) {
    const phrase = song.phrases.find(item => item.key === phraseKey);
    assert(phrase?.lengthBars === 1, `Unexpected retained ${phraseKey} source length.`);
    phrase.lengthBars = 2;
    const roles = {
      tr_open_pick: 'Two-bar boundary transition',
      tr_pick_fast: 'Two-bar drum-led launch',
      tr_fast_return: 'Two-bar hook-return handoff'
    };
    phrase.role = roles[phraseKey];
    const sourceEvents = song.phraseEvents.filter(item => item.phraseKey === phraseKey);
    for (const event of sourceEvents) song.phraseEvents.push({ ...event, barOffset: 1 });
  }
  song.placements = song.placements.filter(item => !transitionKeys.includes(item.phraseKey));
  const chord = song.harmony.find(item => item.symbol === 'D6/9');
  assert(chord && stableJson(chord.voicingMidi) === stableJson([38, 45, 50, 54, 57, 59, 64]), 'The authorized chord alias source voicing changed.');
  chord.symbol = 'D6add9';
  assert(stableJson(expected) === stableJson(recoveredCandidate), 'Recovered candidate contains an edit outside the recorded bridge and verified chord-label patches.');
}

assert(originalHash === record.source.originalFileSha256, 'Retained provider candidate SHA-256 does not match the immutable record.');
assert(recoveredHash === record.recoveredCandidateSha256, 'Recovered derivative file SHA-256 does not match its patch record.');
assert(recoveredCanonicalHash === record.recoveredCandidateCanonicalSha256, 'Recovered derivative canonical SHA-256 does not match its patch record.');
assert(record.chordAlias?.status === 'verified_by_compiler_and_ABCJS_equivalence', 'Chord alias has not passed the compiled/rehearsal equivalence gate.');
assertRecoveryPatchIsBounded();

const plan = await getSongPlan(expectedSongId);
assert(plan?.songId?.toLowerCase() === expectedSongId.toLowerCase(), 'Current Song Plan could not be loaded.');
const base = plan.currentRevision;
const baseDocumentHash = sha256Hex(stableJson(base.document));
assert(base.id.toLowerCase() === record.base.revisionId.toLowerCase(), 'Current Plan revision no longer matches the approved recovery base.');
assert(base.revisionNumber === record.base.revisionNumber, 'Current Plan revision number no longer matches the approved recovery base.');
assert(baseDocumentHash === record.base.documentSha256, 'Current Plan document hash no longer matches the approved recovery base.');
const history = await getCoproducerHistory(expectedSongId);
assert(history?.thread?.id?.toLowerCase() === record.source.threadId.toLowerCase(), 'The original Coproducer thread could not be reconciled.');
const request = history.messages.find(message => message.id.toLowerCase() === record.source.userMessageId.toLowerCase()
  && message.role === 'user' && message.kind === 'request');
const failureNotice = history.messages.find(message => message.id.toLowerCase() === record.source.failureNoticeId.toLowerCase()
  && message.role === 'assistant' && message.kind === 'notice');
assert(request && failureNotice, 'The original request and failure notice must remain present.');
assert(failureNotice.context?.failure?.messageId?.toLowerCase() === request.id.toLowerCase(), 'Failure record no longer points at the retained request.');
const storedCandidate = failureNotice.context.failure.structuredProposal;
assert(storedCandidate && sha256Hex(stableJson(storedCandidate)) === record.source.originalStructuredProposalSha256, 'The failure notice no longer retains the exact provider candidate.');
assert(history.proposals.some(proposal => proposal.id.toLowerCase() === '6a77f609-8718-46c6-93bb-a01e1981c3db'
  && proposal.status === 'proposed'), 'The retained optional unaccepted idea proposal is not available.');

const originalSong = originalCandidate.operations[0].song;
const recoveredSong = recoveredCandidate.operations[0].song;
assert(originalSong.sections.reduce((sum, section) => sum + section.barCount, 0) === 74, 'Source arrangement is not the expected 74 bars.');
assert(stableJson(originalSong.sections) === stableJson(recoveredSong.sections), 'Bridge recovery changed section lengths or identities.');
assert(stableJson(originalSong.tempoMap) === stableJson(recoveredSong.tempoMap), 'Bridge recovery changed tempo mapping.');
assert(recoveredSong.phrases.filter(phrase => transitionKeys.includes(phrase.key)).every(phrase => phrase.lengthBars === 2), 'Every recovered bridge must span two bars.');
assert(recoveredSong.phrases.filter(phrase => transitionKeys.includes(phrase.key)).every(phrase => phrase.relation === 'transition' && phrase.relatedPhraseKey === null), 'New bridge contract must use transition with null relatedPhraseKey.');
assert(recoveredSong.placements.every(placement => !transitionKeys.includes(placement.phraseKey)), 'A redundant transition placement remains.');
assert(record.removedPlacements.length === 6, 'The recovery record does not name all six removed placements.');
assert(record.bridgeBars.map(item => `${item.sourceFinalBar}:${item.destinationFirstBar}`).join(',') === '9:10,17:18,65:66', 'The bridge map changed from the approved boundary bars.');
const reference = schedule(originalSong);
const recoveredSchedule = schedule(recoveredSong, { expandTransitions: true });
assert(reference.length === recoveredSchedule.length, 'Recovered musical event count differs from the authored diagnostic reference.');
assert(compareMultisets(reference, recoveredSchedule), 'Recovered event multiset differs from the original authored placement-and-harmony reference.');
const authoredBars = new Set(recoveredSchedule.filter(event => event.kind !== 'rest').map(event => event.bar));
assert(authoredBars.size === 74, 'Recovery introduced an empty bar in the arrangement.');
const drums = new Set(recoveredSong.tracks.filter(track => ['drums', 'percussion'].includes(track.role)).map(track => track.key));
for (const voice of new Set(recoveredSchedule.map(event => event.voice).filter(id => !drums.has(id)))) {
  const events = recoveredSchedule.filter(event => event.voice === voice && event.kind !== 'rest')
    .sort((a, b) => a.bar - b.bar || a.start16th - b.start16th);
  let previousBar = -1;
  let previousEnd = 0;
  for (const event of events) {
    if (event.bar !== previousBar) { previousBar = event.bar; previousEnd = 0; }
    assert(event.start16th >= previousEnd, `Recovered voice ${voice} contains an unintended overlap.`);
    previousEnd = event.start16th + event.duration16ths;
  }
}
const transitionRows = recoveredSchedule.filter(event => event.owner?.kind === 'transition');
const authoredRows = recoveredSchedule.filter(event => event.owner?.kind === 'placement');
for (const bridge of transitionRows) {
  const overlap = authoredRows.some(event => event.voice === bridge.voice && event.bar === bridge.bar
    && bridge.start16th < event.start16th + event.duration16ths
    && event.start16th < bridge.start16th + bridge.duration16ths);
  assert(!overlap, `Transition ${bridge.owner.phraseKey} overlaps authored voice material.`);
}
const bridgeEvents = record.recoveredEventProvenance || [];
assert(bridgeEvents.length === 20, 'Every expanded bridge event must have a provenance row.');

const requestIdeas = [];
for (const proposal of history.proposals) {
  for (const operation of proposal.operations || []) {
    if (['create_passage', 'revise_passage'].includes(operation.type) && operation.passage) {
      requestIdeas.push({ proposalId: proposal.id, baseRevisionId: proposal.baseRevisionId,
        status: proposal.status, userAccepted: false, passage: operation.passage,
        contentSha256: operation.passage.contentSha256 });
    }
  }
}
const compiled = compileCoproducerProposal({
  document: base.document,
  response: recoveredCandidate,
  idSeed: request.id,
  requestMessage: request.content,
  requestMode: 'conversation',
  conversationIdeas: requestIdeas
});
assert(compiled.operations.length === 1 && compiled.operations[0].type === 'develop_connected_song', 'Canonical compiler did not produce one connected-song operation.');
validateConversationProposalIntegrity({ beforeDocument: compiled.beforeDocument, afterDocument: compiled.afterDocument, operations: compiled.operations });
const connectedSong = compiled.operations[0].connectedSong;
const canonical = validateConnectedSong(connectedSong, { draft: base.document.conversationDraft });
assert(canonical.id === connectedSong.id && canonical.contentSha256 === connectedSong.contentSha256, 'Canonical connected-song reconstruction failed.');
assert(connectedSong.reviewState === 'draft' && connectedSong.userAccepted === false, 'Recovered connected Song must remain unaccepted.');
assert(connectedSong.barCount === 74 && connectedSong.score.events.length === 464, 'Canonical output changed the expected arrangement/event bounds.');
assert(stableJson(connectedSong.tempoMap) === stableJson(recoveredSong.tempoMap), 'Canonical compiler changed the authored tempo map.');
assert(connectedSong.transitions.map(item => `${item.firstBar}:${item.barCount}`).join(',') === '9:2,17:2,65:2', 'Canonical transition spans do not match the authorized boundary windows.');
const quartersPerBar = connectedSong.source.sharedBrief.meter.numerator * 4 / connectedSong.source.sharedBrief.meter.denominator;
const secondsByTempo = connectedSong.sections.reduce((total, section) => {
  for (let bar = section.firstBar; bar < section.firstBar + section.barCount; bar += 1) {
    let bpm = connectedSong.tempoMap[0].bpm;
    for (const change of connectedSong.tempoMap) {
      if (change.bar > bar) break;
      bpm = change.bpm;
    }
    total += quartersPerBar * 60 / bpm;
  }
  return total;
}, 0);
assert(Math.round(secondsByTempo * 1000) / 1000 === connectedSong.durationSeconds, 'Tempo-derived duration does not match the canonical compiler.');
assert(connectedSong.source.ideaUses.every(idea => requestIdeas.some(candidate => candidate.proposalId.toLowerCase() === idea.proposalId.toLowerCase()
  && candidate.contentSha256 === idea.contentSha256 && candidate.userAccepted === false)), 'Optional unaccepted idea references do not resolve.');
const transitionEvents = connectedSong.score.events.filter(event => event.sourceKind === 'transition');
assert(transitionEvents.length === 20 && new Set(transitionEvents.map(event => event.eventId)).size === 20, 'Canonical bridge expansion does not yield 20 unique transition event IDs.');
const compiledMusicalSchedule = connectedSong.score.events.map(event => ({
  voice: event.voiceId,
  bar: event.bar,
  start16th: event.start16th,
  duration16ths: event.duration16ths,
  kind: event.kind,
  midi: event.midi,
  drumName: event.drumName,
  symbol: event.symbol,
  voicingMidi: event.voicingMidi
}));
assert(compareMultisets(recoveredSchedule, compiledMusicalSchedule), 'Canonical compiled score differs from the recovered authored event schedule.');
assert(stableJson(transitionEvents.map(event => event.eventId).sort()) === stableJson(bridgeEvents.map(event => event.derivedEventId).sort()), 'Derived event IDs no longer match the recovery provenance map.');
const sourceRecipe = originalCandidate.operations[0].song;
const recoveredRecipe = recoveredCandidate.operations[0].song;
const sourceTransitions = sourceRecipe.transitions;
for (const provenance of bridgeEvents) {
  const event = transitionEvents.find(item => item.eventId === provenance.derivedEventId);
  assert(event && event.bar === provenance.absoluteBar && event.sourcePhraseKey === provenance.phraseKey
    && event.sourceEventIndex === provenance.sourceEventIndex, 'Derived event provenance does not match its compiled transition event.');
  const sourceIndex = Number(provenance.sourcePhraseEventPointer.match(/\/(\d+)$/)?.[1]);
  const recoveredIndex = Number(provenance.recoveredPhraseEventPointer.match(/\/(\d+)$/)?.[1]);
  const placementIndex = Number(provenance.originalPlacementOccurrence.jsonPointer.match(/\/(\d+)$/)?.[1]);
  const sourceEvent = sourceRecipe.phraseEvents[sourceIndex];
  const recoveredEvent = recoveredRecipe.phraseEvents[recoveredIndex];
  const originalPlacement = sourceRecipe.placements[placementIndex];
  assert(sourceEvent && recoveredEvent && originalPlacement, 'A recovery provenance pointer does not resolve.');
  assert(sourceEvent.phraseKey === provenance.phraseKey && recoveredEvent.phraseKey === provenance.phraseKey
    && originalPlacement.phraseKey === provenance.phraseKey, 'A recovery provenance pointer resolves to a different phrase.');
  assert(sourceEvent.start16th === recoveredEvent.start16th && sourceEvent.duration16ths === recoveredEvent.duration16ths
    && sourceEvent.kind === recoveredEvent.kind && sourceEvent.midi === recoveredEvent.midi
    && sourceEvent.drumName === recoveredEvent.drumName, 'A copied bridge event changed its musical attributes.');
  const transition = sourceTransitions.find(item => item.phraseKey === provenance.phraseKey);
  assert(transition, 'Provenance phrase does not resolve to the original transition.');
  const expectedSequence = recoveredEvent.barOffset === 0 ? transition.fromSequenceId : transition.toSequenceId;
  assert(originalPlacement.sequenceId.toLowerCase() === expectedSequence.toLowerCase()
    && provenance.originalPlacementOccurrence.sequenceId.toLowerCase() === expectedSequence.toLowerCase(), 'Original placement provenance points at the wrong side of a boundary.');
  assert(provenance.originalPlacementOccurrence.globalBar === provenance.absoluteBar, 'Original placement occurrence bar does not resolve to the derived event bar.');
}
const equivalence = JSON.parse(fs.readFileSync(equivalencePath, 'utf8'));
assert(equivalence.sourceArtifact.id === connectedSong.id && equivalence.sourceArtifact.contentSha256 === connectedSong.contentSha256, 'ABCJS equivalence was checked against a different compiled artifact.');
assert(equivalence.checks.canonicalCompiledPitchesOnsetsDurationsMatch && equivalence.checks.aliasParsedPitchesOnsetsDurationsMatch && equivalence.checks.allFullSectionTransitionRangesCovered, 'ABCJS equivalence proof is incomplete.');
const expectedArtifact = record.chordAlias;
assert(expectedArtifact.canonicalCompilerArtifactId === connectedSong.id && expectedArtifact.canonicalCompilerArtifactSha256 === connectedSong.contentSha256, 'Compiler artifact differs from the one used to approve the chord alias.');

const requestRecoveryKey = sha256Hex(stableJson({
  recoveryType: record.recoveryType,
  songId: expectedSongId.toLowerCase(),
  sourceResponseId: record.source.providerResponseId,
  recoveredCandidateSha256: recoveredHash,
  baseRevisionId: base.id.toLowerCase()
}));
const recoveryContext = {
  schemaVersion: 1,
  recoveryType: record.recoveryType,
  recoveryKey: requestRecoveryKey,
  artifactLabel: 'local_recovered_derivative_not_untouched_provider_output',
  originalRequest: { messageId: request.id, contentSha256: sha256Hex(request.content) },
  originalProviderResponse: {
    responseId: record.source.providerResponseId,
    retainedStructuredProposalSha256: record.source.originalStructuredProposalSha256,
    retainedCandidateFileSha256: originalHash
  },
  originalFailure: {
    noticeId: failureNotice.id,
    failureContextSha256: sha256Hex(stableJson(failureNotice.context.failure)),
    stage: failureNotice.context.failure.stage,
    validationErrorCode: failureNotice.context.failure.validationError?.code || null
  },
  baseRevision: { id: base.id, revisionNumber: base.revisionNumber, documentSha256: baseDocumentHash },
  recoveredCandidate: { fileSha256: recoveredHash, canonicalSha256: recoveredCanonicalHash },
  contractCorrection: record.contractCorrection,
  boundedBridgeEdit: {
    spans: record.bridgeBars,
    transitionExpansionOwner: 'song.transitions exactly once',
    removedPlacementCount: record.removedPlacements.length,
    reference: 'original authored placements and harmony; source transitions were not expanded in the reference',
    musicalMultisetSha256: sha256Hex(stableJson(reference.map(row => {
      const { owner, ...musical } = row;
      return { ...musical, symbol: normalizeChordLabel(musical.symbol) };
    }).sort((a, b) => stableJson(a).localeCompare(stableJson(b)))))
  },
  chordAlias: record.chordAlias,
  patch: record.patch,
  derivedEventProvenance: bridgeEvents,
  compiledArtifact: {
    id: connectedSong.id,
    contentSha256: connectedSong.contentSha256,
    barCount: connectedSong.barCount,
    durationSeconds: connectedSong.durationSeconds,
    reviewState: connectedSong.reviewState,
    userAccepted: connectedSong.userAccepted
  },
  rehearsalEquivalence: { parser: equivalence.parser, report: 'abcjs-chord-equivalence.json', tunesChecked: equivalence.checks.tunes }
};

let finalResult = {
  mode,
  providerInvoked: false,
  songId: expectedSongId,
  baseRevisionId: base.id,
  recoveredCandidateSha256: recoveredHash,
  connectedSongId: connectedSong.id,
  connectedSongSha256: connectedSong.contentSha256,
  barCount: connectedSong.barCount,
  durationSeconds: connectedSong.durationSeconds,
  eventCount: connectedSong.score.events.length,
  transitionEventCount: transitionEvents.length,
  referenceEventCount: reference.length,
  referenceScheduleSha256: sha256Hex(stableJson(reference.map(row => {
    const { owner, ...musical } = row;
    return { ...musical, symbol: normalizeChordLabel(musical.symbol) };
  }).sort((a, b) => stableJson(a).localeCompare(stableJson(b))))),
  referenceScheduleMatchesRecoveredAndCompiledScore: true,
  originalRequestCountBeforeSave: history.messages.filter(message => message.role === 'user' && message.kind === 'request').length,
  proposalCountBeforeSave: history.proposals.length,
  status: 'validated_local_derivative_ready'
};

if (mode === '--check') {
  const report = {
    diagnosticSweepCompletedBeforeCanonicalCompilation: true,
    providerInvoked: false,
    t4OrFullSongGenerationStarted: false,
    currentBase: { revisionId: base.id, revisionNumber: base.revisionNumber, documentSha256: baseDocumentHash },
    source: {
      requestMessageId: request.id,
      failureNoticeId: failureNotice.id,
      providerResponseId: record.source.providerResponseId,
      originalCandidateSha256: originalHash,
      retainedFailureCandidateVerified: true
    },
    recovery: {
      candidateSha256: recoveredHash,
      patchFields: record.patch.length,
      sectionLengthsAndTempoPreserved: true,
      arrangementBars: connectedSong.barCount,
      referenceEventCount: reference.length,
      compiledEventCount: compiledMusicalSchedule.length,
      exactMusicalMultisetMatch: true,
      transitionBars: connectedSong.transitions.map(item => ({ firstBar: item.firstBar, barCount: item.barCount })),
      transitionEventCount: transitionEvents.length,
      uniqueTransitionEventIds: new Set(transitionEvents.map(event => event.eventId)).size === transitionEvents.length,
      resolvedProvenanceRows: bridgeEvents.length,
      noEmptyBars: authoredBars.size === connectedSong.barCount,
      noUnintendedPitchedOverlap: true,
      noTransitionOverlapWithAuthoredVoiceMaterial: true,
      tempoDerivedDurationSeconds: connectedSong.durationSeconds,
      optionalIdeaReferences: connectedSong.source.ideaUses.length,
      preservedPassageReferences: connectedSong.source.preservedPassages.length
    },
    chordAlias: record.chordAlias,
    abcjs: {
      parser: equivalence.parser,
      report: 'abcjs-chord-equivalence.json',
      fullSectionTransitionTunesChecked: equivalence.checks.tunes,
      compiledAndRelabeledPitchesOnsetsDurationsMatch: true
    },
    canonicalCompiler: { artifactId: connectedSong.id, artifactSha256: connectedSong.contentSha256 },
    stateBeforePersistence: { proposalCount: history.proposals.length, userRequestCount: finalResult.originalRequestCountBeforeSave }
  };
  const reportPath = path.join(evidenceDir, 'recovery-final-verification.json');
  fs.writeFileSync(reportPath, JSON.stringify(report, null, 2) + '\n', { mode: 0o600 });
  fs.chmodSync(reportPath, 0o600);
  finalResult.verificationReport = reportPath;
}

if (mode === '--persist') {
  const existingMessage = history.messages.find(message => message.kind === 'proposal'
    && message.context?.recoveryContext?.recoveryKey === requestRecoveryKey);
  let savedProposal;
  if (existingMessage) {
    savedProposal = history.proposals.find(proposal => proposal.id.toLowerCase() === existingMessage.proposalId?.toLowerCase());
    assert(savedProposal, 'Recovery-key message exists but its proposal record is missing; refusing duplicate save.');
  } else {
    assert(base.id.toLowerCase() === record.base.revisionId.toLowerCase(), 'Base revision changed immediately before save.');
    compiled.summary = `Recovered local derivative: ${compiled.summary}`.slice(0, 300);
    const assistantContent = [
      `Recovered local derivative of retained provider response ${record.source.providerResponseId}. This is not the untouched provider output; the original response and failure notice remain preserved.`,
      'Contract correction: new transition phrases use a null relatedPhraseKey; song.transitions owns their expansion once, while valid legacy transition keys remain unchanged.',
      'Bounded bridge edit: three bridges occupy their existing final source bar and first destination bar. The section lengths, 74-bar arrangement, tempo map, and unrelated event schedule match the authored diagnostic reference.',
      coproducerAssistantContent(compiled)
    ].join('\n\n');
    const saved = await saveCoproducerProposal({
      songId: expectedSongId,
      threadId: record.source.threadId,
      userMessageId: request.id,
      baseRevisionId: base.id,
      compiled,
      assistantContent,
      providerUsage: null,
      providerDeployment: null,
      recoveryContext
    });
    assert(!saved?.stale && !saved?.invalidRequest && saved?.proposal?.id, 'Repository save did not return a durable proposal.');
    savedProposal = saved.proposal;
  }
  if (savedProposal.status === 'proposed') {
    const applied = await applyCoproducerProposal({ proposalId: savedProposal.id, baseRevisionId: base.id, workingDraft: true });
    assert(applied?.proposal?.id?.toLowerCase() === savedProposal.id.toLowerCase(), 'Existing repository apply path did not save the working draft.');
    assert(applied.proposal.status === 'applied' && applied.proposal.saveDisposition === 'working_draft', 'Recovery result is not marked as an unaccepted working draft.');
    finalResult.proposalId = applied.proposal.id;
    finalResult.revisionId = applied.plan.currentRevision.id;
    finalResult.revisionNumber = applied.plan.currentRevision.revisionNumber;
    finalResult.status = 'working_draft_saved';
  } else {
    assert(savedProposal.status === 'applied', 'Recovery proposal exists in a non-actionable state; refusing another save.');
    finalResult.proposalId = savedProposal.id;
    finalResult.revisionId = savedProposal.appliedRevisionId;
    finalResult.revisionNumber = savedProposal.appliedRevisionNumber;
    finalResult.status = 'existing_working_draft_reused';
  }

  const [verifiedPlan, verifiedHistory] = await Promise.all([
    getSongPlan(expectedSongId),
    getCoproducerHistory(expectedSongId)
  ]);
  const verifiedProposal = verifiedHistory.proposals.find(proposal => proposal.id.toLowerCase() === finalResult.proposalId.toLowerCase());
  const proposalMessage = verifiedHistory.messages.find(message => message.kind === 'proposal'
    && message.proposalId?.toLowerCase() === finalResult.proposalId.toLowerCase());
  const draft = verifiedPlan.currentRevision.document.conversationDraft?.connectedSong;
  assert(verifiedPlan.currentRevision.id.toLowerCase() === finalResult.revisionId.toLowerCase(), 'Saved draft revision did not persist as the current revision.');
  assert(draft?.id === connectedSong.id && draft?.contentSha256 === connectedSong.contentSha256, 'Reloaded Plan does not contain the same recovered connected-song artifact.');
  assert(draft.reviewState === 'draft' && draft.userAccepted === false, 'Saved artifact is accepted or no longer in draft review state.');
  assert(verifiedProposal?.status === 'applied' && verifiedProposal.providerUsage === null && verifiedProposal.providerDeployment === null, 'Saved proposal provider metadata is not null or draft is not applied.');
  assert(proposalMessage?.context?.recoveryContext?.recoveryKey === requestRecoveryKey, 'Recovery provenance context did not persist with the proposal message.');
  assert(proposalMessage?.context?.recoveryContext?.originalFailure?.noticeId?.toLowerCase() === record.source.failureNoticeId.toLowerCase(), 'Original failure reference was not retained.');
  assert(verifiedHistory.messages.some(message => message.id.toLowerCase() === record.source.failureNoticeId.toLowerCase()), 'Original failure notice disappeared.');
  Object.assign(finalResult, {
    revisionId: verifiedPlan.currentRevision.id,
    revisionNumber: verifiedPlan.currentRevision.revisionNumber,
    recoveredArtifactId: draft.id,
    recoveredArtifactSha256: draft.contentSha256,
    providerUsage: verifiedProposal.providerUsage,
    providerDeployment: verifiedProposal.providerDeployment,
    recoveryContextPersisted: true,
    userAccepted: draft.userAccepted
  });
  fs.writeFileSync(path.join(evidenceDir, 'recovery-save-receipt.json'), JSON.stringify(finalResult, null, 2) + '\n', { mode: 0o600 });
  fs.chmodSync(path.join(evidenceDir, 'recovery-save-receipt.json'), 0o600);
}

console.log(JSON.stringify(finalResult, null, 2));
