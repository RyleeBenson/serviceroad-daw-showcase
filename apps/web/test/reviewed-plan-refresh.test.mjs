import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { compile } from 'svelte/compiler';

const component = await readFile(new URL('../src/lib/workspace/ReviewedPlan.svelte', import.meta.url), 'utf8');

test('planning refresh batches reference and approval reads before composition and history reads', () => {
  compile(component, { filename: 'ReviewedPlan.svelte', generate: false });
  assert.match(component, /const \[r,p\]=await Promise\.all\(\[listMusicReferences\(songId\),readPlanReview\(songId\)\]\);\s*const \[c,h\]=await Promise\.all\(\[listCompositionRuns\(songId\),getCoproducerHistory\(songId\)\]\);/);
  assert.doesNotMatch(component, /Promise\.all\(\[listMusicReferences\(songId\),readPlanReview\(songId\),listCompositionRuns/);
  assert.match(component, /function refreshPendingWork/);
  assert.match(component, /if\(!isPollingVisible\(\)\|\|refreshing\)return/);
  assert.match(component, /if\(active\|\|initialPlanPending\)/);
  assert.match(component, /function refreshVisibleRecovery/);
});

test('a retained failed repair cannot label manual arrangement review as an active section correction', () => {
  assert.match(component, /correctingSection=active&&latest\?\.state\.manualRecoveryMode\?\.mode!=='manual_only'&&latest\?\.state\.attempts\.at\(-1\)\?\.status==='started'&&latest\?\.state\.attempts\.at\(-1\)\?\.stage\.startsWith\('semantic_repair:'\)/);
});
