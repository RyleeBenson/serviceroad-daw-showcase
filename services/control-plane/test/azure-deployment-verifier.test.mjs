import test from 'node:test';
import assert from 'node:assert/strict';
import { verifyManagedDeployment } from '../src/azure-deployment-verifier.mjs';
const deployment='serviceroad-coproducer-luna';
const endpoint='https://<ai-resource>.services.ai.azure.com/openai/v1';
const resourceId=`/subscriptions/<SUBSCRIPTION_ID>/resourceGroups/<resource-group>/providers/Microsoft.CognitiveServices/accounts/<ai-resource>/deployments/${deployment}`;
test('production model verification uses scoped managed identity ARM GET and never follows redirects',async()=>{
  const result=await verifyManagedDeployment({resourceId,endpoint,deployment,credential:{getToken:async scope=>{assert.equal(scope,'https://management.azure.com/.default');return {token:'test-only-token'};}},fetchImpl:async(url,init)=>{
    assert.equal(url,`https://management.azure.com${resourceId}?api-version=2024-10-01`);
    assert.equal(init.headers.authorization,'Bearer test-only-token');assert.equal(init.redirect,'error');
    return Response.json({properties:{model:{name:'gpt-6-luna',version:'unit'}}});
  }});
  assert.equal(result.model,'gpt-6-luna');
});
test('invalid or mismatched deployment IDs fail before requesting any token',async()=>{
  for(const id of ['',resourceId+'?redirect=evil',resourceId.replace(deployment,'other')]){
    await assert.rejects(verifyManagedDeployment({resourceId:id,endpoint,deployment,credential:{getToken:()=>{throw new Error('must not run');}}}),{code:'composer_verification_not_configured'});
  }
});
test('ARM errors remain sanitized and model mismatches fail closed',async()=>{
  await assert.rejects(verifyManagedDeployment({resourceId,endpoint,deployment,credential:{getToken:()=>{throw new Error('secret value');}}}),error=>error.code==='composer_verification_unavailable'&&!error.message.includes('secret'));
  await assert.rejects(verifyManagedDeployment({resourceId,endpoint,deployment,credential:{getToken:async()=>({token:'test'})},fetchImpl:async()=>Response.json({properties:{model:{name:'other'}}})}),{code:'composer_model_mismatch'});
});

test('wrong ARM account, resource group or subscription cannot verify the real inference endpoint',async()=>{
  const ids=[
    resourceId.replace('/accounts/<ai-resource>/','/accounts/other-account/'),
    resourceId.replace('/resourceGroups/<resource-group>/','/resourceGroups/other-group/'),
    resourceId.replace('a4211249-b721-479a-be91-2df04ba5dfe8','11111111-1111-1111-1111-111111111111')
  ];
  let tokenCalls=0, fetchCalls=0;
  for(const id of ids) await assert.rejects(verifyManagedDeployment({resourceId:id,endpoint,deployment,
    credential:{getToken:async()=>{tokenCalls++;return {token:'test'};}},
    fetchImpl:async()=>{fetchCalls++;return Response.json({properties:{model:{name:'gpt-6-luna'}}});}
  }),{code:'composer_verification_not_configured'});
  assert.equal(tokenCalls,0);assert.equal(fetchCalls,0);
});
test('absent or mismatched inference endpoint fails before token acquisition',async()=>{
  let tokenCalls=0;
  for(const target of [undefined,'https://other-account.services.ai.azure.com/openai/v1',endpoint+'?redirect=other',endpoint.replace('https:','http:')]) {
    await assert.rejects(verifyManagedDeployment({resourceId,endpoint:target,deployment,credential:{getToken:async()=>{tokenCalls++;return {token:'test'};}}}),{code:'composer_verification_not_configured'});
  }
  assert.equal(tokenCalls,0);
});
