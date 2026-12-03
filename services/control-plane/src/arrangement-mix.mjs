/** Version-1 arrangement pan is stereo balance: center retains both channels,
 * moving toward one side attenuates the opposite channel without crossfeed.
 * This matches the historical FFmpeg stereotools default balance mode. */
/** @param {number} clipPan @param {number} [trackPan] */
export function arrangementBalance(clipPan,trackPan=0){
 if(!Number.isFinite(clipPan)||!Number.isFinite(trackPan))throw new TypeError('Finite arrangement pan values are required.');
 const pan=Number(Math.max(-1,Math.min(1,clipPan+trackPan)).toFixed(6));
 return {pan,left:1-Math.max(0,pan),right:1+Math.min(0,pan)};
}
