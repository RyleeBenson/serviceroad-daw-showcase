import test from 'node:test';
import assert from 'node:assert/strict';
import { phaseAOutputBudget, phaseAAudioPlanRequestBudget, buildPhaseARequest, phaseACompleteRequestBudget } from '../src/phase-a-request-budget.mjs';
import { conservativeComposerNanoUsd } from '../src/aggregate-stage-budget.mjs';

test('new unit profile uses model maximum without changing historical or planning allowances',()=>{
  assert.equal(phaseAOutputBudget('audio-plan-unit-v3'),128000);
  assert.equal(phaseAOutputBudget('audio-plan-authoring-v2'),64000);
  assert.equal(phaseAOutputBudget('audio-plan-planning-v2'),64000);
  assert.equal(phaseAOutputBudget('audio-plan-v1'),32768);
  assert.equal(phaseAOutputBudget(null),128000);
  assert.throws(()=>phaseAOutputBudget('unrecognized'));
});
test('unit wire preserves complete input and max reasoning, admits only verified model output bounds',()=>{
  const request={instructions:'Author this occurrence only.',input:{sources:['whole-original','whole-intensity'],plan:{complete:true}},schema:null,outputBudgetProfile:'audio-plan-unit-v3'};
  const budget=phaseAAudioPlanRequestBudget(request);
  assert.equal(budget.maxOutputTokens,128000);
  assert.equal(budget.eligible,true);
  const wire=buildPhaseARequest({...request,content:null,stream:true,maxOutputTokens:phaseAOutputBudget(request.outputBudgetProfile)},'serviceroad-coproducer-luna');
  assert.equal(wire.reasoning.effort,'max');
  assert.equal(wire.max_output_tokens,128000);
  assert.ok(wire.input[0].content[0].text.includes('whole-intensity'));
  const verified=phaseACompleteRequestBudget(wire,{outputBudgetProfile:request.outputBudgetProfile,deploymentVerification:{model:'gpt-6-luna',version:'2026-09-22',rateLimits:[{key:'token',count:250000,renewalPeriod:60}]}});
  assert.equal(verified.modelLimits.maximumOutputTokens,128000);
  assert.equal(verified.providerQuotaGuaranteed,false);
  assert.equal(verified.providerRateLimitTokenEstimate,null);
  assert.equal(verified.inputTokens,null);
});
test('unit maximum recomputes full financial hold, never retains the smaller64k allowance',()=>{
  const rate={inputUpperNanoUsdPerToken:250,outputNanoUsdPerToken:750,headroomBasisPoints:2000};
  assert.equal(conservativeComposerNanoUsd(922000,phaseAOutputBudget('audio-plan-unit-v3'),rate),391800000);
  assert.equal(conservativeComposerNanoUsd(922000,phaseAOutputBudget('audio-plan-authoring-v2'),rate),334200000);
  assert.equal(391800000-334200000,57600000);
});
