import {PROTOCOL,JSON_LIMIT,JOB_ID,JOB_ENVIRONMENT_ID,ENGINE_DIGEST,hashJson,decodeJson,validatePins,validateBaseTemplate,stripExactInheritedModelMount,fail} from './renderer-job-protocol.mjs';
export function configuredRendererJob(env=process.env) {
  const text=env.CONTROL_RENDERER_JOB_CONFIG_JSON;
  if(!text)return null;
  const c=decodeJson(Buffer.from(text),JSON_LIMIT);if(c&&typeof c==='object'&&!Array.isArray(c)&&!Object.hasOwn(c,'jobResourceId'))c.jobResourceId=JOB_ID; // Absent = legacy shared T4 Job.
  validatePins(c);validateBaseTemplate(c.executionTemplate,c);stripExactInheritedModelMount(c.reviewedJob?.template,{required:true});
  if(c.enabled!==true||c.reviewedJob?.id!==c.jobResourceId||c.reviewedJob?.environmentId?.toLowerCase()!==JOB_ENVIRONMENT_ID.toLowerCase()||hashJson(c.reviewedJob)!==c.reviewedJobSha256)fail('Renderer Job route is not qualified.','RENDERER_JOB_UNCONFIGURED');
  return c;
}
export function assertConfiguredRendererJobRoute({policy,config:injected}={}) {
  const c=injected??configuredRendererJob(),p=policy?.renderer;
  if(!c||!p)fail('Bounded renderer route has not been qualified.','RENDERER_JOB_UNCONFIGURED');
  validatePins(c);validateBaseTemplate(c.executionTemplate,c);stripExactInheritedModelMount(c.reviewedJob?.template,{required:true});
  const actual={protocol:PROTOCOL,jobResourceId:c.jobResourceId,engineImageDigest:ENGINE_DIGEST,imageDigest:c.imageDigest,runtimeCommit:c.runtimeCommit,executionTemplateSha256:hashJson(c.executionTemplate),sharedJobReadbackSha256:c.reviewedJobSha256,hardTimeoutSeconds:1800,retentionSeconds:75};
  if(c.enabled!==true||c.reviewedJob?.id!==c.jobResourceId||c.reviewedJob?.environmentId?.toLowerCase()!==JOB_ENVIRONMENT_ID.toLowerCase()||hashJson(c.reviewedJob)!==c.reviewedJobSha256||Object.entries(actual).some(([k,v])=>p[k]!==v))fail('Renderer route and financial policy have different reviewed pins.','RENDERER_JOB_UNCONFIGURED');
  return {qualified:true,...actual};
}
