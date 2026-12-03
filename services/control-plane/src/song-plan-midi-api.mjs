import { createHash } from 'node:crypto';
import { HttpError, requireUuid } from './domain.mjs';
import { exportCompositionMidi } from './composition-midi.mjs';

const routePattern = /^\/v1\/songs\/([^/]+)\/plan\/midi$/;

function midiFileStem(value) {
  const stem = String(value || 'song')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^A-Za-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);
  return stem || 'song';
}

export async function dispatchSongPlanMidiRoute({ method, pathname, revisionId }, repository) {
  const match = pathname.match(routePattern);
  if (!match || method !== 'GET') return null;

  const songId = requireUuid(match[1], 'songId');
  if (!revisionId) throw new HttpError(400, 'missing_plan_revision', 'revisionId is required to export the exact current Song Plan.');
  const requestedRevisionId = requireUuid(revisionId, 'revisionId');
  const song = await repository.getSong(songId);
  if (!song) throw new HttpError(404, 'not_found', 'Song was not found.');

  const plan = await repository.getSongPlan(songId);
  if (!plan?.currentRevision) throw new HttpError(409, 'song_plan_not_created', 'Create a Song Plan before exporting its composition.');
  const current = plan.currentRevision;
  if (String(current.id).toLowerCase() !== requestedRevisionId.toLowerCase()) {
    throw new HttpError(409, 'stale_plan_revision', 'The Song Plan changed before this MIDI export. Reload the current Plan and export it again.', {
      requestedRevisionId,
      currentRevisionId: current.id,
      currentRevisionNumber: current.revisionNumber
    });
  }
  const composition = current.document?.composition;
  if (current.schemaVersion !== 2 || current.document?.schemaVersion !== 2 || ![1, 2, 3].includes(composition?.schemaVersion)) {
    throw new HttpError(409, 'composition_midi_unavailable', 'This Song Plan has no supported saved composition to export as MIDI.');
  }

  let bytes;
  try {
    bytes = exportCompositionMidi(composition, current.document);
  } catch (error) {
    throw new HttpError(422, 'composition_midi_invalid', `The saved score cannot be exported as MIDI: ${error.message}`);
  }
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  const fileName = `${midiFileStem(song.name)}-revision-${current.revisionNumber}.mid`;
  return {
    status: 200,
    headers: {
      'content-type': 'audio/midi',
      'content-length': String(bytes.length),
      'content-disposition': `attachment; filename="${fileName}"`,
      'cache-control': 'private, no-store',
      'x-content-type-options': 'nosniff',
      'x-plan-revision-id': current.id,
      'x-plan-revision-number': String(current.revisionNumber),
      'x-content-sha256': sha256
    },
    body: bytes
  };
}
