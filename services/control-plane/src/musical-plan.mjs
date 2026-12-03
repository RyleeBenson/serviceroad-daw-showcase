import {validateAudioObservationSet} from './audio-perception-contract.mjs';
import {validateSemanticSourceMapping} from './semantic-source-mapping.mjs';
import {validateMusicalPlanOwnerInput} from './musical-plan-owner-input.mjs';
import {validateMusicalSectionDefinitions} from './musical-plan-sections.mjs';
import {validateCompositionPlanV3} from './composition-v3.mjs';
import {validateReferenceSourceRanges} from './composition-source-locks.mjs';
import { HttpError, sha256Hex, stableJson } from './domain.mjs';

const fail = message => { throw new HttpError(400, 'invalid_musical_plan', message); };
const text = (v, label) => { if (typeof v !== 'string' || !v.trim() || v.length > 40000) fail(`${label} needs text.`); return v; };
export function planBeat(v, label = 'beat') {
  if (!v || !Number.isSafeInteger(v.n) || v.n < 0 || !Number.isSafeInteger(v.d) || v.d < 1 || v.d > 96000) fail(`${label} needs an exact nonnegative rational beat {n,d}.`);
  return v.n / v.d;
}
export const planContentHash = document => sha256Hex(stableJson(document));
export const referenceSetHash = references => sha256Hex(stableJson(references.map(r => ({ id: r.id, contentHash: r.contentHash })).sort((a,b) => a.id.localeCompare(b.id))));

/** Genre is deliberately free text. Musical requirements belong to this reviewed document. */
export function validateMusicalPlan(value, { references = null, forApproval = false } = {}) {
  if (!value || value.schemaVersion !== 1) fail('A musical plan needs schemaVersion 1.');
  const p = structuredClone(value);
  text(p.brief, 'Brief'); text(p.style, 'Style'); text(p.vocalTreatment, 'Vocal treatment');
  if (p.ownerInput !== undefined) validateMusicalPlanOwnerInput(p.ownerInput, p);
  if (p.plannerProposal !== undefined) { text(p.plannerProposal?.brief, 'Planner brief proposal'); text(p.plannerProposal?.style, 'Planner style proposal'); }
  if (!Number.isFinite(p.durationSeconds) || p.durationSeconds <= 0 || p.durationSeconds > 7200) fail('Intended duration must be positive and at most two hours.');
  for (const key of ['parts','occurrences','tempoMap','meterMap','motifs','lyrics','referenceUses','protectedMaterial','openChoices']) if (!Array.isArray(p[key])) fail(`${key} must be an array.`);
  if (!p.parts.length || !p.occurrences.length || p.occurrences.length > 128) fail('Declare parts and 1–128 ordered section occurrences.');
  const unique = (items,label) => { const ids = new Set(); for (const x of items) { text(x.id,`${label} identity`); if (ids.has(x.id)) fail(`Duplicate ${label} identity.`); ids.add(x.id); } return ids; };
  const parts = unique(p.parts,'part'), occurrences = unique(p.occurrences,'occurrence'), motifs = unique(p.motifs,'motif');
  for (const part of p.parts) { text(part.name,'Part name'); text(part.role,'Part role'); if (!['pitched','percussion','vocal'].includes(part.kind) || typeof part.required !== 'boolean') fail('Every part declares its kind and whether it is required.'); }
  const rational=v=>[BigInt(v.n),BigInt(v.d)];
  const sum=(a,b)=>[a[0]*b[1]+b[0]*a[1],a[1]*b[1]];
  const equals=(a,b)=>a[0]*b[1]===b[0]*a[1];
  let exactEnd=[0n,1n];
  let end = 0;
  for (const o of p.occurrences) {
    text(o.name,'Section name'); const start = planBeat(o.startBeat), duration = planBeat(o.durationBeats);
    if (!equals(rational(o.startBeat),exactEnd) || duration <= 0) fail('Occurrences must cover the complete ordered timeline without gaps or overlaps.');
    exactEnd=sum(rational(o.startBeat),rational(o.durationBeats));
    end = Number(exactEnd[0])/Number(exactEnd[1]);
    for (const k of ['harmonicIntent','transitionIntent']) text(o[k],k);
    if (!Array.isArray(o.requiredPartIds) || o.requiredPartIds.some(id => !parts.has(id))) fail('Required section parts must resolve to declared parts.');
    if (!Array.isArray(o.recurringIdeaIds) || o.recurringIdeaIds.some(id => !motifs.has(id))) fail('Recurring ideas must resolve to declared motifs.');
  }
  for (const part of p.parts.filter(x => x.required)) if (!p.occurrences.some(o => o.requiredPartIds.includes(part.id))) fail(`Required part ${part.name} is absent from the arrangement.`);
  for (const motif of p.motifs) text(motif.description,'Motif description');
  for (const [key,validate] of [['tempoMap', e => Number.isFinite(e.bpm) && e.bpm >= 10 && e.bpm <= 600],['meterMap',e => Number.isInteger(e.numerator) && e.numerator >= 1 && e.numerator <= 32 && [1,2,4,8,16,32].includes(e.denominator)]]) {
    if (!p[key].length) fail(`${key} needs an initial event.`);
    let previous = -1;
    for (const e of p[key]) { const beat = planBeat(e.atBeat); if (beat <= previous || beat >= end || !validate(e)) fail(`${key} events must be valid, unique, and ordered within the arrangement.`); if (previous < 0 && beat !== 0) fail(`${key} must start at beat zero.`); previous = beat; }
  }
  let duration = 0;
  for (let i=0;i<p.tempoMap.length;i++) duration += ((i+1<p.tempoMap.length ? planBeat(p.tempoMap[i+1].atBeat) : end)-planBeat(p.tempoMap[i].atBeat))*60/p.tempoMap[i].bpm;
  if (Math.abs(duration-p.durationSeconds) > Math.max(1, p.durationSeconds * .02)) fail('The tempo and section lengths must agree with the intended duration.');
  if (!p.ending || p.ending.occurrenceId !== p.occurrences.at(-1).id) fail('Ending intent must name the final occurrence.'); text(p.ending.intent,'Ending intent');
  const deferredLyrics=p.deferredLyrics ?? [];
  if(!Array.isArray(deferredLyrics))fail('Deferred lyrics must be a list of explicitly retained choices.');
  const deferredNames=new Set();
  for(const deferred of deferredLyrics){
    if(!deferred||typeof deferred!=='object'||Array.isArray(deferred)||Object.keys(deferred).some(key=>!['choice','occurrenceIds'].includes(key)))fail('A deferred lyric choice needs its exact text and section scope.');
    text(deferred.choice,'Deferred lyric choice');
    if(!p.openChoices.includes(deferred.choice)||deferredNames.has(deferred.choice))fail('Deferred lyrics must name a unique unresolved choice still present in the plan.');
    deferredNames.add(deferred.choice);
    if(!Array.isArray(deferred.occurrenceIds)||!deferred.occurrenceIds.length||new Set(deferred.occurrenceIds).size!==deferred.occurrenceIds.length||deferred.occurrenceIds.some(id=>!occurrences.has(id)))fail('Deferred lyrics must identify existing section occurrences.');
    if(!p.parts.some(part=>part.kind==='vocal'))fail('Declare a vocal part before leaving its lyrics unwritten.');
  }
  if (forApproval && p.openChoices.some(choice=>!deferredNames.has(choice))) fail('Resolve the open musical choices before approving the plan. Lyrics may explicitly remain unwritten.');
  const ref = id => references?.find(r => r.id === id);
  for (const use of p.referenceUses) { text(use.referenceId,'Reference identity'); text(use.role,'Reference role'); if (typeof use.exact !== 'boolean') fail('Reference use must declare exact or guidance.'); if (references) { const r=ref(use.referenceId); if (!r) fail('A reference use is missing its immutable snapshot.'); if(r.audioObservationSet)validateAudioObservationSet(r.audioObservationSet,{snapshot:r}); const advisoryAudio=r.kind==='audio'&&!use.exact&&!!(r.audioObservationSet||r.analysis||r.observations?.trim()); if (forApproval && ['audio','score'].includes(r.kind)&&!(r.kind==='score'?r.analysis?.pages?.some(page=>page.extraction?.measures?.some(measure=>measure.events?.length)):r.analysis||r.audioObservationSet)&&!r.observations?.trim()) fail('Audio and score guidance needs analyzed findings or your observations.'); if (forApproval && r.reviewState !== 'confirmed'&&!advisoryAudio) fail('Review exact reference findings before approving the plan.'); if (use.exact && !['midi','abc','confirmed_transcription','lyrics'].includes(r.kind)) fail('Audio guidance and uncertain score readings cannot supply exact notes.'); } }
  for (const use of p.referenceUses.filter(u=>u.exact && ref(u.referenceId)?.kind!=='lyrics')) {
    if (forApproval && (!Array.isArray(use.placements) || !use.placements.length)) fail('Exact musical references need source ranges and destination placements before approval.');
    for (const placement of use.placements || []) {
      const o=p.occurrences.find(x=>x.id===placement.occurrenceId);
      if (!o || !parts.has(placement.partId)) fail('Exact source placement needs a declared occurrence and part.');
      const sourceStart=planBeat(placement.sourceStartBeat),sourceEnd=planBeat(placement.sourceEndBeat),start=planBeat(placement.startBeat);
      if (sourceEnd<=sourceStart || start<planBeat(o.startBeat) || start+sourceEnd-sourceStart>planBeat(o.startBeat)+planBeat(o.durationBeats)) fail('Exact source ranges must fit their declared destination.');
    }
  }
  for (const lock of p.protectedMaterial) { text(lock.description,'Protected material'); if (!p.referenceUses.some(u=>u.referenceId===lock.referenceId && u.exact)) fail('Protected material needs an exact reviewed reference use.'); }
  for (const lyric of p.lyrics) {
    if (!['supplied','requested_draft'].includes(lyric.origin)) fail('Lyrics must distinguish supplied text from requested drafts.');
    text(lyric.text,'Lyrics'); if (sha256Hex(lyric.text) !== lyric.sha256) fail('Lyric text differs from its exact source hash.');
    if (references) { const r=ref(lyric.referenceId); if (!r || r.kind !== 'lyrics' || r.text !== lyric.text || r.sha256 !== lyric.sha256 || r.origin !== lyric.origin) fail('Lyrics must match their preserved source snapshot exactly.'); if(forApproval&&r.reviewState!=='confirmed')fail('Review the lyric draft before approving this plan.'); }
    if (!Array.isArray(lyric.placements) || !lyric.placements.length) fail('Lyrics need vocal placements.');
    for (const placement of lyric.placements) {
      const o=p.occurrences.find(x=>x.id===placement.occurrenceId), part=p.parts.find(x=>x.id===placement.partId);
      if (!o || part?.kind !== 'vocal') fail('Lyric placement needs a vocal part and section.');
      const start=planBeat(placement.startBeat),stop=planBeat(placement.endBeat);
      if (start<planBeat(o.startBeat) || stop<=start || stop>planBeat(o.startBeat)+planBeat(o.durationBeats)) fail('Lyric placement exceeds its section.');
      if (!Number.isInteger(placement.textStart) || !Number.isInteger(placement.textEnd) || placement.textStart<0 || placement.textEnd<=placement.textStart || placement.textEnd>lyric.text.length) fail('Lyric placement needs exact text offsets.');
    }
  }
  if (forApproval) for (const lyric of p.lyrics) {
    for (let index=0;index<lyric.text.length;index++) if (!/\s/.test(lyric.text[index]) && !lyric.placements.some(x=>x.textStart<=index && index<x.textEnd)) fail('Every supplied or approved lyric word needs a placement.');
  }
  validateMusicalSectionDefinitions(p);
  validateCompositionPlanV3({musicalPlan:p});
  if (p.semanticSourceMapping !== undefined) validateSemanticSourceMapping(p.semanticSourceMapping,{plan:p,references});
  if(forApproval && references)validateReferenceSourceRanges(p,references);
  return p;
}
