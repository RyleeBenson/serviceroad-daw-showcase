import { sha256Hex, stableJson } from '../../src/domain.mjs';
import { rationalFixture } from './rational-commit-fixture.mjs';

const beat = n => ({ n, d: 1 });
export function nativeSongFixture() {
  const data = rationalFixture();
  data.planRevisionId = '295f266f-9921-4dd6-a294-9d5d49b65fd5';
  const plan = data.planDocument.musicalPlan;
  plan.durationSeconds = 65 / 3;
  plan.occurrences = [['verse-a', 'Verse', 0, 16], ['chorus', 'Chorus', 16, 16], ['verse-return', 'Verse', 32, 6]].map(([id, name, start, duration]) => ({
    id, name, startBeat: beat(start), durationBeats: beat(duration), requiredPartIds: ['guitar', 'drums'],
    harmonicIntent: 'A minor with independent accompaniment.', recurringIdeaIds: [], transitionIntent: ''
  }));
  plan.meterMap = [{ atBeat: beat(0), numerator: 4, denominator: 4 }, { atBeat: beat(32), numerator: 3, denominator: 4 }];
  plan.tempoMap = [{ atBeat: beat(0), bpm: 120 }, { atBeat: beat(16), bpm: 90 }, { atBeat: beat(32), bpm: 120 }];
  plan.motifs = [];
  plan.lyrics = [];
  plan.ending = { occurrenceId: 'verse-return', intent: 'Finish the last note, keep the final three beats silent, then stop.' };
  data.planSha256 = sha256Hex(stableJson(data.planDocument));
  data.units = plan.occurrences.map(occurrence => {
    const id = occurrence.id, duration = occurrence.durationBeats.n;
    const event = (part, suffix, start, length, kind, extra = {}) => ({ id: `${id}:${part}:${suffix}`, partId: part,
      voiceId: `${id}:voice:${part}`, startBeat: beat(start), durationBeats: beat(length), kind, ...extra });
    const ending = id === 'verse-return';
    const events = [
      event('guitar', 'note', 0, ending ? 3 : 5, 'note', { midi: 48, ...(ending ? {} : { tieGroupId: `${id}:guitar:tie` }) }),
      ...(!ending ? [event('guitar', 'continuation', 5, 1, 'note', { midi: 48, tieGroupId: `${id}:guitar:tie` })] : []),
      event('guitar', 'rest', ending ? 3 : 6, duration - (ending ? 3 : 6), 'rest'),
      event('vocal', 'note', 0, ending ? 3 : 1, 'note', { midi: 69 }),
      event('vocal', 'rest', ending ? 3 : 1, duration - (ending ? 3 : 1), 'rest'),
      event('drums', 'rest', 0, duration, 'rest')
    ];
    events[0].id = `${id}:entry`;
    return { schemaVersion: 1, runId: data.runId, planRevisionId: data.planRevisionId, planSha256: data.planSha256, occurrenceId: id,
      voices: plan.parts.map(part => ({ id: `${id}:voice:${part.id}`, partId: part.id, name: part.name, kind: part.kind })),
      events, harmony: [{ id: `${id}:harmony`, startBeat: beat(0), durationBeats: beat(duration), symbol: 'Am', role: 'tonic' }], motifs: [], grooveMap: [],
      ...(ending ? { ending: { intent: plan.ending.intent, eventIds: [`${id}:guitar:rest`, `${id}:vocal:rest`] } } : {}) };
  });
  return data;
}
