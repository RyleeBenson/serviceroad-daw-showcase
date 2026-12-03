import { HttpError, requireUuid, sha256Hex, stableJson, stableUuid } from './domain.mjs';
import { validateAudioPlanAuthority } from './audio-plan-contract.mjs';

export const REINTERPRETATION_AUTHORITY_VERSION = 'audio-plan-reinterpretation-authority-v1';
const hash = value => sha256Hex(stableJson(value));
const same = (a,b) => typeof a === 'string' && typeof b === 'string' && a.toLowerCase() === b.toLowerCase();
const fail = message => { throw new HttpError(409, 'reinterpretation_authority_invalid', message); };
const digest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const keys = (value, allowed) => { if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(key => !allowed.includes(key)) || allowed.some(key => !Object.hasOwn(value,key))) fail('The reinterpretation authority has missing or unknown fields.'); };
export function validateReinterpretationAuthority(value) {
  keys(value, ['version','kind','songId','actionId','requestMessageId','threadId','requestKey','requestSha256','requestContentSha256','baseRevisionId','baseDocumentSha256','referenceSetSha256','sourceSelectionSha256','protectionSha256','scope','timingIntent','lyricIntent','parentAudioPlan','authoritySha256']);
  if (value.version !== REINTERPRETATION_AUTHORITY_VERSION || value.kind !== 'audio_plan_reinterpretation_draft') fail('Unknown reinterpretation authority.');
  for (const key of ['songId','actionId','requestMessageId','threadId','baseRevisionId']) requireUuid(value[key],key);
  for (const key of ['requestSha256','requestContentSha256','baseDocumentSha256','referenceSetSha256','sourceSelectionSha256','protectionSha256','authoritySha256']) if (!digest(value[key])) fail('Retain the exact source and owner digests.');
  if (typeof value.requestKey !== 'string' || !/^[\x21-\x7e]{8,160}$/.test(value.requestKey)) fail('Retain the original owner request key.');
  if (stableJson(value.scope) !== stableJson({kind:'new_passage',occurrenceIds:[],partIds:[]})) fail('A derivative authors its own complete requested scope, never replaces the active score.');
  keys(value.timingIntent,['ownerText','durationScope','requestedDurationSeconds','maximumDurationSeconds','proposedDurationSeconds','durationProvenance','evidence']);
  if (typeof value.timingIntent.ownerText !== 'string' || !value.timingIntent.ownerText.trim() || value.timingIntent.ownerText.length > 12000 || !['whole_song','requested_material'].includes(value.timingIntent.durationScope) || !['explicit_owner_seconds','explicit_owner_maximum','owner_text_unresolved','proposed_default','saved_plan'].includes(value.timingIntent.durationProvenance) || !Array.isArray(value.timingIntent.evidence) || value.timingIntent.evidence.some(span => typeof span !== 'string' || !value.timingIntent.ownerText.includes(span))) fail('Retain the exact owner timing direction.');
  for (const key of ['requestedDurationSeconds','maximumDurationSeconds','proposedDurationSeconds']) if (value.timingIntent[key] !== null && (!Number.isFinite(value.timingIntent[key]) || value.timingIntent[key] <= 0 || value.timingIntent[key] > 7200)) fail('Unsupported requested musical extent.');
  keys(value.lyricIntent,['writeOriginalLyrics','suppliedLyricsSha256']);
  if (typeof value.lyricIntent.writeOriginalLyrics !== 'boolean' || value.lyricIntent.suppliedLyricsSha256 !== null && !digest(value.lyricIntent.suppliedLyricsSha256)) fail('Retain explicit lyric authority and exact supplied text identity.');
  const parent = value.parentAudioPlan;
  keys(parent,['planId','planSha256','stepId','stepSha256','originalAuthoritySha256','originalBaseRevisionId','originalBaseDocumentSha256']);
  requireUuid(parent.planId,'parent planId'); requireUuid(parent.originalBaseRevisionId,'original revision');
  for (const key of ['planSha256','stepSha256','originalAuthoritySha256','originalBaseDocumentSha256']) if (!digest(parent[key])) fail('The parent step lost its source binding.');
  if (typeof parent.stepId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/.test(parent.stepId)) fail('Retain the exact parent step.');
  const {authoritySha256,...body} = value;
  if (hash(body) !== authoritySha256) fail('The retained authority changed.');
  return structuredClone(value);
}
export function assertReinterpretationAuthoritySource(authority, {songId, revision}) {
  validateReinterpretationAuthority(authority);
  const state = revision?.document?.audioPlan, parent = authority.parentAudioPlan;
  const original = validateAudioPlanAuthority(state?.authority), step = state?.plan?.steps?.find(item => item.id === parent.stepId);
  if (!same(songId,authority.songId) || !same(revision.id,authority.baseRevisionId) || hash(revision.document) !== authority.baseDocumentSha256 || !same(state.planId,parent.planId) || !same(original.actionId,parent.planId) || original.authoritySha256 !== parent.originalAuthoritySha256 || state.planSha256 !== parent.planSha256 || hash(state.plan) !== state.planSha256 || !step || hash(step) !== parent.stepSha256 || step.operation.kind !== 'reinterpret_recording' || stableJson(step.operation.musicalScope) !== stableJson({kind:'alternative',occurrenceIds:[],partIds:[]}) || !same(original.baseRevisionId,parent.originalBaseRevisionId) || original.baseDocumentSha256 !== parent.originalBaseDocumentSha256 || !same(original.requestMessageId,authority.requestMessageId) || !same(original.threadId,authority.threadId) || original.requestKey !== authority.requestKey || original.requestSha256 !== authority.requestSha256 || original.requestContentSha256 !== authority.requestContentSha256 || original.requestText !== authority.timingIntent.ownerText) fail('The derivative does not belong to this exact original owner request, current Song and saved step.');
  const status = state.stepStates?.find(item => item.stepId === step.id);
  if (!status || status.status === 'kept') fail('A kept step cannot author another alternative.');
  return {step:structuredClone(step), originalAuthority:original};
}
export function createReinterpretationAuthority({revision,stepId,timingIntent,sourceSelectionSha256,references,request}) {
  const state = revision?.document?.audioPlan, original = validateAudioPlanAuthority(state?.authority), step = state?.plan?.steps?.find(item => item.id === stepId);
  if (!step || !Array.isArray(references) || references.length > 128) fail('The saved step and complete references are required.');
  for (const reference of references) { requireUuid(reference.id,'referenceId'); if (!digest(reference.contentHash)) fail('Retain reference identities.'); }
  if (!request || hash(request)!==original.requestSha256 || request.message!==original.requestText) fail('Lyric and source scope require the exact retained original request.');
  const supplied=request.materials?.lyrics;
  const lyricIntent={writeOriginalLyrics:request.message.split(/[.!?\n;]/).some(clause=>/\b(?:write|create|compose|draft)\s+(?:(?:me|some|new|original|the|my|complete)\s+){0,3}lyrics\b|\bmake\s+up\s+(?:(?:some|new|original)\s+){0,3}lyrics\b/i.test(clause)&&!/\b(?:not|never|no|without|avoid)\b|don['’]t|do\s+not/i.test(clause)),suppliedLyricsSha256:typeof supplied==='string'&&supplied.length?sha256Hex(supplied):null};
  const parentAudioPlan = {planId:original.actionId,planSha256:state.planSha256,stepId,stepSha256:hash(step),originalAuthoritySha256:original.authoritySha256,originalBaseRevisionId:original.baseRevisionId,originalBaseDocumentSha256:original.baseDocumentSha256};
  const body = {version:REINTERPRETATION_AUTHORITY_VERSION,kind:'audio_plan_reinterpretation_draft',songId:original.songId,actionId:stableUuid(`audio-plan-reinterpretation-material:v1:${original.actionId}:${state.planSha256}:${stepId}:${requireUuid(revision.id,'revisionId')}`),requestMessageId:original.requestMessageId,threadId:original.threadId,requestKey:original.requestKey,requestSha256:original.requestSha256,requestContentSha256:original.requestContentSha256,baseRevisionId:requireUuid(revision.id,'revisionId'),baseDocumentSha256:hash(revision.document),referenceSetSha256:hash(references.map(r=>({id:r.id,contentHash:r.contentHash})).sort((a,b)=>a.id.localeCompare(b.id))),sourceSelectionSha256,protectionSha256:hash({protections:revision.document.protections??null,compositionConstraints:revision.document.compositionConstraints??[],protectedMaterial:revision.document.musicalPlan?.protectedMaterial??[]}),scope:{kind:'new_passage',occurrenceIds:[],partIds:[]},timingIntent:structuredClone(timingIntent),lyricIntent,parentAudioPlan};
  const authority = validateReinterpretationAuthority({...body,authoritySha256:hash(body)});
  assertReinterpretationAuthoritySource(authority,{songId:authority.songId,revision}); return authority;
}
