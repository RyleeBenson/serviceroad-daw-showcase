import { sha256Hex, stableJson } from '../../src/domain.mjs';
const beat = (n, d = 1) => ({ n, d });

export function rationalFixture() {
  const lyricText = 'Hold the light';
  const planDocument = {
    title: 'Rational fixture',
    schemaVersion: 2,
    musicalPlan: {
      style: 'free-text doom-folk with a clipped double-time lift',
      brief: 'A two-part arrangement with a returning low motif.',
      durationSeconds: 4,
      parts: [
        { id: 'guitar', name: 'Guitar', role: 'low motif', kind: 'pitched', required: true },
        { id: 'drums', name: 'Drums', role: 'percussion', kind: 'percussion', required: true },
        { id: 'vocal', name: 'Vocal', role: 'lead vocal', kind: 'vocal', required: false }
      ],
      occurrences: [
        { id: 'verse-a', name: 'Verse', startBeat: beat(0), durationBeats: beat(4), requiredPartIds: ['guitar', 'drums'], harmonicIntent: 'Open, unresolved fifths.', recurringIdeaIds: ['low-cell'], transitionIntent: 'Leave a two-part pickup into the refrain.' },
        { id: 'refrain-b', name: 'Refrain', startBeat: beat(4), durationBeats: beat(3), requiredPartIds: ['guitar', 'drums'], harmonicIntent: 'Resolve with a held minor chord.', recurringIdeaIds: ['low-cell'], transitionIntent: '' }
      ],
      tempoMap: [{ atBeat: beat(0), bpm: 120 }, { atBeat: beat(4), bpm: 90 }],
      meterMap: [{ atBeat: beat(0), numerator: 4, denominator: 4 }, { atBeat: beat(4), numerator: 3, denominator: 4 }],
      motifs: [{ id: 'low-cell', description: 'A two-note low-register fall.' }],
      lyrics: [{
        referenceId: 'lyrics-main', sha256: sha256Hex(lyricText), text: lyricText, origin: 'supplied',
        placements: [{ occurrenceId: 'verse-a', partId: 'vocal', startBeat: beat(0), endBeat: beat(1), textStart: 0, textEnd: lyricText.length }]
      }],
      ending: { occurrenceId: 'refrain-b', intent: 'Land on the held final chord, then stop.' },
      openChoices: []
    }
  };
  const planSha256 = sha256Hex(stableJson(planDocument));
  const runId = 'run-001';
  const planRevisionId = 'revision-001';
  const voice = (occurrenceId, suffix, partId, name, kind) => ({ id: `${occurrenceId}:${suffix}`, partId, name, kind });
  const event = (occurrenceId, id, partId, voiceId, startBeat, durationBeats, kind, extra = {}) => ({
    id: `${occurrenceId}:${id}`, partId, voiceId, startBeat, durationBeats, kind, ...extra
  });
  const unitA = {
    schemaVersion: 1, runId, planRevisionId, planSha256, occurrenceId: 'verse-a',
    voices: [voice('verse-a', 'voice:guitar', 'guitar', 'Low guitar', 'pitched'), voice('verse-a', 'voice:drums', 'drums', 'Kit', 'percussion'), voice('verse-a', 'voice:vocal', 'vocal', 'Lead voice', 'vocal')],
    events: [
      event('verse-a', 'entry', 'guitar', 'verse-a:voice:guitar', beat(0), beat(1, 3), 'note', { midi: 48, motifId: 'low-cell', tuplet: { groupId: 'verse-a:triplet-1', actual: 3, normal: 2, index: 0, unitBeats: beat(1, 2) } }),
      event('verse-a', 'triplet-2', 'guitar', 'verse-a:voice:guitar', beat(1, 3), beat(1, 3), 'note', { midi: 50, motifId: 'low-cell', tuplet: { groupId: 'verse-a:triplet-1', actual: 3, normal: 2, index: 1, unitBeats: beat(1, 2) } }),
      event('verse-a', 'triplet-3', 'guitar', 'verse-a:voice:guitar', beat(2, 3), beat(1, 3), 'note', { midi: 52, motifId: 'low-cell', tuplet: { groupId: 'verse-a:triplet-1', actual: 3, normal: 2, index: 2, unitBeats: beat(1, 2) } }),
      event('verse-a', 'last', 'guitar', 'verse-a:voice:guitar', beat(1), beat(3), 'rest'),
      event('verse-a', 'drum-rest', 'drums', 'verse-a:voice:drums', beat(0), beat(4), 'rest'),
      event('verse-a', 'vocal-note', 'vocal', 'verse-a:voice:vocal', beat(0), beat(1), 'note', { midi: 69 }),
      event('verse-a', 'vocal-rest', 'vocal', 'verse-a:voice:vocal', beat(1), beat(3), 'rest')
    ],
    harmony: [{ id: 'verse-a:chord-1', startBeat: beat(0), durationBeats: beat(4), symbol: 'A5', role: 'open fifth' }],
    motifs: [{ motifId: 'low-cell', startBeat: beat(0), durationBeats: beat(1), relation: 'introduce', eventIds: ['verse-a:entry', 'verse-a:triplet-2', 'verse-a:triplet-3'] }],
    grooveMap: [{ startBeat: beat(0), subdivisionBeats: beat(1, 2), longShortRatio: beat(2) }],
    transition: { toOccurrenceId: 'refrain-b', eventIds: ['verse-a:last', 'refrain-b:entry'] }
  };
  const unitB = {
    schemaVersion: 1, runId, planRevisionId, planSha256, occurrenceId: 'refrain-b',
    voices: [voice('refrain-b', 'voice:guitar', 'guitar', 'Low guitar', 'pitched'), voice('refrain-b', 'voice:drums', 'drums', 'Kit', 'percussion')],
    events: [
      event('refrain-b', 'entry', 'guitar', 'refrain-b:voice:guitar', beat(0), beat(1), 'chord', { pitchesMidi: [48, 55], motifId: 'low-cell' }),
      event('refrain-b', 'last', 'guitar', 'refrain-b:voice:guitar', beat(1), beat(2), 'rest'),
      event('refrain-b', 'drum-rest', 'drums', 'refrain-b:voice:drums', beat(0), beat(3), 'rest')
    ],
    harmony: [{ id: 'refrain-b:chord-1', startBeat: beat(0), durationBeats: beat(3), symbol: 'Am', role: 'held resolution', bassMidi: 45, voicingMidi: [45, 52, 57] }],
    motifs: [{ motifId: 'low-cell', startBeat: beat(0), durationBeats: beat(1), relation: 'return', eventIds: ['refrain-b:entry'] }],
    grooveMap: [],
    ending: { intent: 'Land on the held final chord, then stop.', eventIds: ['refrain-b:last'] }
  };
  return { planDocument, planSha256, runId, planRevisionId, units: [unitA, unitB] };
}

