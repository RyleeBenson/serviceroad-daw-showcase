/** Shape-level UI availability only; the server validates exact events and
 * current revision again before producing any file. @param {any} composition */
export function compositionExportAvailability(composition) {
  const version = composition?.schemaVersion;
  if (version === 1) {
    const savedScore = composition.score?.format === 'service-road-abc-bar-grid-v1'
      && Array.isArray(composition.score.tracks) && composition.score.tracks.length > 0
      && typeof composition.rehearsal?.abc === 'string' && composition.rehearsal.abc.length > 0;
    return { midi: savedScore, score: savedScore,
      midiReason: savedScore ? '' : 'MIDI needs a saved editable voice/bar score; the legacy outline alone is insufficient.',
      scoreReason: savedScore ? '' : 'Complete ABC needs the saved voice/bar score and its matching full rehearsal notation.' };
  }
  return { midi: version === 3 || (version === 2 && composition.score?.format === 'service-road-event-grid-v2'), score: version === 3,
    midiReason: version === 3 ? '' : version === 2 ? 'MIDI needs the saved editable event-grid score.' : 'Save an editable composition to export MIDI.',
    scoreReason: version === 3 ? '' : version === 2 ? 'Complete ABC export is not yet available for this event-grid score. MIDI and the Song snapshot retain its written parts.' : 'Save an editable composition to export complete notation.' };
}

/** @param {{ workspaceSource: string; song: unknown; plan: any; planStatus: string; planSaving: boolean }} input */
export function canExportCompositionMidi({ workspaceSource, song, plan, planStatus, planSaving }) {
  const revision = plan?.currentRevision;
  const document = revision?.document;
  return workspaceSource === 'durable'
    && Boolean(song)
    && planStatus === 'ready'
    && !planSaving
    && revision?.schemaVersion === 2
    && document?.schemaVersion === 2
    && compositionExportAvailability(document?.composition).midi;
}

/** @param {string} songName @param {number} revisionNumber */
export function compositionMidiFilename(songName, revisionNumber) {
  const stem = String(songName || 'song')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^A-Za-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80) || 'song';
  const revision = Number.isSafeInteger(revisionNumber) && revisionNumber > 0 ? revisionNumber : 'current';
  return `${stem}-revision-${revision}.mid`;
}

/** @param {Response} response @param {string} expectedRevisionId @param {number} expectedRevisionNumber */
export async function verifyCompositionMidiResponse(response, expectedRevisionId, expectedRevisionNumber) {
  if (!response.ok) {
    const payload = await response.json().catch(() => null);
    throw new Error(payload?.error?.message || `HTTP ${response.status}`);
  }
  const contentType = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
  if (contentType !== 'audio/midi') throw new Error('The download is not a MIDI file.');
  const revisionId = response.headers.get('x-plan-revision-id');
  if (!revisionId || revisionId.toLowerCase() !== expectedRevisionId.toLowerCase()) {
    throw new Error('The MIDI file belongs to a different Song Plan revision. Reload the current Plan before exporting.');
  }
  const revisionNumber = Number(response.headers.get('x-plan-revision-number'));
  if (revisionNumber !== expectedRevisionNumber) throw new Error('The MIDI file revision number does not match the current Song Plan.');
  const expectedByteCount = Number(response.headers.get('content-length'));
  if (!Number.isSafeInteger(expectedByteCount) || expectedByteCount < 14) throw new Error('The MIDI file has an invalid byte count.');
  const expectedSha256 = String(response.headers.get('x-content-sha256') || '').toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(expectedSha256)) throw new Error('The MIDI file has no valid SHA-256 receipt.');

  const arrayBuffer = await response.arrayBuffer();
  const bytes = new Uint8Array(arrayBuffer);
  if (bytes.byteLength !== expectedByteCount) throw new Error('The MIDI file byte count does not match its receipt.');
  if (bytes.byteLength < 14) throw new Error('The MIDI file is truncated.');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (String.fromCharCode(...bytes.subarray(0, 4)) !== 'MThd'
      || view.getUint32(4, false) !== 6
      || view.getUint16(8, false) !== 1
      || view.getUint16(10, false) < 1
      || view.getUint16(12, false) === 0) {
    throw new Error('The downloaded file does not contain a valid format-1 MIDI header.');
  }
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  const actualSha256 = Array.from(new Uint8Array(digest), value => value.toString(16).padStart(2, '0')).join('');
  if (actualSha256 !== expectedSha256) throw new Error('The MIDI file SHA-256 does not match its receipt.');
  return { arrayBuffer, bytes, sha256: actualSha256, byteCount: bytes.byteLength, revisionId, revisionNumber };
}
