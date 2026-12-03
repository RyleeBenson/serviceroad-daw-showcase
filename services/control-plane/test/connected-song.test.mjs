import test from 'node:test';
import assert from 'node:assert/strict';
import { compileConnectedSong, expandConnectedSongScore, validateConnectedSong } from '../src/connected-song.mjs';
import { sha256Hex, stableJson } from '../src/domain.mjs';
import { connectedSongFixture } from './fixtures/connected-song-fixture.mjs';

function compileFixture(options = {}) {
  const fixture = connectedSongFixture(options);
  const artifact = compileConnectedSong(fixture.song, {
    draft: fixture.document.conversationDraft,
    idSeed: '8d334522-96e4-4d4a-9d88-0bd312af4801',
    availableIdeas: fixture.availableIdeas
  });
  return { ...fixture, artifact };
}

test('compiles a connected hook, picked link, drum-led fast movement, transitions, and tempo-aware jump tunes deterministically', () => {
  const first = compileFixture();
  const second = compileFixture();
  assert.deepEqual(first.artifact, second.artifact);
  const { artifact } = first;

  assert.equal(artifact.id, '017c9992-b897-5157-936b-08c31a2023f8');
  assert.equal(artifact.contentSha256, 'f0c8cfb19bceac0b94063aef05af552081e53ab18cd6d8ff7c7ae1382ace3432');
  assert.equal(artifact.score.events.length, 134);
  assert.equal(sha256Hex(stableJson(artifact.score.events)), '10f30e0bfc72b6b1db9d9228a9fa64a753382580cae886010658c729481ee671');
  assert.equal(artifact.reviewState, 'draft');
  assert.equal(artifact.userAccepted, false);
  assert.equal(artifact.barCount, 72);
  assert.equal(artifact.durationSeconds, 144);
  assert.equal(artifact.sections.length, 4);
  assert.deepEqual(artifact.sections.map(section => [section.firstBar, section.barCount, section.tempoBpm, section.status]), [
    [1, 8, 80, 'composed'], [9, 8, 80, 'composed'], [17, 48, 160, 'composed'], [65, 8, 80, 'composed']
  ]);
  assert.equal(artifact.transitions.length, 3);
  assert.ok(artifact.transitions.every(transition => transition.abc.text.includes('V:drums')));
  assert.match(artifact.sections[2].abc.text, /Q:1\/4=160/);
  assert.match(artifact.sections[3].abc.text, /Q:1\/4=80/);
  assert.match(artifact.abc.text, /\[Q:1\/4=160\]/);
  assert.match(artifact.abc.text, /\[Q:1\/4=80\]/);
  assert.match(artifact.abc.text, /\[V:drums\]\n%%MIDI channel 10\n/);

  const score = expandConnectedSongScore(first.song, {
    draft: first.document.conversationDraft,
    availableIdeas: first.availableIdeas
  });
  assert.deepEqual(score, artifact.score);
  assert.ok(score.events.some(event => event.kind === 'drum_hit' && event.bar === 17 && event.start16th === 0));
  assert.ok(score.events.some(event => event.sourcePhraseKey === 'hook' && event.bar === 1));
  assert.ok(score.events.some(event => event.sourcePhraseKey === 'hook' && event.bar === 65));
  assert.deepEqual(validateConnectedSong(artifact, { draft: first.document.conversationDraft }), artifact);
});

test('transition relation may omit an optional phrase link without changing the legacy score schedule', () => {
  const legacy = compileFixture();
  assert.equal(legacy.artifact.source.phrases.find(phrase => phrase.key === 'handoff').relatedPhraseKey, 'hook');

  const unlinkedFixture = connectedSongFixture();
  unlinkedFixture.song.phrases.find(phrase => phrase.key === 'handoff').relatedPhraseKey = null;
  const unlinkedArtifact = compileConnectedSong(unlinkedFixture.song, {
    draft: unlinkedFixture.document.conversationDraft,
    availableIdeas: unlinkedFixture.availableIdeas
  });

  assert.equal(unlinkedArtifact.source.phrases.find(phrase => phrase.key === 'handoff').relatedPhraseKey, null);
  assert.deepEqual(unlinkedArtifact.score.events, legacy.artifact.score.events);
  assert.equal(sha256Hex(stableJson(unlinkedArtifact.score.events)), '10f30e0bfc72b6b1db9d9228a9fa64a753382580cae886010658c729481ee671');
});

test('phrase relations retain required links and reject dangling references', () => {
  const noneWithLink = connectedSongFixture();
  noneWithLink.song.phrases.find(phrase => phrase.key === 'hook').relatedPhraseKey = 'picked_link';
  assert.throws(() => compileConnectedSong(noneWithLink.song, {
    draft: noneWithLink.document.conversationDraft,
    availableIdeas: noneWithLink.availableIdeas
  }), /must be null when relation is none/);

  for (const phraseKey of ['picked_link', 'fast_guitar_1']) {
    const missingLink = connectedSongFixture();
    const phrase = missingLink.song.phrases.find(item => item.key === phraseKey);
    if (phraseKey === 'fast_guitar_1') phrase.relation = 'development';
    phrase.relatedPhraseKey = null;
    assert.throws(() => compileConnectedSong(missingLink.song, {
      draft: missingLink.document.conversationDraft,
      availableIdeas: missingLink.availableIdeas
    }), /must identify a phrase for picked_connection and development relations/);
  }

  const linkedDevelopment = connectedSongFixture();
  const developedPhrase = linkedDevelopment.song.phrases.find(phrase => phrase.key === 'fast_guitar_1');
  developedPhrase.relation = 'development';
  developedPhrase.relatedPhraseKey = 'hook';
  const linkedArtifact = compileConnectedSong(linkedDevelopment.song, {
    draft: linkedDevelopment.document.conversationDraft,
    availableIdeas: linkedDevelopment.availableIdeas
  });
  assert.equal(linkedArtifact.source.phrases.find(phrase => phrase.key === 'fast_guitar_1').relatedPhraseKey, 'hook');

  const danglingTransition = connectedSongFixture();
  danglingTransition.song.phrases.find(phrase => phrase.key === 'handoff').relatedPhraseKey = 'missing_phrase';
  assert.throws(() => compileConnectedSong(danglingTransition.song, {
    draft: danglingTransition.document.conversationDraft,
    availableIdeas: danglingTransition.availableIdeas
  }), /must identify a compact phrase/);
});

test('pending actual picked music is only an optional direction reference and is never kept by compilation', () => {
  const { artifact, availableIdeas, document } = compileFixture();
  assert.deepEqual(artifact.source.ideaUses.map(item => item.use), ['optional_direction']);
  assert.equal(artifact.source.ideaUses[0].proposalId, availableIdeas[0].proposalId);
  assert.equal(artifact.source.ideaUses[0].contentSha256, availableIdeas[0].passage.contentSha256);
  assert.equal(availableIdeas[0].status, 'proposed');
  assert.equal(availableIdeas[0].userAccepted, false);
  assert.equal(Object.hasOwn(document.conversationDraft, 'connectedSong'), false);
  assert.deepEqual(document.conversationDraft.passages, []);

  const wrongHash = structuredClone(connectedSongFixture());
  wrongHash.song.ideaUses[0].contentSha256 = 'b'.repeat(64);
  assert.throws(() => compileConnectedSong(wrongHash.song, {
    draft: wrongHash.document.conversationDraft, availableIdeas: wrongHash.availableIdeas
  }), /exact proposal ID and content hash/);
});

test('preserved kept passage notes, event IDs, and chord voicing are included literally without mutating the source draft', () => {
  const fixture = connectedSongFixture({ includeKeptPassage: true });
  const before = stableJson(fixture.document.conversationDraft.passages);
  const passage = fixture.document.conversationDraft.passages[0];
  const artifact = compileConnectedSong(fixture.song, {
    draft: fixture.document.conversationDraft,
    availableIdeas: fixture.availableIdeas
  });

  assert.equal(stableJson(fixture.document.conversationDraft.passages), before);
  assert.deepEqual(artifact.source.preservedPassages, [{
    sequenceId: passage.sequenceId, firstBarOffset: 3, contentSha256: passage.contentSha256
  }]);
  const keptEvents = artifact.score.events.filter(event => event.sourceKind === 'kept_passage');
  assert.deepEqual(keptEvents.map(event => event.eventId).sort(), [
    ...passage.tracks.flatMap(track => track.events.map(event => event.eventId)),
    ...passage.harmony.map(event => event.eventId)
  ].sort());
  const keptNote = keptEvents.find(event => event.kind === 'note');
  assert.equal(keptNote.midi, passage.tracks[0].events.find(event => event.kind === 'note').midi);
  const keptChord = keptEvents.find(event => event.kind === 'chord');
  assert.equal(keptChord.symbol, passage.harmony[0].symbol);
  assert.deepEqual(keptChord.voicingMidi, passage.harmony[0].voicingMidi);
  assert.equal(validateConnectedSong(artifact, { draft: fixture.document.conversationDraft }).contentSha256, artifact.contentSha256);
});

test('rejects four-bar-loop padding, a guitar-first fast entrance, and a transition without an actual cross-boundary phrase', () => {
  const loop = connectedSongFixture();
  loop.song.placements = loop.song.placements.map(placement => {
    if (placement.sequenceId !== loop.song.sharedBrief.fastSequenceId) return placement;
    return { ...placement, phraseKey: placement.phraseKey.startsWith('fast_drums_') ? 'fast_drums_1' : 'fast_guitar_1' };
  });
  assert.throws(() => compileConnectedSong(loop.song, { draft: loop.document.conversationDraft, availableIdeas: loop.availableIdeas }), /distinct four-bar musical cells|distinct phrase material/);

  const guitarFirst = connectedSongFixture();
  const firstFastGuitar = guitarFirst.song.placements.find(item => item.sequenceId === guitarFirst.song.sharedBrief.fastSequenceId && item.phraseKey === 'fast_guitar_1');
  firstFastGuitar.firstBarOffset = 0;
  assert.throws(() => compileConnectedSong(guitarFirst.song, { draft: guitarFirst.document.conversationDraft, availableIdeas: guitarFirst.availableIdeas }), /guitar must enter after the drums/);

  const noHandoff = connectedSongFixture();
  noHandoff.song.phraseEvents = noHandoff.song.phraseEvents.filter(event => !(event.phraseKey === 'handoff' && event.barOffset === 1));
  assert.throws(() => compileConnectedSong(noHandoff.song, { draft: noHandoff.document.conversationDraft, availableIdeas: noHandoff.availableIdeas }), /actual events on both sides/);
});

test('rejects an unchanged 24-bar fast-movement half and same-voice transition collisions', () => {
  const repeatedHalf = connectedSongFixture();
  repeatedHalf.song.placements = repeatedHalf.song.placements.map(placement => placement.sequenceId === repeatedHalf.song.sharedBrief.fastSequenceId
    && placement.phraseKey.startsWith('fast_guitar_')
    ? { ...placement, transposeSemitones: 0 }
    : placement);
  assert.throws(() => compileConnectedSong(repeatedHalf.song, {
    draft: repeatedHalf.document.conversationDraft, availableIdeas: repeatedHalf.availableIdeas
  }), /unchanged full-length half/);

  const collision = connectedSongFixture();
  collision.song.phraseEvents = collision.song.phraseEvents.map(event => event.phraseKey === 'handoff' && event.barOffset === 1
    ? { ...event, start16th: 0 }
    : event);
  assert.throws(() => compileConnectedSong(collision.song, {
    draft: collision.document.conversationDraft, availableIdeas: collision.availableIdeas
  }), /overlaps same-voice authored material/);
});

test('validates all stored score events and both full and section ABC against the compact source', () => {
  const { artifact, document } = compileFixture();
  const changedScore = structuredClone(artifact);
  changedScore.score.events[0].midi += 1;
  assert.throws(() => validateConnectedSong(changedScore, { draft: document.conversationDraft }), /canonical phrase placements/);

  const changedSection = structuredClone(artifact);
  changedSection.sections[2].abc.text += '% altered\n';
  assert.throws(() => validateConnectedSong(changedSection, { draft: document.conversationDraft }), /canonical phrase placements/);
});

test('renders role-specific synthesis programs and ties nonstandard note, chord, and rest lengths without changing the score', () => {
  const fixture = connectedSongFixture();
  fixture.song.phraseEvents = fixture.song.phraseEvents.map(event => {
    if (event.phraseKey === 'hook' && event.barOffset === 1) return { ...event, duration16ths: 5 };
    if (event.phraseKey === 'fast_guitar_1' && event.barOffset === 0) return { ...event, duration16ths: 10 };
    if (event.phraseKey === 'fast_guitar_2' && event.barOffset === 0) return { ...event, duration16ths: 11 };
    return event;
  });
  fixture.song.harmony[0].duration16ths = 5;
  const artifact = compileConnectedSong(fixture.song, {
    draft: fixture.document.conversationDraft,
    availableIdeas: fixture.availableIdeas
  });
  const voiceBlock = voiceId => {
    const lines = artifact.abc.text.split('\n');
    const start = lines.indexOf(`[V:${voiceId}]`);
    return lines.slice(start, start + 3).join('\n');
  };

  assert.match(voiceBlock('guitar'), /\[V:guitar\]\n%%MIDI channel 2\n%%MIDI program 30/);
  assert.match(voiceBlock('picked_guitar'), /\[V:picked_guitar\]\n%%MIDI channel 3\n%%MIDI program 24/);
  assert.match(voiceBlock('harmony'), /\[V:harmony\]\n%%MIDI channel 4\n%%MIDI program 0/);
  assert.ok(artifact.abc.text.includes('=F4- =F'));
  assert.ok(artifact.abc.text.includes('=E,8- =E,2'));
  assert.ok(artifact.abc.text.includes('=F,8- =F,3'));
  assert.ok(artifact.abc.text.includes('"Em(add9)"[=E,=G,=B,=D]4- [=E,=G,=B,=D]'));
  assert.doesNotMatch(artifact.abc.text, /\bz(?:10|11)\b/);
});
