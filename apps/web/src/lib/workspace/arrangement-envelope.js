/** @typedef {{fadeInFrames:number,fadeOutFrames:number,timelineStartFrame:number}} EnvelopeClip */
/** @param {EnvelopeClip} clip @param {number} localFrame @param {number} duration */
export function arrangementEnvelopeAtFrame(clip,localFrame,duration){
 let value=1;
 if(clip.fadeInFrames>0&&localFrame<clip.fadeInFrames)value*=Math.max(0,localFrame/clip.fadeInFrames);
 const fadeOutStart=duration-clip.fadeOutFrames;
 if(clip.fadeOutFrames>0&&localFrame>=fadeOutStart)value*=Math.max(0,(duration-localFrame)/clip.fadeOutFrames);
 return value;
}
/** Schedule the audible intersection, including a range ending inside a fade.
 * @param {GainNode} gain @param {EnvelopeClip} clip
 * @param {{baseGain:number,effectiveStart:number,clipDuration:number,when:number,sampleRateHz:number,rangeEndFrame:number}} options */
export function scheduleArrangementEnvelope(gain,clip,{baseGain,effectiveStart,clipDuration,when,sampleRateHz,rangeEndFrame}){
 const start=effectiveStart-clip.timelineStartFrame,end=Math.min(clipDuration,rangeEndFrame-clip.timelineStartFrame);
 if(end<=start||sampleRateHz<=0)throw new Error('An audible arrangement envelope range is required.');
 const at=(/** @type {number} */frame)=>when+(frame-start)/sampleRateHz;
 const value=(/** @type {number} */frame)=>baseGain*arrangementEnvelopeAtFrame(clip,frame,clipDuration);
 gain.gain.cancelScheduledValues(when);gain.gain.setValueAtTime(value(start),when);
 if(clip.fadeInFrames>0&&start<clip.fadeInFrames){
  const rampEnd=Math.min(clip.fadeInFrames,end);
  gain.gain.linearRampToValueAtTime(value(rampEnd),at(rampEnd));
 }
 const fadeOutStart=clipDuration-clip.fadeOutFrames;
 if(clip.fadeOutFrames>0&&end>fadeOutStart){
  const rampStart=Math.max(start,fadeOutStart);
  gain.gain.setValueAtTime(value(rampStart),at(rampStart));
  gain.gain.linearRampToValueAtTime(value(end),at(end));
 }
}
