import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { compile } from 'svelte/compiler';

const componentUrl = new URL('../src/lib/workspace/FailedCompositionUnit.svelte', import.meta.url);
const component = await readFile(componentUrl, 'utf8');

test('failed-section intensity editor compiles and treats velocity as optional event data', () => {
  compile(component, { filename: 'FailedCompositionUnit.svelte', generate: false });
  assert.match(component, /velocity\?: number;/);
  assert.match(component, /intensity: event\.velocity == null \? '' : String\(event\.velocity\)/);
  assert.match(component, /intensity: ''/);
  assert.match(component, /function defaultEventVelocity\(event: UnitEvent\): number\s*\{\s*return event\.kind === 'chord' \? 82 : 96;/);
});

test('editing validates MIDI velocity, preserves absence as the default, and never assigns it to rests', () => {
  assert.match(component, /function commitIntensity\(eventId: string, rawValue\?: string\)/);
  assert.match(component, /if \(!raw\) \{\s*updateEvent\(eventId, \{ velocity: undefined \}\);/);
  assert.match(component, /!Number\.isInteger\(velocity\) \|\| velocity < 1 \|\| velocity > 127/);
  assert.match(component, /patch\.velocity = undefined;/);
  assert.match(component, /if \(newEventKind === 'rest'\) return \{ \.\.\.common, kind: 'rest' \};/);
  assert.match(component, /\.\.\.\(velocity == null \? \{\} : \{ velocity \}\)/);
  assert.match(component, /aria-label=\{`Intensity MIDI velocity for event/);
  assert.match(component, /event\.kind !== 'rest'/);
});

test('saved correction review shows before-and-after intensity in the musical diff', () => {
  assert.match(component, /'hitName', 'hitMidi', 'velocity', 'motifId'/);
  assert.match(component, /'hitName', 'hitMidi', 'velocity'\s*\]\)/);
  assert.match(component, /<th scope="col">Intensity<\/th>/);
  assert.match(component, /eventFieldValue\(row\.before, 'velocity', originalUnit\)/);
  assert.match(component, /eventFieldValue\(row\.after, 'velocity', proposal\.correctedUnit\)/);
  assert.match(component, /Default · MIDI \$\{defaultEventVelocity\(event\)\}/);
  assert.match(component, /<td colspan="7">/);
});
