import { compileConversationPassage } from '../../src/conversation-passage.mjs';

const sequenceIds = [
  '7f82aa8e-903b-4b7c-81a2-faa2af2fa001',
  '7f82aa8e-903b-4b7c-81a2-faa2af2fa002',
  '7f82aa8e-903b-4b7c-81a2-faa2af2fa003',
  '7f82aa8e-903b-4b7c-81a2-faa2af2fa004'
];
const definitionIds = [
  'e3b91a2f-706a-4a5c-9c11-763eb9170001',
  'e3b91a2f-706a-4a5c-9c11-763eb9170002',
  'e3b91a2f-706a-4a5c-9c11-763eb9170003',
  'e3b91a2f-706a-4a5c-9c11-763eb9170004'
];
const proposalId = 'a1f5ab16-4fcb-4c40-b251-365c751d0021';
const passageHash = 'a'.repeat(64);

function drumName(midi) {
  return ({ 36: 'kick', 38: 'snare', 42: 'closed_hat', 46: 'open_hat', 47: 'tom', 49: 'crash', 51: 'ride' })[midi] || 'other';
}

function drumEvents(phraseKey, midiPattern) {
  return midiPattern.map((midi, barOffset) => ({
    phraseKey, barOffset, start16th: 0, duration16ths: 1, kind: 'drum_hit', midi, drumName: drumName(midi)
  }));
}

function guitarEvents(phraseKey, pitches) {
  return pitches.map((midi, barOffset) => ({
    phraseKey, barOffset, start16th: 0, duration16ths: 4, kind: 'note', midi, drumName: null
  }));
}

export function connectedSongFixture({ includeKeptPassage = false } = {}) {
  const names = ['Opening Hook', 'Picked Contrast', 'Fast Movement', 'Hook Return'];
  const bars = [8, 8, 48, 8];
  const document = {
    schemaVersion: 1,
    sectionDefinitions: [],
    sectionInstances: [],
    notes: '',
    conversationDraft: {
      schemaVersion: 1,
      style: 'Slow, grounded groove into a long rising fast movement.',
      tempoBpm: 80,
      feltPulse: 'Half-time weight; drums introduce the quicker motion.',
      materials: { lyrics: '', referenceNotes: '' },
      pinnedRequirements: ['Make the hook return recognizable.'],
      unresolvedChoices: [],
      sectionIdentities: names.map((name, index) => ({
        id: definitionIds[index], name,
        role: ['opening hook', 'picked contrast', 'fast movement', 'hook return'][index],
        lyricsState: 'intentionally_instrumental', recurringIdeas: []
      })),
      sequence: sequenceIds.map((id, index) => ({
        id, sectionId: definitionIds[index], order: index + 1,
        approximateBars: { min: bars[index], max: index === 2 ? 64 : bars[index] },
        treatment: names[index]
      })),
      passages: []
    }
  };
  if (includeKeptPassage) {
    document.conversationDraft.passages.push(compileConversationPassage({
      type: 'create_passage',
      sequenceId: sequenceIds[1],
      passage: {
        title: 'Kept picked chord', key: 'Em', tempoBpm: 80,
        meter: { numerator: 4, denominator: 4 }, barCount: 1,
        tracks: [{
          id: 'picked_exact', name: 'Picked exact', role: 'kept picked note',
          events: [
            { barOffset: 0, start16th: 0, duration16ths: 4, kind: 'note', midi: 52 },
            { barOffset: 0, start16th: 4, duration16ths: 12, kind: 'rest', midi: null }
          ]
        }],
        harmony: [{ barOffset: 0, start16th: 0, duration16ths: 16, symbol: 'Em(add9)', voicingMidi: [52, 55, 59, 62] }]
      }
    }));
  }

  const phrases = [
    { key: 'hook', name: 'Rising hook', trackKey: 'picked_guitar', role: 'shared hook', lengthBars: 4, relatedPhraseKey: null, relation: 'none' },
    { key: 'picked_link', name: 'Picked hook answer', trackKey: 'picked_guitar', role: 'picked connection', lengthBars: 4, relatedPhraseKey: 'hook', relation: 'picked_connection' },
    { key: 'handoff', name: 'Drum handoff', trackKey: 'drums', role: 'transition fill', lengthBars: 2, relatedPhraseKey: 'hook', relation: 'transition' }
  ];
  const phraseEvents = [
    ...[
      [0, 0, 1, 60], [0, 2, 1, 64], [0, 4, 2, 67],
      [1, 0, 4, 65], [2, 0, 4, 64], [3, 0, 4, 60]
    ].map(([barOffset, start16th, duration16ths, midi]) => ({ phraseKey: 'hook', barOffset, start16th, duration16ths, kind: 'note', midi, drumName: null })),
    ...[
      [0, 0, 1, 65], [0, 2, 1, 69], [0, 4, 2, 72],
      [1, 0, 4, 70], [2, 0, 4, 69], [3, 0, 4, 65]
    ].map(([barOffset, start16th, duration16ths, midi]) => ({ phraseKey: 'picked_link', barOffset, start16th, duration16ths, kind: 'note', midi, drumName: null })),
    { phraseKey: 'handoff', barOffset: 0, start16th: 12, duration16ths: 1, kind: 'drum_hit', midi: 38, drumName: 'snare' },
    { phraseKey: 'handoff', barOffset: 1, start16th: 8, duration16ths: 1, kind: 'drum_hit', midi: 42, drumName: 'closed_hat' }
  ];
  const placements = [
    { phraseKey: 'hook', sequenceId: sequenceIds[0], firstBarOffset: 0, repetitions: 2, transposeSemitones: 0 },
    { phraseKey: 'picked_link', sequenceId: sequenceIds[1], firstBarOffset: 0, repetitions: 2, transposeSemitones: 0 },
    { phraseKey: 'hook', sequenceId: sequenceIds[3], firstBarOffset: 0, repetitions: 2, transposeSemitones: 0 }
  ];
  const drumPatterns = [
    [36, 42, 38, 42], [36, 46, 38, 42], [36, 42, 47, 42],
    [36, 42, 38, 46], [36, 42, 49, 42], [36, 42, 38, 51]
  ];
  const guitarPatterns = [
    [52, 55, 59], [53, 57, 60], [55, 59, 62],
    [57, 60, 64], [59, 62, 65], [60, 64, 67]
  ];
  for (let index = 0; index < 6; index += 1) {
    const drumKey = `fast_drums_${index + 1}`;
    const guitarKey = `fast_guitar_${index + 1}`;
    phrases.push(
      { key: drumKey, name: `Fast drum cell ${index + 1}`, trackKey: 'drums', role: 'fast percussion development', lengthBars: 4, relatedPhraseKey: null, relation: 'none' },
      { key: guitarKey, name: `Fast guitar cell ${index + 1}`, trackKey: 'guitar', role: 'fast riff development', lengthBars: 3, relatedPhraseKey: null, relation: 'none' }
    );
    phraseEvents.push(...drumEvents(drumKey, drumPatterns[index]), ...guitarEvents(guitarKey, guitarPatterns[index]));
    for (const half of [0, 24]) {
      const offset = half + index * 4;
      placements.push({ phraseKey: drumKey, sequenceId: sequenceIds[2], firstBarOffset: offset, repetitions: 1, transposeSemitones: 0 });
      placements.push({ phraseKey: guitarKey, sequenceId: sequenceIds[2], firstBarOffset: offset + 1, repetitions: 1, transposeSemitones: half === 0 ? 0 : 2 });
    }
  }
  const harmonySymbols = ['Em(add9)', 'Cmaj7', 'G', 'Dsus2'];
  const harmonyVoicings = [[52, 55, 59, 62], [48, 55, 59, 60], [43, 50, 55], [50, 57, 62]];
  const harmony = Array.from({ length: 8 }, (_, barOffset) => ({
    sequenceId: sequenceIds[1], barOffset, start16th: 0, duration16ths: 16,
    symbol: harmonySymbols[barOffset % 4], voicingMidi: harmonyVoicings[barOffset % 4]
  }));
  const availableIdeas = [{
    proposalId,
    baseRevisionId: '303d20a4-8a4b-4f4d-8e22-8e8053100001',
    status: 'proposed', userAccepted: false,
    passage: { sequenceId: sequenceIds[1], contentSha256: passageHash }
  }];
  const song = {
    title: 'Heavy Hook — connected draft',
    sharedBrief: {
      key: 'Em', meter: { numerator: 4, denominator: 4 }, baseTempoBpm: 80,
      arc: 'Quiet opening hook, picked answer, drums lead the faster movement, then the hook returns.',
      feltPulse: 'Half-time weight before the quicker section.',
      hookPhraseKey: 'hook', openingSequenceId: sequenceIds[0], pickedSequenceId: sequenceIds[1],
      fastSequenceId: sequenceIds[2], returnSequenceId: sequenceIds[3]
    },
    tempoMap: [{ bar: 1, bpm: 80 }, { bar: 17, bpm: 160 }, { bar: 65, bpm: 80 }],
    sections: sequenceIds.map((sequenceId, index) => ({ sequenceId, barCount: bars[index], purpose: names[index] })),
    tracks: [
      { key: 'drums', name: 'Drums', role: 'drums' },
      { key: 'guitar', name: 'Fast guitar', role: 'guitar' },
      { key: 'picked_guitar', name: 'Picked guitar', role: 'picked_guitar' }
    ],
    phrases,
    phraseEvents,
    placements,
    harmony,
    transitions: [
      { fromSequenceId: sequenceIds[0], toSequenceId: sequenceIds[1], phraseKey: 'handoff', fromBars: 1, toBars: 1 },
      { fromSequenceId: sequenceIds[1], toSequenceId: sequenceIds[2], phraseKey: 'handoff', fromBars: 1, toBars: 1 },
      { fromSequenceId: sequenceIds[2], toSequenceId: sequenceIds[3], phraseKey: 'handoff', fromBars: 1, toBars: 1 }
    ],
    ideaUses: [{ proposalId, contentSha256: passageHash, sequenceId: sequenceIds[1], use: 'optional_direction' }],
    preservedPassages: includeKeptPassage ? [{ sequenceId: sequenceIds[1], firstBarOffset: 3, contentSha256: document.conversationDraft.passages[0].contentSha256 }] : []
  };
  return { document, song, availableIdeas };
}
