/** Exact rational timing shared by MIDI export and preservation checks. */
export function midiRational(value) { return { n: BigInt(value.n), d: BigInt(value.d) }; }
export function midiGcd(a, b) { while (b) [a, b] = [b, a % b]; return a < 0n ? -a : a || 1n; }
export function midiNormalize(n, d) { if (d < 0n) { n = -n; d = -d; } const g = midiGcd(n, d); return { n: n / g, d: d / g }; }
export function midiAdd(a, b) { return midiNormalize(a.n * b.d + b.n * a.d, a.d * b.d); }
export function midiSub(a, b) { return midiNormalize(a.n * b.d - b.n * a.d, a.d * b.d); }
export function midiMul(a, b) { return midiNormalize(a.n * b.n, a.d * b.d); }
export function midiDiv(a, b) { return midiNormalize(a.n * b.d, a.d * b.n); }
export function midiCmp(a, b) { const left = a.n * b.d; const right = b.n * a.d; return left < right ? -1 : left > right ? 1 : 0; }
export function midiFloor(a) { return a.n >= 0n ? a.n / a.d : -((-a.n + a.d - 1n) / a.d); }
export function midiBeatNumber(value) { return Number(value.n) / Number(value.d); }

export function swingBeat(beat, grooveMap) {
  let selected = null;
  for (const groove of grooveMap) {
    if (midiCmp(midiRational(groove.atBeat), beat) <= 0) selected = groove;
    else break;
  }
  if (!selected) return beat;
  const at = midiRational(selected.atBeat);
  const subdivision = midiRational(selected.subdivisionBeats);
  const ratio = midiRational(selected.longShortRatio);
  const pair = midiMul(subdivision, { n: 2n, d: 1n });
  const elapsed = midiSub(beat, at);
  const pairIndex = midiFloor(midiDiv(elapsed, pair));
  const pairStart = midiMul(pair, { n: pairIndex, d: 1n });
  const within = midiSub(elapsed, pairStart);
  const long = midiMul(pair, midiNormalize(ratio.n, ratio.n + ratio.d));
  const short = midiMul(pair, midiNormalize(ratio.d, ratio.n + ratio.d));
  let warpedWithin;
  if (midiCmp(within, subdivision) <= 0) {
    warpedWithin = midiMul(within, midiDiv(long, subdivision));
  } else {
    warpedWithin = midiAdd(long, midiMul(midiSub(within, subdivision), midiDiv(short, subdivision)));
  }
  return midiAdd(at, midiAdd(pairStart, warpedWithin));
}

function decimalTempo(value) {
 if(typeof value!=='number'||!Number.isFinite(value)||value<10||value>600)throw new RangeError('Tempo must be finite and between 10 and 600 BPM.');
 const [coefficient,exponent='0']=String(value).toLowerCase().split('e');
 const [whole,fraction='']=coefficient.split('.');
 const scale=fraction.length-Number(exponent);
 return midiNormalize(BigInt(whole+fraction)*(scale<0?10n**BigInt(-scale):1n),scale>0?10n**BigInt(scale):1n);
}

/** Canonical performance clock. MIDI microsecond rounding is an export concern,
 * never an intermediate quantization of the authoritative musical schedule. */
export function renderedSeconds(score, beat) {
 const groove = [...(score.grooveMap??[])].sort((a,b)=>midiCmp(midiRational(a.atBeat),midiRational(b.atBeat)));
 const target = swingBeat(midiRational(beat),groove);
 const tempos = score.tempoMap.map(t=>({beat:swingBeat(midiRational(t.atBeat),groove),bpm:t.bpm}));
 let seconds={n:0n,d:1n};
 for(let i=0;i<tempos.length;i++){
  const start=tempos[i].beat;
  if(midiCmp(start,target)>=0)break;
  const end=i+1<tempos.length&&midiCmp(tempos[i+1].beat,target)<0?tempos[i+1].beat:target;
  const secondsPerBeat=midiDiv({n:60n,d:1n},decimalTempo(tempos[i].bpm));
  seconds=midiAdd(seconds,midiMul(midiSub(end,start),secondsPerBeat));
 }
 return {n:seconds.n.toString(),d:seconds.d.toString()};
}

/** Round each absolute endpoint once to the nearest sample frame, ties upward. */
export function renderedFrame(score,beat,sampleRateHz=48000){
 if(!Number.isSafeInteger(sampleRateHz)||sampleRateHz<8000||sampleRateHz>192000)throw new RangeError('Unsupported render sample rate.');
 const time=renderedSeconds(score,beat),n=BigInt(time.n)*BigInt(sampleRateHz),d=BigInt(time.d);
 if(n<0n)throw new RangeError('Performance time must be nonnegative.');
 const frame=(2n*n+d)/(2n*d);
 if(frame>BigInt(Number.MAX_SAFE_INTEGER))throw new RangeError('Performance frame exceeds safe storage.');
 return Number(frame);
}

/** Source coordinates are absolute decoded frames, not score beats. Round each
 * endpoint once; subtract converted endpoints only after rounding. */
export function convertAbsoluteFrame(frame, sourceRateHz, timelineRateHz) {
 for (const [name,value,min,max] of [['frame',frame,0,Number.MAX_SAFE_INTEGER],['sourceRateHz',sourceRateHz,1,768000],['timelineRateHz',timelineRateHz,1,768000]]) {
  if (!Number.isSafeInteger(value)||value<min||value>max) throw new RangeError(`${name} is outside exact frame conversion bounds.`);
 }
 const numerator=BigInt(frame)*BigInt(timelineRateHz),denominator=BigInt(sourceRateHz);
 const converted=(2n*numerator+denominator)/(2n*denominator);
 if(converted>BigInt(Number.MAX_SAFE_INTEGER))throw new RangeError('Frame conversion exceeds exact integer bounds.');
 return Number(converted);
}
