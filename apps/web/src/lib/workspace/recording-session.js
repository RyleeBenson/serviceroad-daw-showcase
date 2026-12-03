// Recovery keeps the original encoded chunks. Chunk delivery times are observations,
// never inferred note onsets or an assertion of measured input latency.
const MAX_BYTES = 256 * 1024 * 1024;
const MAX_CHUNKS = 1200;
/** @typedef {{schemaVersion:number,id:string,songId:string,baseRevisionId:string,label:string,state:string,createdAt:string,mimeType:string,chunkCount:number,byteCount:number,completeCapture?:boolean,[key:string]:unknown}} CaptureSession */
/** @typedef {{sessionId:string,sequence:number,blob:Blob,sha256:string,byteCount:number,observedAtMs:number,timecodeMs:number|null}} CaptureChunk */
/** @typedef {{session:CaptureSession,chunks:CaptureChunk[]}} CaptureRecord */
/** @typedef {{endedAt?:string,failure?:string,sourceAssetId?:string,manifestAssetId?:string,encodedSha256?:string}} CaptureReceipt */
/** @param {unknown} value */
const uuid = value => typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
/** @param {unknown} error */
const message = error => error instanceof Error ? error.message : String(error);
/** @param {Blob} blob */
export async function recordingHash(blob) { return [...new Uint8Array(await crypto.subtle.digest('SHA-256', await blob.arrayBuffer()))].map(x => x.toString(16).padStart(2, '0')).join(''); }
/** @template T @param {IDBRequest<T>} request @returns {Promise<T>} */
const requestValue = request => new Promise((resolve, reject) => { request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error); });
/** @param {IDBTransaction} tx @returns {Promise<void>} */
const transactionDone = tx => new Promise((resolve, reject) => { tx.oncomplete = () => resolve(); tx.onabort = tx.onerror = () => reject(tx.error ?? new Error('Recording storage transaction failed.')); });

export function createRecordingStore(database = globalThis.indexedDB) {
  /** @type {Promise<IDBDatabase>|null} */
  let connection = null;
  async function open() {
    if (!database) throw new Error('Recoverable recording storage is unavailable in this browser. You can still upload audio.');
    if (!connection) connection = new Promise((resolve, reject) => {
      const request = database.open('service-road-recordings-v1', 1);
      request.onupgradeneeded = () => { request.result.createObjectStore('sessions', { keyPath: 'id' }); request.result.createObjectStore('chunks', { keyPath: ['sessionId', 'sequence'] }); };
      request.onsuccess = () => { request.result.onversionchange = () => { request.result.close(); connection = null; }; resolve(request.result); };
      request.onerror = () => { connection = null; reject(request.error); };
      request.onblocked = () => { connection = null; reject(new Error('Close the other recording tab before opening this recording store.')); };
    });
    return connection;
  }
  return {
    /** @param {CaptureSession} session */
    async create(session) {
      const db = await open(), tx = db.transaction('sessions', 'readwrite'), done = transactionDone(tx);
      tx.objectStore('sessions').add(structuredClone(session)); await done; return session;
    },
    /** @param {string} id @returns {Promise<CaptureRecord|null>} */
    async read(id) {
      const db = await open(), tx = db.transaction(['sessions', 'chunks'], 'readonly'), done = transactionDone(tx);
      const sessionPromise = requestValue(tx.objectStore('sessions').get(id));
      const chunkPromise = requestValue(tx.objectStore('chunks').getAll(IDBKeyRange.bound([id, 0], [id, MAX_CHUNKS])));
      const [session, chunks] = await Promise.all([sessionPromise, chunkPromise, done]);
      return session ? { session, chunks } : null;
    },
    /** @param {string} songId @returns {Promise<CaptureSession[]>} */
    async list(songId) {
      const db = await open(), tx = db.transaction('sessions', 'readonly'), done = transactionDone(tx);
      /** @type {[CaptureSession[],void]} */
      const [sessions] = await Promise.all([requestValue(tx.objectStore('sessions').getAll()), done]);
      return sessions.filter(row => row.songId.toLowerCase() === songId.toLowerCase()).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    },
    /** @param {string} id @returns {Promise<CaptureSession>} */
    async recoverSnapshot(id) {
      const db = await open(), tx = db.transaction(['sessions', 'chunks'], 'readwrite'), done = transactionDone(tx); done.catch(() => {});
      try {
        const sessions = tx.objectStore('sessions'), chunks = tx.objectStore('chunks');
        const [original, retained] = await Promise.all([requestValue(sessions.get(id)), requestValue(chunks.getAll(IDBKeyRange.bound([id, 0], [id, MAX_CHUNKS])))]);
        if (!original || !retained.length || retained.length !== original.chunkCount) throw new Error('There are no retained chunks to recover.');
        const recoveryId = crypto.randomUUID();
        const snapshot = { ...original, id: recoveryId, recoveredFromSessionId: id, state: 'interrupted', completeCapture: false, createdAt: new Date().toISOString(), failure: 'Snapshot of retained material; the original session may still be recording in another tab.' };
        delete snapshot.sourceAssetId; delete snapshot.manifestAssetId; delete snapshot.encodedSha256;
        sessions.add(snapshot); retained.forEach((/** @type {CaptureChunk} */ chunk) => chunks.add({ ...chunk, sessionId: recoveryId })); await done; return snapshot;
      } catch (error) { try { tx.abort(); } catch {} throw error; }
    },
    /** @param {string} id @param {number} sequence @param {Blob} blob @param {{observedAtMs:number,timecodeMs:number|null}} observation */
    async append(id, sequence, blob, observation) {
      const sha256 = await recordingHash(blob), db = await open(), tx = db.transaction(['sessions', 'chunks'], 'readwrite'), done = transactionDone(tx);
      // Observe all transaction failures, including a conflict found during readback.
      done.catch(() => {});
      try {
        const sessions = tx.objectStore('sessions'), session = await requestValue(sessions.get(id));
        if (!session || session.state !== 'recording' || sequence !== session.chunkCount || sequence >= MAX_CHUNKS || session.byteCount + blob.size > MAX_BYTES) throw new Error('The recording stopped at its storage or ordering limit; saved chunks remain available.');
        tx.objectStore('chunks').add({ sessionId: id, sequence, blob, sha256, byteCount: blob.size, ...observation });
        sessions.put({ ...session, chunkCount: sequence + 1, byteCount: session.byteCount + blob.size }); await done;
      } catch (error) { try { tx.abort(); } catch {} throw error; }
    },
    /** @param {string} id @param {string} state @param {CaptureReceipt} details */
    async settle(id, state, details = {}) {
      const db = await open(), tx = db.transaction('sessions', 'readwrite'), done = transactionDone(tx); done.catch(() => {});
      try {
        const records = tx.objectStore('sessions'), session = await requestValue(records.get(id));
        if (!session) throw new Error('This recording session is unavailable.');
        if (!['stopped', 'interrupted', 'saved'].includes(state) || state === 'saved' && (!details.sourceAssetId || session.state === 'recording') || session.state === 'saved' && state !== 'saved') throw new Error('Invalid recording lifecycle transition.');
        // Capture identity, target and original timing cannot be replaced by receipts.
        const allowed = ['endedAt', 'failure', 'sourceAssetId', 'manifestAssetId', 'encodedSha256'];
        if (Object.keys(details).some(key => !allowed.includes(key))) throw new Error('Unsupported recording settlement field.');
        const completeCapture = state === 'saved' ? session.completeCapture === true || session.state === 'stopped' : state === 'stopped';
        records.put({ ...session, ...details, state, completeCapture }); await done;
      } catch (error) { try { tx.abort(); } catch {} throw error; }
    }
  };
}

/** @param {CaptureRecord} record */
export async function assembleRecording(record) {
  if (!record?.session || !Array.isArray(record.chunks)) throw new Error('The saved recording is unavailable.');
  const { session, chunks } = record;
  if (!chunks.length || chunks.length !== session.chunkCount || chunks.length > MAX_CHUNKS) throw new Error('The recording has no complete retained chunk sequence.');
  let bytes = 0;
  for (let i = 0; i < chunks.length; i++) {
    const chunk = chunks[i];
    if (chunk.sessionId !== session.id || chunk.sequence !== i || chunk.byteCount !== chunk.blob.size || await recordingHash(chunk.blob) !== chunk.sha256) throw new Error('A retained recording chunk failed its identity or checksum check.');
    bytes += chunk.byteCount;
  }
  if (bytes !== session.byteCount || bytes > MAX_BYTES) throw new Error('The recording byte count differs from its saved manifest.');
  const blob = new Blob(chunks.map(chunk => chunk.blob), { type: session.mimeType });
  const extension = session.mimeType.startsWith('audio/mp4') ? 'm4a' : session.mimeType.startsWith('audio/ogg') ? 'ogg' : 'webm';
  return { blob, sha256: await recordingHash(blob), fileName: `recording-${session.id}.${extension}`, complete: session.completeCapture === true || session.state === 'stopped', observations: chunks.map(({ blob: _blob, ...item }) => item) };
}

export function recordingCapability({ navigator = globalThis.navigator, Recorder = globalThis.MediaRecorder, database = globalThis.indexedDB } = {}) {
  if (!navigator?.mediaDevices?.getUserMedia) return { available: false, reason: 'Microphone recording is unavailable here. Upload a recording or continue editing notes.' };
  if (!Recorder || !database) return { available: false, reason: 'This browser cannot retain recoverable recordings. Upload audio to this Song instead.' };
  const mimeType = ['audio/webm;codecs=opus', 'audio/mp4', 'audio/ogg;codecs=opus'].find(type => Recorder.isTypeSupported(type));
  return mimeType ? { available: true, mimeType } : { available: false, reason: 'This browser has no supported recording format. Audio upload remains available.' };
}

/** @param {{store:ReturnType<typeof createRecordingStore>,getUserMedia?:(constraints:MediaStreamConstraints)=>Promise<MediaStream>,Recorder?:typeof MediaRecorder,now?:()=>number,timestamp?:()=>string,onState?:(state:{state:string,sessionId?:string,failure?:string|null})=>void,schedule?:typeof setTimeout,unschedule?:typeof clearTimeout,prepareInput?:(stream:MediaStream,options:{signal:AbortSignal,isCurrent:()=>boolean})=>Promise<void>,releaseInput?:()=>void}} options */
export function createRecordingController({ store, getUserMedia = constraints => navigator.mediaDevices.getUserMedia(constraints), Recorder = globalThis.MediaRecorder, now = () => performance.now(), timestamp = () => new Date().toISOString(), onState = _state => {}, schedule = setTimeout, unschedule = clearTimeout, prepareInput = async () => {}, releaseInput = () => {} }) {
  /** @type {MediaRecorder|null} */ let recorder = null;
  /** @type {MediaStream|null} */ let stream = null;
  /** @type {CaptureSession|null} */ let session = null;
  /** @type {Promise<void>} */ let queue = Promise.resolve();
  /** @type {Promise<void>|null} */ let stopPromise = null;
  /** @type {(()=>void)|null} */ let resolveStop = null;
  /** @type {ReturnType<typeof setTimeout>|null} */ let timer = null;
  /** @type {string|null} */ let failure = null;
  const preparation = new AbortController();
  let starting = false, stopping = false, interrupted = false, cancelled = false, settling = false, nextSequence = 0;
  const release = () => { releaseInput(); stream?.getTracks().forEach(track => track.stop()); stream = null; if (timer !== null) unschedule(timer); timer = null; };
  /** @param {string|null} reason */
  async function stop(reason = null) {
    cancelled = true;
    preparation.abort();
    if (!session || !stopPromise) { release(); onState({ state: 'cancelled' }); return; }
    if (reason) { interrupted = true; failure = reason; }
    if (!stopping) {
      stopping = true;
      try { if (recorder && recorder.state !== 'inactive') recorder.stop(); else await settle(); }
      catch (error) { interrupted = true; failure = message(error); await settle(); }
      finally { release(); }
    }
    return stopPromise;
  }
  async function settle() {
    if (!session || settling) return;
    settling = true;
    await queue.catch(() => {});
    try { await store.settle(session.id, interrupted ? 'interrupted' : 'stopped', { endedAt: timestamp(), ...(failure ? { failure } : {}) }); onState({ state: interrupted ? 'interrupted' : 'stopped', sessionId: session.id, failure }); }
    catch (error) { onState({ state: 'storage_failed', sessionId: session.id, failure: message(error) }); }
    finally { release(); resolveStop?.(); }
  }
  return {
    /** @param {{songId:string,baseRevisionId:string,mimeType:string,label?:string,isCurrent?:()=>boolean}} input */
    async start({ songId, baseRevisionId, mimeType, label = 'Recording', isCurrent = () => true }) {
      if (starting || session || recorder) throw new Error('Stop this recording before starting another.');
      if (!uuid(songId) || !uuid(baseRevisionId) || !['audio/webm;codecs=opus', 'audio/mp4', 'audio/ogg;codecs=opus'].includes(mimeType)) throw new Error('Choose a saved Song and supported recording format first.');
      starting = true;
      onState({ state: 'requesting_permission' });
      try {
        stream = await getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false }, video: false });
        if (cancelled || !isCurrent()) { release(); throw new Error('Recording was cancelled or the selected Song changed while microphone permission was pending.'); }
        const track = stream.getAudioTracks()[0]; if (!track) throw new Error('No audio input track is available.');
        track.addEventListener?.('ended', () => { void stop('The audio input disconnected.'); }, { once: true });
        await prepareInput(stream, { signal: preparation.signal, isCurrent: () => !cancelled && isCurrent() });
        if (cancelled || !isCurrent()) throw new DOMException('Recording preparation cancelled.', 'AbortError');
        const settings = /** @type {MediaTrackSettings & {latency?:number}} */ (track.getSettings?.() ?? {});
        recorder = new Recorder(stream, { mimeType });
        const actualMimeType = recorder.mimeType || mimeType;
        if (!/^audio\/(webm|mp4|ogg)(;|$)/.test(actualMimeType)) throw new Error('The recorder selected an unsupported output format.');
        session = { schemaVersion: 1, id: crypto.randomUUID(), songId, baseRevisionId, label: String(label).slice(0, 120), state: 'recording', createdAt: timestamp(), clockOriginMs: now(), clock: 'performance_now_observation_only', mimeType, chunkCount: 0, byteCount: 0, input: { sampleRateHz: settings.sampleRate ?? null, channels: settings.channelCount ?? null, reportedLatencySeconds: settings.latency ?? null, measuredLatencySeconds: null, echoCancellation: settings.echoCancellation ?? null, noiseSuppression: settings.noiseSuppression ?? null, autoGainControl: settings.autoGainControl ?? null }, placement: 'source_only_not_timeline_aligned', dropoutMeasurement: 'unqualified' };
        session.mimeType = actualMimeType;
        await store.create(session);
        if (cancelled || !isCurrent()) { await store.settle(session.id, 'interrupted', { failure: 'Song changed before capture started.', endedAt: timestamp() }); release(); throw new Error('The Song changed before recording started.'); }
        stopPromise = new Promise(resolve => { resolveStop = resolve; });
        recorder.ondataavailable = event => {
          if (!event.data?.size) return;
          const sequence = nextSequence++, observedAtMs = now(), timecodeMs = Number.isFinite(event.timecode) ? event.timecode : null;
          const sessionId = /** @type {CaptureSession} */ (session).id;
          queue = queue.then(() => store.append(sessionId, sequence, event.data, { observedAtMs, timecodeMs })).catch(error => { interrupted = true; failure = message(error); void stop(failure); });
        };
        recorder.onerror = event => { interrupted = true; failure = /** @type {Event & {error?:Error}} */ (event).error?.message ?? 'Recording encoder failed.'; void stop(failure); };
        recorder.onstop = () => { void settle(); };
        recorder.start(1000);
        timer = schedule(() => { void stop('The recording reached its ten-minute capture bound.'); }, 600000);
        onState({ state: 'recording', sessionId: session.id }); return structuredClone(session);
      } catch (error) { release(); if (session) await store.settle(session.id, 'interrupted', { failure: message(error), endedAt: timestamp() }).catch(() => {}); onState({ state: cancelled && !session ? 'cancelled' : 'failed', ...(cancelled && !session ? {} : { failure: message(error) }) }); if (cancelled && !session) throw new DOMException('Recording preparation cancelled.', 'AbortError'); throw error; }
      finally { starting = false; }
    },
    stop,
    /** @param {string} [reason] */
    interrupt: reason => stop(reason ?? 'Recording view closed before a complete stop acknowledgement.')
  };
}
