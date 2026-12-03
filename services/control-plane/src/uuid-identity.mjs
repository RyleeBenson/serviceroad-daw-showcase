import { requireUuid } from './domain.mjs';

// Compare UUID identity without rewriting retained records or their proof hashes.
export function sameUuid(left, right) {
  try { return requireUuid(left, 'identity') === requireUuid(right, 'identity'); }
  catch { return false; }
}

// Callers decide whether an absent optional field means null. Do not treat an
// invalid or missing required UUID as a matching identity.
export function sameOptionalUuid(left, right) {
  return left === null || right === null ? left === right : sameUuid(left, right);
}

export function sameUuidMembers(left, right) {
  if (!Array.isArray(left) || !Array.isArray(right) || left.length !== right.length) return false;
  try {
    const a = left.map(value => requireUuid(value, 'identity')).sort();
    const b = right.map(value => requireUuid(value, 'identity')).sort();
    // Keep multiplicity; never silently deduplicate a malformed Take list.
    return a.every((value, index) => value === b[index]);
  } catch { return false; }
}
