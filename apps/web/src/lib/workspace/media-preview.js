import {getAudioTransport,capturePlaybackMessage} from './audio-transport.js';

/** Cancellable metadata wait captures the exact element, never a later binding.
 * @param {HTMLMediaElement} media @param {AbortSignal} signal */
export function waitForMediaMetadata(media,signal){
  if(signal.aborted)return Promise.reject(new DOMException('Playback cancelled.','AbortError'));
  if(media.readyState>=1)return Promise.resolve();
  return new Promise((resolve,reject)=>{
    const cleanup=()=>{media.removeEventListener('loadedmetadata',loaded);media.removeEventListener('error',failed);signal.removeEventListener('abort',cancelled);clearTimeout(timer);};
    const loaded=()=>{cleanup();resolve(undefined);};
    const failed=()=>{cleanup();reject(new Error('The audio metadata could not be loaded.'));};
    const cancelled=()=>{cleanup();reject(new DOMException('Playback cancelled.','AbortError'));};
    const timer=setTimeout(()=>{cleanup();reject(new Error('Audio metadata timed out. Press Play to try again.'));},20000);
    media.addEventListener('loadedmetadata',loaded,{once:true});media.addEventListener('error',failed,{once:true});signal.addEventListener('abort',cancelled,{once:true});
  });
}
/** @param {string} source @param {()=>ReturnType<typeof getAudioTransport>} [transport] */
export function createMediaPreviewController(source,transport=getAudioTransport){
  /** @type {{lease:import('./audio-transport.js').AudioTransportLease,media:HTMLMediaElement,abort:AbortController,started:boolean}|null} */ let active=null;
  const stop=()=>{const prior=active;active=null;if(prior){prior.abort.abort();prior.media.pause();prior.lease.release();}};
  return {
    stop,
    /** @param {HTMLMediaElement} media @param {(signal:AbortSignal)=>Promise<void>} prepare @param {()=>boolean} [isCurrent] */
    async play(media,prepare,isCurrent=()=>true){
      stop();
      const lease=transport().claim(source,{media,stop});
      if(!lease?.isCurrent())throw new Error(capturePlaybackMessage);
      const request={media,lease,abort:new AbortController(),started:false};active=request;
      const current=()=>active===request&&lease.isCurrent()&&!request.abort.signal.aborted&&isCurrent();
      try{
        await prepare(request.abort.signal);
        if(!current())return false;
        request.started=true;
        await media.play();
        if(!current()){if(active===request||!transport().ownsMedia(media))media.pause();return false;}
        return true;
      }catch(cause){if(current()){active=null;request.abort.abort();media.pause();lease.release();throw cause;}return false;}
      finally{if(active===request&&!current()){active=null;request.abort.abort();lease.release();}}
    },
    /** Do not react to queued pause/timeupdate events after another owner starts.
     * @param {HTMLMediaElement} media */
    owns(media){return active?.media===media&&active.lease.isCurrent();},
    /** @param {HTMLMediaElement} media */
    settled(media){if(active?.media===media&&active.started){const prior=active;active=null;prior.abort.abort();prior.lease.release();}}
  };
}
