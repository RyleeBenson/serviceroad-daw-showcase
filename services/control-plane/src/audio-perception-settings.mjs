import { validateGeneralAudioPerceptionPolicy } from './audio-perception-general-policy.mjs';
// Runtime pilot policy is intentionally separate from general source/producer semantics.
// Expanding this one-call authorization requires a reviewed new policy, never a client flag.
export const audioPerceptionPilot = Object.freeze({
  id: 'g06-full-20261007-v1', azureClientId: 'c58a6559-4c79-44ae-8f28-604310c00b49', authorizationId: 'listener-20261007-usd5',
  songId: 'ab765142-41f6-42b6-8276-a2608f63011f', assetId: 'efb8a295-a14a-4a15-ad8a-4dcf8b77d51a',
  sourceSha256: 'aa061cae25572dfbfcd9a6a67bd25f03d1bd584daf88e9bb14b21a845968fc9a', sourceByteCount: 5898028,
  startSample: '0', endSample: '1474496', sampleRateHz: 48000, channels: 2,
  endpoint: 'https://sr-serviceroad-perception-eus2.openai.azure.com', deployment: 'serviceroad-audio-perception', modelVersion: '2026-02-23',
  maximumOutputTokens: 2000, contextTokens: 128000, timeoutMs: 120000,
  ceilingNanoUsd: 5000000000, priorSettledNanoUsd: 20990400, reservationNanoUsd: 4939200000,
  priorReceiptHash: 'bc25fc09bb427a1df6bf583dce33394680df99fa8f9d88122247e42b75fbc559',
  priorUsageHash: '930e91a9fa2a14b4bf1eb17212b688c9386556ceb1be670421e010f1926f42b4',
  priorManifestHash: 'fc0a701f27be097813259d41e7d02bc372c5316750d266cc5bb1788fc0188211'
});
export function audioPerceptionSettings(env = process.env) {
  const enabled = env.CONTROL_AUDIO_PERCEPTION_ENABLED ?? 'false';
  if (!['true', 'false'].includes(enabled)) throw new Error('CONTROL_AUDIO_PERCEPTION_ENABLED must be exactly true or false.');
  const endpoint = (env.CONTROL_AUDIO_PERCEPTION_ENDPOINT ?? '').trim().replace(/\/$/, '');
  const deployment = (env.CONTROL_AUDIO_PERCEPTION_DEPLOYMENT ?? '').trim();
  const modelVersion = (env.CONTROL_AUDIO_PERCEPTION_MODEL_VERSION ?? '').trim();
  const pilotPolicy = (env.CONTROL_AUDIO_PERCEPTION_PILOT_POLICY ?? '').trim();
  const policyMode=(env.CONTROL_AUDIO_PERCEPTION_POLICY_MODE??'pilot').trim();
  if(!['pilot','general_sources_v1'].includes(policyMode))throw new Error('Native listener policy mode must be pilot or general_sources_v1.');
  let generalPolicy=null;
  if(policyMode==='general_sources_v1'){
   let value;try{value=JSON.parse(env.CONTROL_AUDIO_PERCEPTION_GENERAL_POLICY??'');}catch{throw new Error('General listening requires explicit bounded server policy JSON.');}
   generalPolicy=validateGeneralAudioPerceptionPolicy(value,audioPerceptionPilot);
  }
  if (enabled === 'true' && (endpoint !== audioPerceptionPilot.endpoint || deployment !== audioPerceptionPilot.deployment || modelVersion !== audioPerceptionPilot.modelVersion || (policyMode==='pilot'&&pilotPolicy !== audioPerceptionPilot.id))) throw new Error('Native listener requires the exact reviewed endpoint, deployment, model version and bounded pilot policy or explicit general policy.');
  return { audioPerceptionEnabled: enabled === 'true', audioPerceptionEndpoint: endpoint, audioPerceptionDeployment: deployment, audioPerceptionModelVersion: modelVersion, audioPerceptionPilotPolicy: pilotPolicy,audioPerceptionPolicyMode:policyMode,audioPerceptionGeneralPolicy:generalPolicy, audioPerceptionQualification: enabled === 'true' ? (policyMode==='pilot'?'bounded_pilot_musically_unqualified':'bounded_general_sources_musically_unqualified') : 'disabled' };
}
