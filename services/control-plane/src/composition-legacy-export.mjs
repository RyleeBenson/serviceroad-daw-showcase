import { createScoreRealizationSnapshot } from './score-realization-snapshot.mjs';

/** A validated, read-only export view of the saved v1 score. This does not
 * migrate the Song, claim a v3 document, or use the partial native projection. */
export function legacyScoreExportSnapshot(composition, document = null) {
  if (composition?.schemaVersion !== 1 || !composition.score) {
    throw new TypeError('Legacy export requires the saved editable voice/bar score; no notes were inferred from prose or motifs.');
  }
  const snapshot = createScoreRealizationSnapshot(document
    ? { ...document, composition }
    : { composition, sectionInstances: (composition.sections ?? []).map(section => ({ id: section.sectionInstanceId })) });
  const headers = composition.score.headerLines;
  if (headers.find(line => line.startsWith('M:')) !== `M:${composition.meter.numerator}/${composition.meter.denominator}`
      || headers.find(line => line.startsWith('L:')) !== 'L:1/16'
      || headers.find(line => line.startsWith('K:')) !== `K:${composition.key}`) {
    throw new TypeError('Legacy score meter, sixteenth-note grid or key headers disagree with the saved composition; export cannot choose between them.');
  }
  // The shared parser checks pitches, ties, full bars and rehearsal equality.
  // Check embedded tempo controls too: MIDI and ABC must use the same map.
  for (const track of composition.score.tracks) {
    for (const [index, bar] of track.bars.entries()) {
      const controls = [...bar.matchAll(/\[Q:(\d+)\/(\d+)=(\d+)\]/g)];
      const change = composition.tempoMap.find(item => item.bar === index + 1);
      if (controls.length > 1 || (change && index > 0 && controls.length !== 1)
          || controls.some(control => !bar.startsWith(control[0]) || control[1] !== '1' || control[2] !== '4'
            || !change || Number(control[3]) !== change.bpm)) {
        throw new TypeError(`Legacy voice ${track.id} bar ${index + 1} has tempo notation that disagrees with the saved tempo map.`);
      }
    }
  }
  return snapshot;
}

// A role label does not supply a General MIDI kit map. Also catch clear
// percussion declarations that use a broad role such as "rhythm". Keep the
// hash-bound snapshot untouched; this is an export eligibility check only.
export function legacyUnmappedPercussion(composition, timeline) {
  const percussionLabel = /\b(drum|drums|percussion|kit|kick|snare|hi ?hat|cymbals?|shaker|tambourine|congas?|bongos?|djembe|beatbox)\b/i;
  return timeline.parts.filter(part => {
    const declaration = composition.score.tracks.find(track => track.id === part.id)?.declaration ?? '';
    return part.kind === 'legacy_untyped_percussion'
      || percussionLabel.test(`${part.id} ${part.name} ${part.role}`.replace(/[_-]/g, ' ')) || /\bclef=(?:perc|percussion)\b/i.test(declaration);
  });
}

export function exportLegacyScoreAbc(composition, document = null) {
  const snapshot = legacyScoreExportSnapshot(composition, document);
  return {
    text: composition.rehearsal.abc,
    lineage: snapshot.timeline.lineage,
    tracks: snapshot.timeline.parts.map(part => ({ id: part.id, name: part.name, role: part.role, kind: part.kind })),
    percussionMappings: [],
    interpretationWarnings: [...snapshot.timeline.interpretationWarnings,
      ...legacyUnmappedPercussion(composition, snapshot.timeline).filter(part => part.kind !== 'legacy_untyped_percussion')
        .map(part => `${part.name}: legacy percussion has no explicit drum-hit mapping. Written pitches are retained without claiming kit sounds.`)],
    representation: 'saved-legacy-complete-rehearsal-abc',
    sourceSchemaVersion: 1,
    barCount: composition.barCount
  };
}
