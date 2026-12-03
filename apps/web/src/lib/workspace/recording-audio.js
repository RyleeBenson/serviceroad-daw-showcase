// Count-in ticks use the Web Audio clock. MediaRecorder starts after that clock's
// deadline, on the JS thread: this is a cue, not sample-accurate timeline capture.
/** @typedef {{bpm:number,numerator:number,denominator:number}} RecordingTempo */
/** @param {unknown} value @returns {RecordingTempo|null} */
export function recordingTempo(value) {
  const item = /** @type {RecordingTempo|null} */ (value);
  return item && Number.isFinite(item.bpm) && item.bpm >= 20 && item.bpm <= 400
    && Number.isSafeInteger(item.numerator) && item.numerator >= 1 && item.numerator <= 32
    && [1, 2, 4, 8, 16, 32].includes(item.denominator)
    ? { bpm: item.bpm, numerator: item.numerator, denominator: item.denominator } : null;
}
/** Opening tempo only; no inference from filenames, reference BPM or prose.
 * @param {unknown} document @returns {RecordingTempo|null} */
export function recordingTempoFromPlan(document) {
  const plan = /** @type {{composition?:any,arrangement?:any}|null} */ (document);
  const score = plan?.composition;
  if (score) {
    if (score.schemaVersion === 3) {
      const tempo = score.tempoMap?.find((/** @type {any} */ item) => item.atBeat?.n === 0);
      const meter = score.meterMap?.find((/** @type {any} */ item) => item.atBeat?.n === 0);
      return recordingTempo({ bpm: tempo?.bpm, numerator: meter?.numerator, denominator: meter?.denominator });
    }
    const tempo = score.tempoMap?.find((/** @type {any} */ item) => item.bar === 1);
    return recordingTempo({ bpm: tempo?.bpm, numerator: score.meter?.numerator, denominator: score.meter?.denominator });
  }
  const grid = plan?.arrangement?.grid;
  const tempo = grid?.tempoMap?.find((/** @type {any} */ item) => item.tick === 0);
  const meter = grid?.meterMap?.find((/** @type {any} */ item) => item.tick === 0);
  return recordingTempo({ bpm: tempo?.bpm, numerator: meter?.numerator, denominator: meter?.denominator });
}
/** @param {{bars:number,tempo:RecordingTempo|null}} value */
export function countInPlan({ bars, tempo }) {
  if (![0, 1, 2].includes(bars)) throw new Error('Choose no count-in, one bar or two bars.');
  if (!bars) return { ticks: 0, secondsPerTick: 0, durationSeconds: 0 };
  const valid = recordingTempo(tempo);
  if (!valid) throw new Error('Set a count-in tempo (20–400 quarter-note BPM) and meter first.');
  const ticks = bars * valid.numerator, secondsPerTick = 60 / valid.bpm * 4 / valid.denominator;
  if (ticks * secondsPerTick > 60) throw new Error('This count-in exceeds one minute. Choose a shorter count-in or faster tempo.');
  return { ticks, secondsPerTick, durationSeconds: ticks * secondsPerTick };
}
/** @param {{Context?:typeof AudioContext,onLevel?:(value:{peak:number,rms:number})=>void,schedule?:typeof setTimeout,unschedule?:typeof clearTimeout}} [options] */
export function createRecordingAudio({ Context = globalThis.AudioContext, onLevel = () => {}, schedule = setTimeout, unschedule = clearTimeout } = {}) {
  if (!Context) throw new Error('Count-in and software monitoring require Web Audio in this browser.');
  const context = new Context({ latencyHint: 'interactive' });
  // Called synchronously in the Record gesture, before the permission wait.
  const resumed = context.resume().then(() => null, cause => cause ?? new Error('Browser audio could not start.'));
  /** @type {Set<(reason:DOMException)=>void>} */ const pendingResume = new Set();
  /** @type {AudioNode[]} */ const nodes = [];
  /** @type {OscillatorNode[]} */ const ticks = [];
  /** @type {ReturnType<typeof setTimeout>|null} */ let meterTimer = null;
  /** @type {ReturnType<typeof setTimeout>|null} */ let waitTimer = null;
  /** @type {GainNode|null} */ let monitorGain = null;
  /** @type {((reason:Error)=>void)|null} */ let rejectWait = null;
  let closed = false;
  /** @type {{enabled:boolean,gain:number}|null} */ let desiredMonitoring=null;
  function close() {
    if (closed) return;
    closed = true;
    for (const reject of pendingResume) reject(new DOMException('Recording preparation cancelled.', 'AbortError'));
    pendingResume.clear();
    if (meterTimer !== null) unschedule(meterTimer);
    if (waitTimer !== null) unschedule(waitTimer);
    for (const tick of ticks) { try { tick.stop(); } catch {} }
    for (const node of nodes) { try { node.disconnect(); } catch {} }
    rejectWait?.(new DOMException('Recording preparation cancelled.', 'AbortError')); rejectWait = null;
    if (context.state !== 'closed') void context.close().catch(() => {});
    onLevel({ peak: 0, rms: 0 });
  }
  return {
    close,
    /** @param {boolean} enabled @param {number} [gain] */
    setMonitoring(enabled, gain = 0.5) {
      if (!Number.isFinite(gain) || gain < 0 || gain > 1) throw new Error('Monitor level must be between zero and one.');
      desiredMonitoring={enabled,gain};
      if (monitorGain && !closed) monitorGain.gain.setTargetAtTime(enabled ? gain : 0, context.currentTime, 0.01);
    },
    /** @param {MediaStream} stream @param {{bars:number,tempo:RecordingTempo|null,monitoring?:boolean,monitorLevel?:number,signal:AbortSignal,isCurrent?:()=>boolean,onBeat?:(beat:number,total:number)=>void}} options */
    async prepare(stream, { bars, tempo, monitoring = false, monitorLevel = 0.5, signal, isCurrent = () => true, onBeat = () => {} }) {
      const plan = countInPlan({ bars, tempo });
      if (closed || signal.aborted || !isCurrent()) throw new DOMException('Recording preparation cancelled.', 'AbortError');
      // Cancellation must own the initial resume wait too. Some native contexts
      // leave resume pending after close; that must not strand the Record button.
      signal.addEventListener('abort', close, { once: true });
      const resumedError = await new Promise((resolve, reject) => {
        pendingResume.add(reject);
        resumed.then(value => { pendingResume.delete(reject); resolve(value); });
        if (closed || signal.aborted) { pendingResume.delete(reject); reject(new DOMException('Recording preparation cancelled.', 'AbortError')); }
      });
      if (resumedError) throw resumedError;
      if (closed || signal.aborted || !isCurrent()) throw new DOMException('Recording preparation cancelled.', 'AbortError');
      if (context.state !== 'running') throw new Error('Browser audio is suspended. Press Record again to restart the count-in.');
      const source = context.createMediaStreamSource(stream), analyser = context.createAnalyser();
      analyser.fftSize = 2048;
      const monitor=desiredMonitoring??{enabled:monitoring,gain:monitorLevel};
      if(!Number.isFinite(monitor.gain)||monitor.gain<0||monitor.gain>1)throw new Error('Monitor level must be between zero and one.');
      monitorGain = context.createGain(); monitorGain.gain.value = monitor.enabled ? monitor.gain : 0;
      // The recorder always receives the untouched input stream, never this mix.
      const silent = context.createGain(); silent.gain.value = 0;
      source.connect(analyser); analyser.connect(silent); silent.connect(context.destination);
      source.connect(monitorGain); monitorGain.connect(context.destination);
      nodes.push(source, analyser, silent, monitorGain);
      const samples = new Float32Array(analyser.fftSize);
      const meter = () => {
        if (closed || signal.aborted) return;
        analyser.getFloatTimeDomainData(samples);
        let peak = 0, energy = 0;
        for (const sample of samples) { peak = Math.max(peak, Math.abs(sample)); energy += sample * sample; }
        onLevel({ peak, rms: Math.sqrt(energy / samples.length) });
        meterTimer = schedule(meter, 50);
      };
      meter();
      if (!plan.ticks) return;
      const startAt = context.currentTime + 0.08, endAt = startAt + plan.durationSeconds;
      for (let index = 0; index < plan.ticks; index++) {
        const at = startAt + index * plan.secondsPerTick, oscillator = context.createOscillator(), gain = context.createGain();
        const accent = index % /** @type {RecordingTempo} */ (tempo).numerator === 0;
        oscillator.frequency.value = accent ? 1200 : 800;
        gain.gain.setValueAtTime(0, at); gain.gain.linearRampToValueAtTime(accent ? 0.13 : 0.08, at + 0.003);
        gain.gain.exponentialRampToValueAtTime(0.0001, at + Math.min(0.045, plan.secondsPerTick * 0.6));
        oscillator.connect(gain); gain.connect(context.destination);
        nodes.push(oscillator, gain); ticks.push(oscillator);
        oscillator.start(at); oscillator.stop(at + Math.min(0.05, plan.secondsPerTick * 0.7));
      }
      await new Promise((resolve, reject) => {
        rejectWait = reject;
        const poll = () => {
          if (closed || signal.aborted || !isCurrent()) { reject(new DOMException('Recording preparation cancelled.', 'AbortError')); return; }
          if (context.state !== 'running') { reject(new Error('Browser audio was interrupted during count-in. Start a new recording when ready.')); return; }
          const elapsed = context.currentTime - startAt;
          if (context.currentTime >= endAt) { rejectWait = null; resolve(undefined); return; }
          onBeat(Math.max(1, Math.min(plan.ticks, Math.floor(elapsed / plan.secondsPerTick) + 1)), plan.ticks);
          waitTimer = schedule(poll, 15);
        };
        poll();
      });
    }
  };
}
