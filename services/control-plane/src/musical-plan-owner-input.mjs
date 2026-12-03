import {HttpError, sha256Hex, stableJson} from './domain.mjs';

const hash = value => sha256Hex(stableJson(value));
const text = value => typeof value === 'string' && value.trim().length > 0 && value.length <= 40000;
const identity = value => typeof value === 'string' && value.length > 0 && value.length <= 192;
const fail = () => { throw new HttpError(400, 'invalid_musical_plan_owner_input', 'The saved owner input must match its exact text and server provenance.'); };

/** A hash checks stored integrity; only the request boundary establishes authorship. */
export function validateMusicalPlanOwnerInput(value, musicalPlan) {
  if (!value || value.schemaVersion !== 1 || !value.provenance ||
      !['owner_planning_request', 'owner_plan_edit'].includes(value.provenance.origin) ||
      !identity(value.provenance.songId) || !identity(value.provenance.baseRevisionId) ||
      (value.provenance.origin === 'owner_planning_request' && !identity(value.provenance.requestMessageId)) ||
      !['brief', 'style'].every(key => value[key] === null || text(value[key])) ||
      (value.brief === null && value.style === null)) fail();
  const {contentHash, ...payload} = value;
  if (contentHash !== hash(payload)) fail();
  if (musicalPlan && ['brief', 'style'].some(key => value[key] !== null && value[key] !== musicalPlan[key])) fail();
  return structuredClone(value);
}

/** Legacy generated summaries are deliberately not upgraded to owner authority. */
export function resolveMusicalPlanOwnerInput(musicalPlan) {
  if (!musicalPlan?.ownerInput) return null;
  try { return validateMusicalPlanOwnerInput(musicalPlan.ownerInput, musicalPlan); }
  catch { return null; }
}

function bind(value, provenance) {
  const payload = {schemaVersion:1, brief:value.brief, style:value.style, provenance};
  return validateMusicalPlanOwnerInput({...payload, contentHash:hash(payload)});
}

/** The provider may propose musical choices but cannot author the owner record. */
export function bindPlanningOwnerInput(candidate, {brief, style, songId, baseRevisionId, requestMessageId}) {
  const plan = structuredClone(candidate);
  if (!plan || typeof plan !== 'object' || Array.isArray(plan)) return plan;
  delete plan.ownerInput;
  delete plan.plannerProposal;
  plan.plannerProposal = {brief:plan.brief, style:plan.style};
  plan.brief = brief;
  plan.style = style;
  plan.ownerInput = bind({brief, style}, {origin:'owner_planning_request', songId, baseRevisionId, requestMessageId});
  return plan;
}

/** Rebind changed text at the authenticated revision route, never from client metadata. */
export function bindEditedOwnerInput(candidate, previous, {songId, baseRevisionId, origin = 'user_edit'}) {
  const plan = structuredClone(candidate);
  delete plan.ownerInput;
  delete plan.plannerProposal;
  if (previous?.plannerProposal) plan.plannerProposal = structuredClone(previous.plannerProposal);
  const prior = resolveMusicalPlanOwnerInput(previous);
  const changed = ['brief', 'style'].filter(key => plan[key] !== previous?.[key]);
  if (origin === 'user_edit' && changed.length) {
    const values = Object.fromEntries(['brief', 'style'].map(key => [key, changed.includes(key) ? plan[key] : prior?.[key] ?? null]));
    plan.ownerInput = bind(values, {origin:'owner_plan_edit', songId, baseRevisionId});
  } else if (prior && !changed.length) plan.ownerInput = prior;
  return plan;
}
