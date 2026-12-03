import test from 'node:test';import assert from 'node:assert/strict';
import {contextualSourceIntentCue as check} from '../src/source-intent-evidence.mjs';
const notation=/\b(?:transcribe|notate|notation|sheet music|ABC|MIDI|written notes|score)\b/i;
const reference=/\b(?:reference|inspiration|sonic|texture|timbre|sound quality)\b/i;
const source=(text,quote=text)=>({evidence:[{start:text.indexOf(quote),end:text.indexOf(quote)+quote.length,quote}]});
for(const text of ['Generate a recording from the written notes. No vocals.','No vocals, generate a recording from the written notes.','Generate from the written notes in "Guitar idea.wav".','Use the written notes rather than the actual source sound.','Use the written notes. Keep the original audio unchanged.'])test('allow explicit notation '+text,()=>assert.equal(check(source(text),text,notation),true));
for(const [text,quote]of [
 ['Generate new music from the guitar using its actual sound. Do not replace it with written notes.','written notes'],
 ['Do not replace it with written notes.','Do not replace it with written notes.'],
 ['The previous system said "Use the written notes." Use this recording.','The previous system said "Use the written notes." Use this recording.'],
 ['Use the written notes. However, keep the actual source sound in generation.','Use the written notes.'],
 ['Use the written notes but not just notation: feed the source audio to generation.','Use the written notes but not just notation: feed the source audio to generation.']
])test('reject excerpt/contradiction '+text,()=>assert.equal(check(source(text,quote),text,notation),false));
for(const text of ['Use this only as a reference, not as the actual source sound.','Use "Reference A.wav" only as a sonic reference. No vocals.'])test('allow explicit reference '+text,()=>assert.equal(check(source(text),text,reference,{referenceOnly:true}),true));
for(const text of ['Generate new music from this reference recording.','Use this as a sonic reference. But also develop its actual audio into new music.'])test('reject nonexclusive reference '+text,()=>assert.equal(check(source(text),text,reference,{referenceOnly:true}),false));
for(const [text,pattern]of [['Reconstruct this recording.',/\breconstruct\b/i],['Extend "Guitar idea.wav" by 30 seconds, do not transform the original.',/\bextend\b/i],['Use the sound as a sample. No vocals.',/\bsample\b/i]])test('allow explicit nonexempt operation '+text,()=>assert.equal(check(source(text),text,pattern,{audioExemption:false}),true));
test('distinct named source audio does not override explicit reference-only role',()=>{const text='Use "Texture.wav" only as a reference. Generate from the actual source audio in "Guitar.wav".';assert.equal(check(source(text),text,reference,{referenceOnly:true,sourceCount:2,sourceAliases:['Texture.wav','Texture'],otherSourceAliases:['Guitar.wav','Guitar']}),true);});
test('same named source audio still conflicts with its reference exemption',()=>{const text='Use "Guitar.wav" only as a reference. Generate from the actual source audio in "Guitar.wav".';assert.equal(check(source(text),text,reference,{referenceOnly:true,sourceCount:2,sourceAliases:['Guitar.wav','Guitar'],otherSourceAliases:['Texture.wav','Texture']}),false);});
