import test from 'node:test';
import assert from 'node:assert/strict';
import {
  SOURCE_DERIVED_STAGE_CONTRACT_VERSION,
  sourceDerivedStageContractVersion,
  sourceDerivedPaletteInstructions,
  sourceDerivedUnitInstructions,
  sourceDerivedUnitOutputBudgetProfile
} from '../src/source-derived-stage-contract.mjs';

test('retained planning without a stage marker preserves the exact legacy stage instructions and budget', () => {
  const retained = { input: { authoringContractVersion: 4 } };
  const legacy = 'Planner-only exact historical instructions. Return one sourceAssessments entry.';
  const version = sourceDerivedStageContractVersion(retained);
  assert.equal(version, 1);
  assert.equal(sourceDerivedPaletteInstructions(version, legacy), legacy);
  assert.equal(sourceDerivedUnitInstructions(version, legacy), legacy);
  assert.equal(sourceDerivedUnitOutputBudgetProfile(version), null);
  assert.equal(sourceDerivedStageContractVersion(null, retained), 1);
});

test('new planning and retained v2 stages use unit-only instructions and budget', () => {
  const version = sourceDerivedStageContractVersion();
  assert.equal(version, SOURCE_DERIVED_STAGE_CONTRACT_VERSION);
  assert.equal(sourceDerivedStageContractVersion({ input: { sourceDerivedStageContractVersion: version } }), version);
  const palette = sourceDerivedPaletteInstructions(version, 'Return one sourceAssessments entry.');
  const unit = sourceDerivedUnitInstructions(version, 'Return one sourceAssessments entry.');
  assert.match(palette, /Return only the supplied palette schema/);
  assert.match(unit, /Author only the requested occurrence/);
  assert.match(unit, /semanticSourceUnit/);
  assert.doesNotMatch(palette, /Return one sourceAssessments entry/);
  assert.doesNotMatch(unit, /Return one sourceAssessments entry/);
  assert.equal(sourceDerivedUnitOutputBudgetProfile(version), 'audio-plan-unit-v3');
});

test('unknown retained stage contracts fail closed', () => {
  assert.throws(() => sourceDerivedStageContractVersion({ input: { sourceDerivedStageContractVersion: 3 } }));
  assert.throws(() => sourceDerivedUnitInstructions(3, 'legacy'));
});
