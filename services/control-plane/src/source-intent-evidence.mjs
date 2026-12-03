/** Bounded lexical admission guard, NOT a natural-language entailment model.
 * The independent intent stage still interprets roles. This guard prevents a
 * provider from cherry-picking keywords out of a negative/reported instruction.
 * Unrecognized language remains unconfirmed, never another authorized route.
 */
const directive=/\b(?:transcribe|notate|write|play|render|generate|use|make|create|reconstruct|resynthesi[sz]e|recreate|extend|continue|append|add|sample|perform|edit|transform|trim|fade|reverse|normalize|pitch|stretch|speed|slow|pan|filter|place|insert|arrange|repeat|duplicate|loop|move|cut|split|mute|take|draw|borrow)\b/i;
const negative=/\b(?:no|not|never|without|avoid|rather than|instead of)\b|\b(?:do|does|is|must|should|can|could|would)n['’]t\b|\bdon['’]t\b/gi;
const audioUse=/\b(?:use|consume|feed|condition|develop|derive|base|generate|produce|transform|retain|keep)\b/i;
const actualAudio=/\bwaveform\b|\b(?:actual|original|recorded|source)\s+(?:source\s+|recorded\s+)?(?:audio|sound|content)\b/gi;
const ancillaryNo=/\b(?:no|without)\s+(?:any\s+)?(?:vocals?|lyrics?|singing|drums?|bass|reverb|delay|distortion)\b/gi;
const escape=value=>value.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
const matchAll=(text,re)=>[...text.matchAll(new RegExp(re.source,re.flags.replace(/g/g,'')+'g'))];
function maskQuotes(text){
 // Quoted filenames are harmless identifiers: masking their contents leaves
 // 'Reconstruct "My riff.wav"' executable. Quoted instructions cannot supply
 // a cue. Do not treat the apostrophe in don't as an opening quotation.
 return text.replace(/"[^"\n]*"|“[^”\n]*”|«[^»\n]*»|‘[^’\n]*’|(?<![\p{L}\p{N}])'[^'\n]+'(?![\p{L}\p{N}])/gu,m=>' '.repeat(m.length));
}
function sentences(text){
 const masked=maskQuotes(text),result=[];let start=0;
 for(let i=0;i<=masked.length;i++)if(i===masked.length||/[.!?;\n]/.test(masked[i])){
  const end=i===masked.length?i:i+1;let a=start,b=end;
  while(a<b&&/\s/.test(masked[a]))a++;
  while(b>a&&/\s/.test(masked[b-1]))b--;
  if(a<b)result.push({start:a,end:b,text:masked.slice(a,b),raw:text.slice(a,b)});start=end;
 }
 return result;
}
/** Resolve a fresh exact quote to one UTF-16 span. This is text identity and
 * complete-sentence scope, not semantic entailment. Never trim, normalize,
 * fuzzy-match, choose among repeated occurrences or repair provider offsets. */
export function sourceIntentQuotedEvidenceSpan(quote,text){
 if(typeof quote!=='string'||typeof text!=='string'||!quote.length||!/\S/u.test(quote))return null;
 const start=text.indexOf(quote),end=start+quote.length;
 if(start<0||text.indexOf(quote,start+1)!==-1)return null;
 const all=sentences(text);
 const first=all.findIndex(sentence=>start<=sentence.start&&!text.slice(start,sentence.start).trim());
 const last=all.findIndex(sentence=>end>=sentence.end&&!text.slice(sentence.end,end).trim()
  ||end===sentence.end-1&&/[.!?;\n]$/.test(text.slice(sentence.start,sentence.end)));
 if(first<0||last<first)return null;
 return {start,end,quote};
}
function clauses(sentence){return sentence.split(/,|\b(?:but|however|although|yet)\b/i).map(x=>x.trim()).filter(Boolean);}
function polarityAt(clause,match){
 // Ancillary arrangement exclusions cannot negate a separate source operation.
 const before=clause.slice(0,match.index).replace(ancillaryNo,m=>' '.repeat(m.length));
 const negations=matchAll(before,negative);
 if(!negations.length)return 'positive';
 const tail=before.slice(negations.at(-1).index);
 // 'Not just/only/merely X' is an explicit denial of sufficiency, not an
 // affirmative exemption. Conservatively retain the actual-audio obligation.
 return 'negative';
}
function cueState(sentence,pattern){
 const positive=[],negative=[];
 for(const clause of clauses(sentence))for(const match of matchAll(clause,pattern)){
  if(polarityAt(clause,match)==='negative')negative.push(clause);
  else if(directive.test(clause))positive.push(clause);
 }
 return {positive,negative};
}
function sameSourceScope(sentence,{sourceCount,sourceAliases,otherSourceAliases}){
 if(sourceCount<=1)return true;
 if(sourceAliases.some(alias=>alias&&new RegExp(`\\b${escape(alias)}\\b`,'i').test(sentence)))return true;
 if(otherSourceAliases.some(alias=>alias&&new RegExp(`\\b${escape(alias)}\\b`,'i').test(sentence)))return false;
 // Unqualified references may still be about this source. Conservatively
 // retain audio when no different source can be positively identified.
 return true;
}
export function contextualSourceIntentCue(source,text,pattern,{audioExemption=true,sourceCount=1,sourceAliases=[],otherSourceAliases=[],referenceOnly=false}={}){
 const all=sentences(text),evidence=source.evidence??[];
 const supported=all.filter(sentence=>evidence.some(span=>{
  if(text.slice(span.start,span.end)!==span.quote)return false;
  const leading=text.slice(span.start,sentence.start),trailing=text.slice(sentence.end,span.end);
  // A span may cover several complete sentences, but cannot start or finish
  // inside this one; provider-selected 'written notes' therefore cannot pass.
  return span.start<=sentence.start&&span.end>=sentence.end-( /[.!?;\n]$/.test(text.slice(sentence.start,sentence.end))?1:0)
    &&(span.start===sentence.start||all.some(s=>s.start===span.start)||!leading.trim())
    &&(span.end===sentence.end||all.some(s=>s.end===span.end)||!trailing.trim()||span.end===sentence.end-1);
 }));
 let positives=[];
 for(const sentence of supported){const state=cueState(sentence.text,pattern);if(state.negative.length)return false;positives.push(...state.positive);}
 if(referenceOnly)positives=positives.filter(clause=>/\b(?:only|solely|exclusively)\b/i.test(clause)&&/\bas\b|\binspiration\s+from\b/i.test(clause));
 if(!positives.length)return false;
 for(const sentence of all){
  if(!sameSourceScope(sentence.raw,{sourceCount,sourceAliases,otherSourceAliases}))continue;
  if(cueState(sentence.text,pattern).negative.length)return false;
  if(audioExemption)for(const clause of clauses(sentence.text)){
   if(!audioUse.test(clause)||/\b(?:unchanged|untouched|unmodified|separate|backup|archive)\b/i.test(clause))continue;
   if(matchAll(clause,actualAudio).some(match=>polarityAt(clause,match)==='positive'))return false;
  }
 }
 return true;
}
