import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';
import { recordingBrowserLaunchOptions, installRecordingStartDiagnostics, waitForRecordingStart } from './browser/recording-start-diagnostics.mjs';
const deferred = () => { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; };

test('native diagnostics preserve constructors, arguments, original promises, values and errors', async () => {
  const resume = deferred(), media = deferred(), listeners = new Map(), request = new EventTarget();
  const expectedError = new Error('native rejection'), stream = { active: true, getTracks: () => [{ kind: 'audio', readyState: 'live', enabled: true, muted: false, getSettings: () => ({ sampleRate: 48000, channelCount: 1, deviceId: 'never-retain-device-identity' }) }] };
  let mediaArgs, sessionArgs;
  class NativeAudio extends EventTarget { constructor(options) { super(); this.options = options; this.state = 'suspended'; this.currentTime = 0; this.sampleRate = 48000; } resume() { return resume.promise; } close() { this.state = 'closed'; return Promise.resolve(); } }
  class NativeRecorder extends EventTarget { constructor(input, options) { super(); this.input = input; this.options = options; this.state = 'inactive'; this.mimeType = options.mimeType; } start() { this.state = 'recording'; return 'native-start-result'; } stop() { throw expectedError; } }
  class NativeStore { constructor() { this.name = 'sessions'; } add(...args) { sessionArgs = args; return request; } }
  const document = { activeElement: null, addEventListener: (name, handler) => listeners.set(name, handler) };
  const navigator = { userActivation: { isActive: true, hasBeenActive: true }, mediaDevices: { getUserMedia(...args) { mediaArgs = args; return media.promise; } } };
  const window = { AudioContext: NativeAudio, MediaRecorder: NativeRecorder, IDBObjectStore: NativeStore };
  vm.runInNewContext(`(${installRecordingStartDiagnostics.toString()})()`, { window, navigator, document, structuredClone, performance: { now: () => 17 } });
  const options = { latencyHint: 'interactive' }, audio = new window.AudioContext(options);
  assert.ok(audio instanceof NativeAudio); assert.equal(audio.options, options); assert.equal(audio.resume(), resume.promise);
  const constraints = { audio: true }, requested = navigator.mediaDevices.getUserMedia(constraints); assert.equal(requested, media.promise); assert.equal(mediaArgs[0], constraints);
  media.resolve(stream); resume.resolve(); await Promise.resolve(); await Promise.resolve();
  const recorder = new window.MediaRecorder(stream, { mimeType: 'audio/webm;codecs=opus' }); assert.ok(recorder instanceof NativeRecorder); assert.equal(recorder.input, stream); assert.equal(recorder.start(), 'native-start-result'); assert.throws(() => recorder.stop(), error => error === expectedError);
  const session = { id: 'synthetic-session', state: 'recording', baseRevisionId: 'synthetic-revision' }, store = new window.IDBObjectStore(); assert.equal(store.add(session), request); assert.equal(sessionArgs[0], session); request.dispatchEvent(new Event('success'));
  const button = { textContent: 'Record microphone' }; document.activeElement = button; listeners.get('click')({ target: { closest: () => button }, isTrusted: true });
  const snapshot = window.__serviceRoadRecordingDiagnostics();
  for (const type of ['record-activation', 'audio-context:constructed', 'audio-resume:requested', 'audio-resume:resolved', 'get-user-media:requested', 'get-user-media:resolved', 'recorder:constructed', 'recorder-start:returned', 'recorder-stop:threw', 'session-create:requested', 'session-create:resolved']) assert.ok(snapshot.events.some(event => event.type === type), type);
  assert.equal(snapshot.events.find(event => event.type === 'record-activation').trusted, true);
  assert.equal(JSON.stringify(snapshot).includes('never-retain-device-identity'), false, 'device identities are deliberately excluded');
  assert.equal(snapshot.recorders[0].state, 'recording'); assert.equal(snapshot.streams[0].tracks[0].sampleRate, 48000);
  assert.deepEqual(JSON.parse(JSON.stringify(snapshot.events.find(event => event.type === 'get-user-media:requested').constraints)), constraints);
});

test('recording fixture chooses full Chromium new headless while preserving explicit executable and native permission tests', async () => {
  assert.deepEqual(recordingBrowserLaunchOptions(), { headless: true, channel: 'chromium', args: ['--use-fake-device-for-media-stream'] });
  assert.deepEqual(recordingBrowserLaunchOptions('/explicit/chromium'), { headless: true, executablePath: '/explicit/chromium', args: ['--use-fake-device-for-media-stream'] });
  const browser = await readFile(new URL('./browser/recording-capture.mjs', import.meta.url), 'utf8');
  assert.match(browser, /browserLaunch = recordingBrowserLaunchOptions\(process\.env\.SERVICE_ROAD_CHROMIUM\)/);
  assert.match(browser, /chromium\.launch\(browserLaunch\)/);
  assert.match(browser, /context\.grantPermissions\(\['microphone'\]/);
  assert.match(browser, /Browser\.setPermission/); assert.match(browser, /setting: 'denied'/);
  assert.match(browser, /assert\.equal\(\(await sessions\(deniedPage\)\)\.length, 0\)/);
  assert.doesNotMatch(JSON.stringify(recordingBrowserLaunchOptions()), /fake-ui|autoplay-policy/);
  for (const key of ['browserChannel:', 'executablePath:', 'launchArgs:', 'microphonePermission', 'supportedConstraints', 'deviceReadError', 'recording-failure.png', 'recording-failure-state.json']) assert.ok(browser.includes(key), key);
  const workflow = await readFile(new URL('../../../.github/workflows/ci.yml', import.meta.url), 'utf8');
  assert.match(workflow, /frontend-build:[\s\S]*?timeout-minutes: 15/);
  const diagnostic = await readFile(new URL('../../../.github/workflows/browser-diagnostics.yml', import.meta.url), 'utf8');
  assert.match(diagnostic, /Verify offline browser fixtures[\s\S]*?timeout-minutes: 10/);
  assert.doesNotMatch(workflow, /test:browser:offline|playwright install/);
  assert.match(workflow, /CPU Image Package[\s\S]*?timeout-minutes: 20/);
});

test('native getUserMedia rejection retains its name and failed constraint without replacing its promise', async () => {
  const request = deferred(), nativeError = Object.assign(new Error('Not supported'), { name: 'NotSupportedError', constraint: 'audio' });
  const window = {}, navigator = { mediaDevices: { getUserMedia: () => request.promise } }, document = { addEventListener() {} };
  vm.runInNewContext(`(${installRecordingStartDiagnostics.toString()})()`, { window, navigator, document, structuredClone, performance: { now: () => 19 } });
  const result = navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false }, video: false }); assert.equal(result, request.promise);
  request.reject(nativeError); await assert.rejects(result, error => error === nativeError);
  const event = window.__serviceRoadRecordingDiagnostics().events.find(value => value.type === 'get-user-media:rejected');
  assert.equal(event.errorName, 'NotSupportedError'); assert.equal(event.constraint, 'audio'); assert.equal(event.error, 'Not supported');
});

test('recording start still requires its exact visible native-capture status and reports handled alerts immediately', async () => {
  function page() {
    const recording = deferred(), alert = deferred();
    return { recording, alert, page: {
      getByText(text, options) { assert.equal(text, 'Recording. Keep this tab open until you stop.'); assert.equal(options.exact, true); return { waitFor: () => recording.promise }; },
      getByRole(role) { assert.equal(role, 'alert'); return { first: () => ({ waitFor: () => alert.promise, textContent: async () => 'Microphone permission was denied.' }) }; }
    } };
  }
  const success = page(), started = waitForRecordingStart(success.page); success.recording.resolve(); await started;
  const failure = page(), rejected = waitForRecordingStart(failure.page); failure.alert.resolve(); await assert.rejects(rejected, /Recording start failed: Microphone permission was denied/);
  const timeout = page(), waiting = waitForRecordingStart(timeout.page), expected = new Error('original Playwright timeout'); timeout.recording.reject(expected); await assert.rejects(waiting, error => error === expected);
});
