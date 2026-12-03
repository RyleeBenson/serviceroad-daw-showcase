import {arrangementBalance} from '../../../../../services/control-plane/src/arrangement-mix.mjs';

/** Explicit channel routing avoids StereoPannerNode's different pan law.
 * Mono upmix uses FFmpeg's center-to-stereo -3 dB coefficients. */
/** @param {BaseAudioContext} context
 * @param {number} channels
 * @param {number} clipPan
 * @param {number} trackPan
 * @param {number} when */
export function createArrangementBalance(context,channels,clipPan,trackPan,when){
 if(channels!==1&&channels!==2)throw new Error('Arrangement audition currently qualifies mono and stereo sources only.');
 const {left,right}=arrangementBalance(clipPan,trackPan);
 const splitter=context.createChannelSplitter(channels),merger=context.createChannelMerger(2);
 const leftGain=context.createGain(),rightGain=context.createGain();
 const upmix=channels===1?Math.SQRT1_2:1;
 leftGain.gain.setValueAtTime(left*upmix,when);rightGain.gain.setValueAtTime(right*upmix,when);
 splitter.connect(leftGain,0);splitter.connect(rightGain,channels===1?0:1);
 leftGain.connect(merger,0,0);rightGain.connect(merger,0,1);
 return {input:splitter,output:merger,nodes:[splitter,leftGain,rightGain,merger]};
}
