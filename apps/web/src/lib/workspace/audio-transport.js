// One audible owner per tab. Leases fence asynchronous playback, and an active
// capture owns the output until its own cleanup releases it. This is not a
// cross-tab/device lock or a sample-accurate recording/playback timeline.
/** @typedef {{source:string,kind:'playback'|'capture',stop:()=>void,media:HTMLMediaElement|null,token:number}} Owner */
/** @typedef {{isCurrent:()=>boolean,release:()=>void}} AudioTransportLease */
/** @param {{announce?:(source:string)=>void,pauseMedia?:(except:HTMLMediaElement|null)=>void}} [options] */
export function createAudioTransport({ announce = () => {}, pauseMedia = () => {} } = {}) {
  /** @type {Owner|null} */ let owner = null;
  let serial = 0;
  return {
    /** @param {string} source @param {{kind?:'playback'|'capture',stop?:()=>void,media?:HTMLMediaElement|null}} [options] @returns {AudioTransportLease|null} */
    claim(source, { kind = 'playback', stop = () => {}, media = null } = {}) {
      if (owner?.kind === 'capture' && owner.source !== source) return null;
      // An owner can renew its lease without invoking its own cancellation.
      const previous = owner;
      const next = { source, kind, stop, media, token: ++serial };
      owner = next;
      if (previous && previous.source !== source) previous.stop();
      // Cleanup or a listener may itself change the owner. Never override it.
      if (owner === next) { pauseMedia(media); announce(source); }
      return { isCurrent: () => owner === next, release: () => { if (owner === next) owner = null; } };
    },
    /** @param {string} source */
    pauseFrom(source) {
      if (!owner || owner.source === source) return;
      const previous = owner; owner = null; previous.stop();
    },
    /** @param {HTMLMediaElement} media */
    ownsMedia(media) { return owner?.media === media; },
    /** @param {HTMLMediaElement} media */
    releaseMedia(media) { if (owner?.media === media) owner = null; },
    get current() { return owner ? { source: owner.source, kind: owner.kind } : null; }
  };
}
/** @type {ReturnType<typeof createAudioTransport>|null} */ let browserTransport = null;
export function getAudioTransport() {
  if (browserTransport) return browserTransport;
  if (typeof window === 'undefined') throw new Error('Audio transport requires a browser.');
  let announcing = false, mediaSerial = 0;
  const transport = createAudioTransport({
    announce(source) {
      announcing = true;
      try { window.dispatchEvent(new CustomEvent('service-road:pause-audio', { detail: { source } })); }
      finally { announcing = false; }
    },
    pauseMedia(except) { for (const player of document.querySelectorAll('audio,video')) if (player !== except) /** @type {HTMLMediaElement} */ (player).pause(); }
  });
  // Native controls and ordinary source/Take previews join the same transport.
  // Their `play` event is observed before component handlers run.
  document.addEventListener('play', event => {
    const media = event.target;
    if (!(media instanceof HTMLMediaElement) || media.paused || media.ended || transport.ownsMedia(media)) return;
    const lease = transport.claim(`media-${++mediaSerial}`, { media, stop: () => media.pause() });
    if (!lease?.isCurrent()) media.pause();
  }, true);
  const release = (/** @type {Event} */ event) => {
    const media = event.target;
    // Ignore an old queued pause if this same element has since resumed.
    if (media instanceof HTMLMediaElement && (media.paused || media.ended)) transport.releaseMedia(media);
  };
  document.addEventListener('pause', event => {
    if(transport.current?.source.startsWith('media-')&&event.target instanceof HTMLMediaElement&&!event.target.ended)release(event);
  }, true);
  document.addEventListener('ended', event => {
    const media=event.target,source=transport.current?.source;
    if(!(media instanceof HTMLMediaElement)||!media.ended||!source?.startsWith('media-'))return;
    // Give a component's genuine-ended loop handler one synchronous chance to
    // reserve its restart, then release only the unchanged native owner.
    queueMicrotask(()=>{if(media.ended&&transport.current?.source===source)transport.releaseMedia(media);});
  }, true);
  window.addEventListener('service-road:pause-audio', event => {
    if (!announcing) transport.pauseFrom(/** @type {CustomEvent<{source:string}>} */ (event).detail?.source ?? 'external');
  });
  browserTransport = transport;
  return transport;
}
export const capturePlaybackMessage = 'Stop or cancel the recording before playing other audio.';

/** ABCJS pause() stops scheduled sound synchronously but leaves isStarted true.
 * Reset its controller state so the next play() is a start, without
 * calling play() to pause (that waits for AudioContext.resume()).
 * @param {{pause:()=>void,isStarted?:boolean}} controller */
export function pauseSketchController(controller) {
  controller.pause();
  controller.isStarted = false;
}
