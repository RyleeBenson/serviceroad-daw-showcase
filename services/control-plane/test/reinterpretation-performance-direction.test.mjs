import test from 'node:test';
import assert from 'node:assert/strict';
import {assertReinterpretationPerformanceDirection as check} from '../src/conversation-reinterpretation-recording.mjs';

test('sonic descriptions of written material stay available as performance direction',()=>{
 for(const message of ['Make the chorus sound heavier','Add distortion to the melody','Make the notes warmer',
  'Change the melody tone to something darker','Raise the melody volume','Make the bass more distorted',
  'Play the same notes with warm distortion','Give the bass staccato energy and the melody a legato feel'])assert.doesNotThrow(()=>check(message),message);
});
test('direct written edits and explicit pitch/rhythm/form changes require editing the saved alternative',()=>{
 for(const message of ['Change the melody','Change the rhythm','Edit the timing','Set the tempo to 120 BPM','Add a chorus','Rewrite the lyrics','Shorten the ending',
  'Shift every bass note up an octave','Raise the first note by two semitones','Lower the melody down one octave',
  'Make the chorus longer','Make the notes shorter','Add two notes','Remove the last bar','Slow down the tempo'])
  assert.throws(()=>check(message),{code:'reinterpretation_edit_required'},message);
});
test('a sonic clause cannot exempt a real written edit elsewhere in the same direction',()=>{
 for(const message of ['Add distortion to the melody and change the chords','Make the chorus sound heavier; add a bridge',
  'Warm tone, then raise the first note by two semitones','Rewrite the lyrics but keep the melody tone warm'])
  assert.throws(()=>check(message),{code:'reinterpretation_edit_required'},message);
});
