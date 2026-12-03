import { HttpError, requireUuid, sha256Hex, stableJson, stableUuid } from './domain.mjs';

const keys = ['schemaVersion', 'publicationId', 'songId', 'operationId', 'baseRevisionId', 'candidateManifestHash', 'purpose'];
const conflict = () => { throw new HttpError(409, 'song_publication_conflict', 'This publication identity belongs to different Song, operation, base, candidate or purpose bindings.'); };

/** Server-owned identity. A provider attempt may produce several distinct purposes;
 * none may silently rebase or replace the candidate associated with this tuple. */
export function createSongPlanPublication({ songId, operationId, baseRevisionId, candidateManifestHash, purpose }) {
  const tuple = {
    schemaVersion: 1,
    songId: requireUuid(songId, 'publication.songId'),
    operationId: requireUuid(operationId, 'publication.operationId'),
    baseRevisionId: requireUuid(baseRevisionId, 'publication.baseRevisionId'),
    candidateManifestHash: typeof candidateManifestHash === 'string' ? candidateManifestHash.toLowerCase() : '',
    purpose
  };
  if (!/^[a-f0-9]{64}$/.test(tuple.candidateManifestHash) || typeof purpose !== 'string' || !/^[a-z][a-z0-9_:-]{0,95}$/.test(purpose)) {
    throw new HttpError(400, 'invalid_song_publication', 'Publication requires a SHA-256 candidate manifest and a bounded stable purpose.');
  }
  return { ...tuple, publicationId: stableUuid(`song-plan-publication:v1:${stableJson(tuple)}`) };
}

export function validateSongPlanPublication(value, { songId, baseRevisionId } = {}) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(key => !keys.includes(key)) || value.schemaVersion !== 1) {
    throw new HttpError(400, 'invalid_song_publication', 'Publication must be a versioned server-owned tuple.');
  }
  const normalized = createSongPlanPublication(value);
  if (requireUuid(value.publicationId, 'publication.publicationId') !== normalized.publicationId
      || (songId && requireUuid(songId, 'songId') !== normalized.songId)
      || (baseRevisionId && requireUuid(baseRevisionId, 'baseRevisionId') !== normalized.baseRevisionId)) conflict();
  return normalized;
}

export function songPlanDocumentHash(document) { return sha256Hex(stableJson(document)); }

export function assertSongPlanPublicationMatches(expected, actual, documentHash = null) {
  const normalized = validateSongPlanPublication(expected);
  if (keys.some(key => normalized[key] !== actual[key]) || (documentHash && actual.documentHash !== documentHash)) conflict();
  return true;
}
