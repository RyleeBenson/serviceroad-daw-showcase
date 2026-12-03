import { rationalFixture } from './rational-commit-fixture.mjs';
import { assembleCompositionV3 } from '../../src/composition-v3.mjs';
import { sha256Hex, stableJson } from '../../src/domain.mjs';

export const realizationSongId = '81111111-1111-4111-8111-111111111111';
export const realizationRevisionId = '82222222-2222-4222-8222-222222222222';
const beat = (n, d = 1) => ({ n, d });

/** Disposable source-free score pair. No profile or audio is qualified by this fixture.
 * The sampled branch combines triplets, swing, overlap, ties and a meter/tempo change.
 * The native branch is a straight, dyadic monophonic instrumental phrase.
 * B changes exactly one authored pitch. All expected times live in the test, not here.
 */
export function realizationFixture({ native = false, paired = false, sampleRateHz = 48000 } = {}) {
  const data = rationalFixture(), plan = data.planDocument.musicalPlan;
  data.planRevisionId = realizationRevisionId;
  data.planDocument.title = 'Disposable realization conformance pair';
  plan.style = 'Clear instrumental phrase; no vocals';
  plan.brief = 'Two contrasting bars, a deliberate changed note in B, and an explicit final rest.';
  plan.parts = [
    { id: 'guitar', name: 'Guitar', role: 'lead phrase', kind: 'pitched', required: true },
    { id: 'bass', name: 'Bass', role: 'independent offbeat counterline', kind: 'pitched', required: true },
    { id: 'drums', name: 'Drums', role: 'pulse', kind: 'percussion', required: true }
  ];
  plan.durationSeconds = native ? 3.5 : 4;
  plan.lyrics = []; plan.motifs = [];
  if (native) plan.tempoMap = [{ atBeat: beat(0), bpm: 120 }];
  for (const occurrence of plan.occurrences) {
    occurrence.requiredPartIds = plan.parts.map(part => part.id);
    occurrence.recurringIdeaIds = [];
    occurrence.transitionIntent = '';
  }
  plan.ending.intent = 'Release the final note and leave the last beat silent; acoustic release remains to be measured.';
  data.planSha256 = sha256Hex(stableJson(data.planDocument));
  data.units = plan.occurrences.map((occurrence, index) => {
    const id = occurrence.id, length = occurrence.durationBeats.n;
    const event = (part, suffix, start, duration, kind, extra = {}, voice = part) => ({
      id: `${id}:${suffix}`, partId: part, voiceId: `${id}:voice:${voice}`,
      startBeat: typeof start === 'number' ? beat(start) : start,
      durationBeats: typeof duration === 'number' ? beat(duration) : duration, kind, ...extra
    });
    const note = (suffix, start, duration, midi, extra = {}) => event('guitar', suffix, start, duration, 'note', { midi, ...extra });
    const voices = plan.parts.map(part => ({ id: `${id}:voice:${part.id}`, partId: part.id, name: part.name, kind: part.kind }));
    let guitar;
    if (!index && native) guitar = [
      note('entry', 0, beat(1, 2), 60), note('second', beat(1, 2), beat(1, 2), 62),
      note('changed', 1, 1, paired ? 67 : 64), note('fourth', 2, 1, 65), event('guitar', 'rest', 3, 1, 'rest')
    ];
    else if (!index) {
      guitar = [0, 1, 2].map(i => note(i ? `triplet-${i + 1}` : 'entry', i ? beat(i, 3) : beat(0), beat(1, 3), i === 2 && paired ? 53 : [48, 50, 52][i],
        { tuplet: { groupId: `${id}:triplet`, actual: 3, normal: 2, index: i, unitBeats: beat(1, 2) } }));
      guitar.push(event('guitar', 'rest', 1, 3, 'rest'));
      voices.push({ id: `${id}:voice:chords`, partId: 'guitar', name: 'Overlapping picked harmony', kind: 'pitched' });
      guitar.push(event('guitar', 'overlap', beat(1, 2), 1, 'chord', { pitchesMidi: [50, 55, 60], velocity: 82 }, 'chords'));
    } else {
      guitar = [note('entry', 0, 1, native ? 60 : 48, { tieGroupId: `${id}:tie` }),
        note('continuation', 1, 1, native ? 60 : 48, { tieGroupId: `${id}:tie` }), event('guitar', 'rest', 2, 1, 'rest')];
    }
    const events = [...guitar,
      event('bass', 'bass-initial-rest', 0, beat(1, 2), 'rest'),
      event('bass', 'bass-note', beat(1, 2), beat(1, 2), 'note', { midi: index ? 43 : 40, velocity: 80 }),
      event('bass', 'bass-final-rest', 1, length - 1, 'rest'),
      event('drums', 'kick', 0, beat(1, 2), 'percussion', { hitName: 'kick', velocity: 100 }),
      event('drums', 'drum-rest', beat(1, 2), beat(length * 2 - 1, 2), 'rest')];
    return { schemaVersion: 1, runId: data.runId, planRevisionId: data.planRevisionId, planSha256: data.planSha256,
      occurrenceId: id, voices, events,
      harmony: [{ id: `${id}:harmony`, startBeat: beat(0), durationBeats: beat(length), symbol: 'Am', role: 'tonic' }], motifs: [],
      grooveMap: !native && !index ? [{ startBeat: beat(0), subdivisionBeats: beat(1, 2), longShortRatio: beat(2) }] : [],
      ...(index ? { ending: { intent: plan.ending.intent, eventIds: [`${id}:rest`] } } : {}) };
  });
  const composition = assembleCompositionV3(data);
  return { ...data, composition, document: { ...data.planDocument, composition,
    performance: { schemaVersion: 1, sampleRateHz, partBindings: [] } } };
}
