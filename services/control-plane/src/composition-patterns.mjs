import { HttpError } from './domain.mjs';
/** Canonicalize provider fractions without changing their exact musical value.
 * Invalid types, bounds, and extra fields stay intact for the strict validator. */
export function normalizeCompositionUnitRationals(value){
  if(Array.isArray(value))return value.map(normalizeCompositionUnitRationals);
  if(!value||typeof value!=='object')return value;
  if(Object.keys(value).length===2&&Object.hasOwn(value,'n')&&Object.hasOwn(value,'d')
    &&Number.isInteger(value.n)&&Math.abs(value.n)<=1_000_000_000
    &&Number.isInteger(value.d)&&value.d>=1&&value.d<=1_000_000_000){
    let a=BigInt(Math.abs(value.n)),b=BigInt(value.d);while(b)[a,b]=[b,a%b];
    const divisor=a||1n;
    return {n:Number(BigInt(value.n)/divisor),d:Number(BigInt(value.d)/divisor)};
  }
  return Object.fromEntries(Object.entries(value).map(([key,item])=>[key,normalizeCompositionUnitRationals(item)]));
}
function rational(v){if(!v || Array.isArray(v) || Object.keys(v).length!==2 || !Object.hasOwn(v,'n') || !Object.hasOwn(v,'d') || !Number.isInteger(v.n) || v.n<0 || v.n>1_000_000_000 || !Number.isInteger(v.d) || v.d<1 || v.d>1_000_000_000)throw new HttpError(400,'invalid_composition_pattern','Pattern timing must use bounded exact nonnegative rational beats.');return [BigInt(v.n),BigInt(v.d)];}
function publicBeat(n,d){const gcd=(a,b)=>b?gcd(b,a%b):a;const g=gcd(n,d)||1n;n/=g;d/=g;if(n>BigInt(Number.MAX_SAFE_INTEGER)||d>BigInt(Number.MAX_SAFE_INTEGER))throw new HttpError(400,'invalid_composition_pattern','Pattern timing exceeds exact supported integers.');return {n:Number(n),d:Number(d)};}
/** Expand explicitly authored musical patterns. No genre logic and no quantization. */
export function expandCompositionPatterns(unit){
  if(!unit.patterns)return unit;
  if(!Array.isArray(unit.patterns)||unit.patterns.length>256)throw new HttpError(400,'invalid_composition_pattern','Too many musical patterns.');
  const output=structuredClone(unit);delete output.patterns;output.events ||= [];
  for(const pattern of unit.patterns){
    if(typeof pattern.id!=='string'||!pattern.id.startsWith(`${unit.occurrenceId}:`)||!Number.isInteger(pattern.repetitions)||pattern.repetitions<1||pattern.repetitions>512||!Array.isArray(pattern.events)||!pattern.events.length)throw new HttpError(400,'invalid_composition_pattern','Patterns need an occurrence identity, bounded repetitions, and authored events.');
    const [stepN,stepD]=rational(pattern.repeatEveryBeats);if(stepN===0n)throw new HttpError(400,'invalid_composition_pattern','Pattern repeat interval must be positive.');
    for(let repeat=0;repeat<pattern.repetitions;repeat++)for(const event of pattern.events){const [n,d]=rational(event.startBeat);output.events.push({...structuredClone(event),id:`${pattern.id}:r${repeat}:${event.id}`,startBeat:publicBeat(n*stepD+stepN*BigInt(repeat)*d,d*stepD),...(event.tieGroupId?{tieGroupId:`${pattern.id}:r${repeat}:${event.tieGroupId}`} : {}),...(event.tuplet?{tuplet:{...event.tuplet,groupId:`${pattern.id}:r${repeat}:${event.tuplet.groupId}`}} : {})});if(output.events.length>100000)throw new HttpError(400,'invalid_composition_pattern','Expanded pattern has too many events.');}
  }
  output.events.sort((a,b)=>{const x=rational(a.startBeat),y=rational(b.startBeat);const diff=x[0]*y[1]-y[0]*x[1];return diff<0n?-1:diff>0n?1:a.id.localeCompare(b.id);});
  return output;
}
