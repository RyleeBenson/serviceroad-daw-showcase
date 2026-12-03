import { HttpError, requireUuid } from './domain.mjs';
import { getSong } from './repository.mjs';
import { createExternalQualificationImporter, externalQualificationImportCapability } from './audio-perception-external-import.mjs';
const pattern = /^\/v1\/songs\/([^/]+)\/references\/([^/]+)\/perception-imports(?:\/([^/]+)(?:\/(recover|cancel))?)?$/;
const importer = createExternalQualificationImporter();
const fail = (status, code, message) => { throw new HttpError(status, code, message); };

/** A body selects only a server-pinned external attempt. It never uploads model
 * JSON, sets execution flags, or supplies provider URLs/evidence Blob paths. */
export async function dispatchExternalAudioPerceptionRoute({ method, pathname, body }, { song = getSong, imports = importer } = {}) {
  const match = pathname.match(pattern); if (!match) return null;
  const songId = requireUuid(match[1], 'songId'), sourceReferenceId = requireUuid(match[2], 'sourceReferenceId'), receiptId = match[3] ? requireUuid(match[3], 'receiptId') : null, action = match[4];
  if (!await song(songId)) fail(404, 'not_found', 'Song was not found.');
  if (method === 'GET' && !receiptId) return { status: 200, body: { ...externalQualificationImportCapability, receiptImportEnabled: imports.enabled } };
  if (!imports.enabled) fail(503, 'external_receipt_import_disabled', 'External receipt import remains disabled until the actual qualification package and narrow server trust anchor are reviewed.');
  if (receiptId) {
    const args = { songId, receiptId }, previous = await imports.read(args);
    if (previous.status === 'not_found') fail(404, 'not_found', 'This Song has no saved external listener import.');
    if (previous.identity.sourceReferenceId !== sourceReferenceId) fail(409, 'external_import_identity_mismatch', 'The import belongs to another immutable reference.');
    if (method === 'GET' && !action) return { status: 200, body: { importReceipt: previous } };
    if (method === 'POST' && body && Object.keys(body).length) fail(400, 'invalid_external_import', 'Recovery and cancellation accept no client evidence.');
    if (method === 'POST' && action === 'cancel') return { status: 200, body: { importReceipt: await imports.cancel(args) } };
    if (method === 'POST' && action === 'recover') { await imports.recover(args); return imports.attach(args); }
    return null;
  }
  if (method !== 'POST') return null;
  if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).some(key => !['baseRevisionId', 'contentHash', 'externalAttemptId'].includes(key))) fail(400, 'invalid_external_import', 'Supply only the current revision, saved reference hash and reviewed external attempt ID.');
  const result = await imports.start({ songId, sourceReferenceId, baseRevisionId: body.baseRevisionId, contentHash: body.contentHash, externalAttemptId: body.externalAttemptId });
  return imports.attach({ songId, receiptId: result.identity.receiptId });
}
