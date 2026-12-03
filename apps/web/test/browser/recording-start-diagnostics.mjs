// Observation-only wrappers around native browser APIs. They return the exact
// original values/promises and never substitute microphone, audio or storage.
export function recordingBrowserLaunchOptions(executablePath) {
  // The supported full-browser new-headless channel retains Chrome's media
  // permission delegate. Keep native grant/deny tests; do not auto-accept UI.
  return { headless: true, ...(executablePath ? { executablePath } : { channel: 'chromium' }), args: ['--use-fake-device-for-media-stream'] };
}

export function installRecordingStartDiagnostics() {
  const events = [], contexts = [], streams = [], recorders = [];
  let dropped = 0;
  const errorText = error => String(error?.message ?? error).slice(0, 2000);
  const errorInfo = error => ({ error: errorText(error), errorName: String(error?.name ?? 'Error'), constraint: error?.constraint ?? null });
  const record = (type, details = {}) => { if (events.length < 300) events.push({ type, atMs: performance.now(), ...details }); else dropped++; };
  const activation = () => ({ active: navigator.userActivation?.isActive ?? null, previouslyActive: navigator.userActivation?.hasBeenActive ?? null });
  const trackInfo = track => { const value = track.getSettings(); return { kind: track.kind, state: track.readyState, enabled: track.enabled, muted: track.muted, sampleRate: value.sampleRate, channelCount: value.channelCount, latency: value.latency }; };
  const observeMethod = (object, name, type) => {
    const original = object[name];
    if (typeof original !== 'function') return;
    object[name] = function (...args) {
      record(`${type}:requested`, { state: this.state ?? null, activation: activation() });
      try {
        const result = Reflect.apply(original, this, args);
        if (result && typeof result.then === 'function') result.then(() => record(`${type}:resolved`, { state: this.state ?? null }), error => record(`${type}:rejected`, { error: errorText(error), state: this.state ?? null }));
        else record(`${type}:returned`, { state: this.state ?? null });
        return result;
      } catch (error) { record(`${type}:threw`, { error: errorText(error) }); throw error; }
    };
  };
  document.addEventListener('click', event => {
    const button = event.target?.closest?.('button');
    if (button?.textContent?.trim() === 'Record microphone') record('record-activation', { trusted: event.isTrusted, activation: activation(), focused: document.activeElement === button });
  }, true);
  if (typeof window.AudioContext === 'function') {
    const Native = window.AudioContext;
    window.AudioContext = new Proxy(Native, { construct(target, args, newTarget) {
      try {
        const context = Reflect.construct(target, args, newTarget); contexts.push(context);
        record('audio-context:constructed', { state: context.state, sampleRate: context.sampleRate, activation: activation() });
        context.addEventListener('statechange', () => record('audio-context:statechange', { state: context.state }));
        observeMethod(context, 'resume', 'audio-resume'); observeMethod(context, 'close', 'audio-close');
        return context;
      } catch (error) { record('audio-context:constructor-threw', { error: errorText(error) }); throw error; }
    } });
  }
  if (navigator.mediaDevices?.getUserMedia) {
    const native = navigator.mediaDevices.getUserMedia;
    navigator.mediaDevices.getUserMedia = function (...args) {
      let constraints;
      try { constraints = structuredClone(args[0]); } catch (error) { constraints = { diagnosticReadError: errorText(error) }; }
      record('get-user-media:requested', { activation: activation(), constraints });
      try {
        const result = Reflect.apply(native, this, args);
        result.then(stream => { streams.push(stream); record('get-user-media:resolved', { tracks: stream.getTracks().map(trackInfo) }); }, error => record('get-user-media:rejected', errorInfo(error)));
        return result;
      } catch (error) { record('get-user-media:threw', errorInfo(error)); throw error; }
    };
  }
  if (typeof window.MediaRecorder === 'function') {
    const Native = window.MediaRecorder;
    window.MediaRecorder = new Proxy(Native, { construct(target, args, newTarget) {
      try {
        const recorder = Reflect.construct(target, args, newTarget); recorders.push(recorder);
        record('recorder:constructed', { state: recorder.state, mimeType: recorder.mimeType });
        observeMethod(recorder, 'start', 'recorder-start'); observeMethod(recorder, 'stop', 'recorder-stop');
        recorder.addEventListener('dataavailable', event => record('recorder:chunk', { bytes: event.data?.size ?? 0 }));
        recorder.addEventListener('error', event => record('recorder:error', { error: errorText(event.error ?? event) }));
        return recorder;
      } catch (error) { record('recorder:constructor-threw', { error: errorText(error) }); throw error; }
    } });
  }
  if (window.IDBObjectStore?.prototype?.add) {
    const native = window.IDBObjectStore.prototype.add;
    window.IDBObjectStore.prototype.add = function (...args) {
      const session = this.name === 'sessions', value = args[0];
      if (session) record('session-create:requested', { id: value?.id, state: value?.state, baseRevisionId: value?.baseRevisionId });
      try {
        const result = Reflect.apply(native, this, args);
        if (session) { result.addEventListener('success', () => record('session-create:resolved')); result.addEventListener('error', () => record('session-create:rejected', { error: errorText(result.error) })); }
        return result;
      } catch (error) { if (session) record('session-create:threw', { error: errorText(error) }); throw error; }
    };
  }
  window.__serviceRoadRecordingDiagnostics = () => ({ events: [...events], dropped, activation: activation(), contexts: contexts.map(context => ({ state: context.state, currentTime: context.currentTime, sampleRate: context.sampleRate })), streams: streams.map(stream => ({ active: stream.active, tracks: stream.getTracks().map(trackInfo) })), recorders: recorders.map(recorder => ({ state: recorder.state, mimeType: recorder.mimeType })) });
}

export async function waitForRecordingStart(page) {
  const recording = page.getByText('Recording. Keep this tab open until you stop.', { exact: true });
  const alert = page.getByRole('alert').first();
  await Promise.race([
    recording.waitFor(),
    alert.waitFor().then(async () => { throw new Error(`Recording start failed: ${await alert.textContent()}`); })
  ]);
}
