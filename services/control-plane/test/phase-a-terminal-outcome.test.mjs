import test from 'node:test';
import assert from 'node:assert/strict';
import { isCompleteComposerOutputLimit, composerOutputLimitDisplay, musicalAttemptFailureStatus } from '../src/phase-a-terminal-outcome.mjs';

const terminal = () => ({
  httpStatus:200,responseStream:true,terminalResponseComplete:true,
  dispatchedAt:'2026-10-24T21:00:00.000Z',completedAt:'2026-10-24T21:10:00.000Z',
  responseId:'resp_exact',status:'incomplete',outcome:'incomplete',
  incompleteDetails:{reason:'max_output_tokens'},providerError:null,
  stream:{terminalEventType:'response.incomplete',responseId:'resp_exact'},
  usage:{input_tokens:217640,output_tokens:64000,output_tokens_details:{reasoning_tokens:64000}},
  output:[{content:[{type:'output_text',text:'partial score'}]}]
});

test('complete response.incomplete at the output ceiling is a known terminal failure, not usable output', () => {
  const evidence=terminal();
  assert.equal(isCompleteComposerOutputLimit(evidence),true);
  evidence.terminalFailureCode='composer_output_limit';
  const error={code:'composer_incomplete',details:{evidence}};
  assert.equal(musicalAttemptFailureStatus(error),'failed');
  const display=composerOutputLimitDisplay(error);
  assert.equal(display.code,'composer_output_limit');
  assert.match(display.message,/refreshing will not finish it or retry/);
  assert.equal(evidence.status,'incomplete');
  assert.equal(evidence.output[0].content[0].text,'partial score');
});

test('complete JSON terminal is recognized without an SSE event', () => {
  const evidence={...terminal(),responseStream:false,stream:undefined};
  assert.equal(isCompleteComposerOutputLimit(evidence),true);
});

test('partial, ambiguous, and contradictory evidence stays unclassified', () => {
  const changes=[
    {terminalResponseComplete:false}, {httpStatus:502}, {status:'completed'},
    {incompleteDetails:{reason:'content_filter'}}, {providerError:{code:'other'}},
    {responseId:'resp_other'}, {stream:{terminalEventType:'response.completed',responseId:'resp_exact'}},
    {stream:{terminalEventType:'response.incomplete',responseId:'another'}},
    {responseStream:false}, {dispatchedAt:null}, {completedAt:null}
  ];
  for(const change of changes)assert.equal(isCompleteComposerOutputLimit({...terminal(),...change}),false,JSON.stringify(change));
  assert.equal(isCompleteComposerOutputLimit(null),false);
  for(const change of changes)assert.equal(musicalAttemptFailureStatus({code:'composer_incomplete',details:{evidence:{...terminal(),terminalFailureCode:'composer_output_limit',...change}}}),'outcome_unknown',JSON.stringify(change));
  assert.equal(composerOutputLimitDisplay({code:'composer_transport_failed',details:{evidence:terminal()}}),null);
  assert.equal(musicalAttemptFailureStatus({code:'composer_transport_failed',details:{evidence:terminal()}}),'outcome_unknown');
});

test('display rejects evidence not marked by the authenticated provider path', () => {
  const evidence=terminal();
  assert.equal(composerOutputLimitDisplay({code:'composer_incomplete',details:{evidence}}),null);
  evidence.terminalFailureCode='composer_output_limit';
  evidence.stream.terminalEventType='response.failed';
  assert.equal(composerOutputLimitDisplay({code:'composer_incomplete',details:{evidence}}),null);
});
