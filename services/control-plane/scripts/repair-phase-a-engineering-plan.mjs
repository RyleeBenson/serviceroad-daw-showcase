import { readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { appendSongPlanRevision, getSongPlan } from '../src/song-plan-repository.mjs';
import { listMusicReferences } from '../src/phase-a-repository.mjs';
import { planContentHash, validateMusicalPlan } from '../src/musical-plan.mjs';
import { stableJson } from '../src/domain.mjs';

const qualificationRoot = path.resolve('work/phase-a/qualification-v1');

const corrections = {
  'style-jazz-1': {
    id: 'jazz-exact-section-names-v1',
    summary: 'Engineering correction: use the exact reviewed Jazz section names',
    changedField: 'musicalPlan.occurrences[].name',
    apply(document) {
      const expected = [
        { name: 'Intro', firstBar: 1, bars: 4 },
        { name: 'Head', firstBar: 5, bars: 16 },
        { name: 'Solo chorus 1', firstBar: 21, bars: 16 },
        { name: 'Solo chorus 2', firstBar: 37, bars: 16 },
        { name: 'Head reprise', firstBar: 53, bars: 16 },
        { name: 'Coda', firstBar: 69, bars: 4 }
      ];
      const plan = document.musicalPlan;
      if (plan.meterMap.length !== 1 || plan.meterMap[0].numerator !== 4 || plan.meterMap[0].denominator !== 4
        || plan.meterMap[0].atBeat.n !== 0 || plan.meterMap[0].atBeat.d !== 1) {
        throw new Error('Jazz repair expected a single opening 4/4 meter event.');
      }
      if (plan.occurrences.length !== expected.length) throw new Error('Jazz repair expected six ordered section occurrences.');
      for (let index = 0; index < expected.length; index += 1) {
        const occurrence = plan.occurrences[index], wanted = expected[index];
        if (occurrence.startBeat.n * 1 !== (wanted.firstBar - 1) * 4 * occurrence.startBeat.d
          || occurrence.durationBeats.n * 1 !== wanted.bars * 4 * occurrence.durationBeats.d) {
          throw new Error(`Jazz repair will not change form timing; ${wanted.name} has unexpected beat placement.`);
        }
        occurrence.name = wanted.name;
      }
      return {
        decision: 'Rename only the six Jazz occurrence labels to the exact benchmark section names; preserve all beats and musical content.',
        changedPaths: expected.map((_, index) => `musicalPlan.occurrences[${index}].name`)
      };
    }
  },
  'stress-percussion-only': {
    id: 'percussion-endpoint-shaker-rests-v1',
    summary: 'Engineering correction: clarify the five endpoint shaker rests in the 7/8 plan',
    changedField: 'musicalPlan.occurrences[].harmonicIntent',
    apply(document) {
      const plan = document.musicalPlan;
      if (plan.meterMap.length !== 1 || plan.meterMap[0].numerator !== 7 || plan.meterMap[0].denominator !== 8
        || plan.meterMap[0].atBeat.n !== 0 || plan.meterMap[0].atBeat.d !== 1) {
        throw new Error('Percussion repair expected a single opening 7/8 meter event.');
      }
      const endpoints = [
        ['opening_texture', 8],
        ['theme_a', 16],
        ['counter_theme', 16],
        ['transition', 8],
        ['theme_b', 16]
      ];
      const byId = new Map(plan.occurrences.map(occurrence => [occurrence.id, occurrence]));
      const additions = [];
      for (const [occurrenceId, localBar] of endpoints) {
        const occurrence = byId.get(occurrenceId);
        if (!occurrence) throw new Error(`Percussion repair could not find section ${occurrenceId}.`);
        if (!/shaker/i.test(occurrence.harmonicIntent) || !/slot\s*7/i.test(occurrence.transitionIntent)) {
          throw new Error(`Percussion repair found an unexpected shaker or transition instruction in ${occurrenceId}.`);
        }
        const exception = ` Exception for local bar ${localBar}: shaker plays slots 1–6 only and leaves slot 7 silent. Other bars use the listed full shaker cell.`;
        if (/endpoint-bar exception, local bar \d+/i.test(occurrence.harmonicIntent)) {
          throw new Error(`Percussion section ${occurrenceId} already has an endpoint exception.`);
        }
        occurrence.harmonicIntent += exception;
        additions.push({ occurrenceId, localBar, text: exception.trim() });
      }
      return {
        decision: 'Clarify only the five boundary-bar shaker exceptions so slots 1–6 play and slot 7 remains silent; preserve all other attacks, motifs, and the coda seal.',
        changedPaths: additions.map(item => `musicalPlan.occurrences[id=${item.occurrenceId}].harmonicIntent`),
        endpointExceptions: additions
      };
    }
  }
};

function parseCaseId(argv) {
  if (argv.length !== 2 || argv[0] !== '--case' || !corrections[argv[1]]) {
    throw new Error(`Usage: node scripts/repair-phase-a-engineering-plan.mjs --case <${Object.keys(corrections).join('|')}>`);
  }
  return argv[1];
}

async function readJson(file) {
  return JSON.parse(await readFile(file, 'utf8'));
}

async function writeJsonAtomic(file, value) {
  const temporary = `${file}.${process.pid}.${globalThis.crypto.randomUUID()}.tmp`;
  await writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600, flag: 'wx' });
  await rename(temporary, file);
}

function assertOnlyApprovedFieldsChanged(before, after, caseId) {
  const expected = structuredClone(before);
  const actualPlan = after.musicalPlan;
  if (caseId === 'style-jazz-1') {
    const expectedNames = ['Intro', 'Head', 'Solo chorus 1', 'Solo chorus 2', 'Head reprise', 'Coda'];
    expected.musicalPlan.occurrences.forEach((occurrence, index) => { occurrence.name = expectedNames[index]; });
  } else {
    const editableIds = new Set(['opening_texture', 'theme_a', 'counter_theme', 'transition', 'theme_b']);
    const afterById = new Map(actualPlan.occurrences.map(occurrence => [occurrence.id, occurrence]));
    for (const occurrence of expected.musicalPlan.occurrences) {
      if (!editableIds.has(occurrence.id)) continue;
      const actual = afterById.get(occurrence.id);
      if (!actual) throw new Error(`Corrected Plan lost occurrence ${occurrence.id}.`);
      occurrence.harmonicIntent = actual.harmonicIntent;
    }
  }
  if (stableJson(expected) !== stableJson(after)) {
    throw new Error('The correction changed fields outside the explicitly allowed engineering edits.');
  }
  const beforePlan = before.musicalPlan, afterPlan = after.musicalPlan;
  const protectedSnapshot = plan => stableJson({
    lyrics: plan.lyrics,
    referenceUses: plan.referenceUses,
    protectedMaterial: plan.protectedMaterial,
    parts: plan.parts,
    tempoMap: plan.tempoMap,
    meterMap: plan.meterMap,
    motifs: plan.motifs,
    ending: plan.ending,
    occurrenceTiming: plan.occurrences.map(({ id, startBeat, durationBeats, requiredPartIds, recurringIdeaIds }) => ({ id, startBeat, durationBeats, requiredPartIds, recurringIdeaIds }))
  });
  if (protectedSnapshot(beforePlan) !== protectedSnapshot(afterPlan)) {
    throw new Error('Source locks, form timing, parts, time maps, motifs, or ending changed.');
  }
}

async function main() {
  const caseId = parseCaseId(process.argv.slice(2));
  const correction = corrections[caseId];
  const caseDirectory = path.join(qualificationRoot, caseId);
  const manifestFile = path.join(caseDirectory, 'manifest.json');
  const planFile = path.join(caseDirectory, 'plan.json');
  const manifest = await readJson(manifestFile);
  const folderPlan = await readJson(planFile);
  if (manifest.caseId !== caseId || manifest.engineeringDecision !== true || !manifest.songId) {
    throw new Error(`The ${caseId} manifest is not an authorized isolated engineering case.`);
  }
  if (folderPlan.songId?.toLowerCase() !== manifest.songId.toLowerCase()) {
    throw new Error('The qualification folder Plan belongs to a different Song.');
  }

  const currentPlan = await getSongPlan(manifest.songId);
  if (!currentPlan?.currentRevision?.document) throw new Error('The current Song Plan could not be loaded.');
  if (currentPlan.songId.toLowerCase() !== manifest.songId.toLowerCase()) throw new Error('The loaded Plan belongs to a different Song.');
  const currentDocument = currentPlan.currentRevision.document;
  const currentHash = planContentHash(currentDocument);
  const folderHash = folderPlan.currentRevision?.document ? planContentHash(folderPlan.currentRevision.document) : null;
  const reviewedHash = manifest.planReview?.documentSha256;
  if (currentHash !== folderHash && currentHash !== reviewedHash) {
    throw new Error('Stale correction refused: current Plan hash does not match plan.json or the manifest review document hash.');
  }

  const references = await listMusicReferences(manifest.songId);
  const before = structuredClone(currentDocument);
  const document = structuredClone(currentDocument);
  const decision = correction.apply(document);
  assertOnlyApprovedFieldsChanged(before, document, caseId);
  document.musicalPlan = validateMusicalPlan(document.musicalPlan, { references, forApproval: true });
  assertOnlyApprovedFieldsChanged(before, document, caseId);

  const beforeHash = planContentHash(before), afterHash = planContentHash(document);
  if (beforeHash === afterHash) throw new Error('The requested engineering correction made no change.');
  const saved = await appendSongPlanRevision({
    songId: manifest.songId,
    baseRevisionId: currentPlan.currentRevision.id.toLowerCase(),
    document,
    origin: 'user_edit',
    summary: correction.summary
  });
  if (!saved?.currentRevision || saved.stale) throw new Error('The Plan changed before the engineering correction could be appended.');
  if (planContentHash(saved.currentRevision.document) !== afterHash) throw new Error('The saved revision differs from the validated engineering correction.');

  const at = new Date().toISOString();
  manifest.engineeringPlanDecisions = [...(manifest.engineeringPlanDecisions || []), {
    schemaVersion: 1,
    type: 'engineering_plan_correction',
    caseId,
    correctionId: correction.id,
    decision: decision.decision,
    changedPaths: decision.changedPaths,
    endpointExceptions: decision.endpointExceptions,
    beforeRevisionId: currentPlan.currentRevision.id.toLowerCase(),
    afterRevisionId: saved.currentRevision.id.toLowerCase(),
    beforeDocumentSha256: beforeHash,
    afterDocumentSha256: afterHash,
    sourceIdsTextHashesAndOriginsPreserved: true,
    formTimingPartsMapsMotifsAndEndingPreserved: true,
    at
  }];

  await writeJsonAtomic(planFile, saved);
  await writeJsonAtomic(manifestFile, manifest);
  console.log(JSON.stringify({
    caseId,
    correctionId: correction.id,
    revisionId: saved.currentRevision.id.toLowerCase(),
    beforeDocumentSha256: beforeHash,
    afterDocumentSha256: afterHash,
    changedPaths: decision.changedPaths,
    providerCalls: 0,
    planReviewMustBeRepeated: true
  }, null, 2));
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  main().catch(error => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
