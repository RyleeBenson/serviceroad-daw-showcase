import { AUTHOR_MULTIWINDOW_PROTOCOL, AUTHOR_MULTIWINDOW_MAX_SECONDS, WHOLE_SOURCE_TRANSCRIPTION_POLICY, isAuthorTranscriptionProtocol } from './audio-transcription-policy.mjs';
import {createAudioTranscriptionProvider} from './audio-transcription-provider.mjs';
import {createTranscriptionJobStore} from './audio-transcription-job-store.mjs';
import {azureCredential} from './azure-credential.mjs';
import {sha256Hex,stableJson} from './domain.mjs';
const hash=value=>sha256Hex(stableJson(value));
const retainedFields=['TRANSPORT','MAX_SELECTED_SECONDS','JOB_TIMEOUT_SECONDS','ARM_TIMEOUT_MS','PROTOCOL','URL','MODEL_ID','RUNTIME_COMMIT','DEPLOYMENT_DIGEST','MODEL_REPOSITORY','MODEL_REVISION','MODEL_SHA256','INLINE_WAV_QUALIFIED','LICENSE_STATUS','JOB_RESOURCE_ID','JOB_CONTAINER_NAME','JOB_TEMPLATE_JSON'].map(key=>'CONTROL_TRANSCRIPTION_'+key).sort();
const same=(a,b)=>stableJson(a)===stableJson(b);
const flag=value=>{if(value!==undefined&&!['true','false'].includes(value))throw new Error('Transcription dispatch must be exactly true or false.');return value==='true';};
function integer(value,fallback,min,max){const n=Number(value??fallback);if(!Number.isSafeInteger(n)||n<min||n>max)throw new Error('Invalid transcription runtime bound.');return n;}
/** Server-owned configuration only. Construction never dispatches or probes. */
async function createSingleRuntime(env,dependencies,wholeSource=false,sharedJobAdmission=null){
  const enabled=flag(env.CONTROL_TRANSCRIPTION_DISPATCH_ENABLED),mode=env.CONTROL_TRANSCRIPTION_TRANSPORT||'http';
  if(!['http','azure-containerapps-job-blob-v1'].includes(mode))throw new Error('Unsupported transcription transport.');
  const settings={enabled,protocol:env.CONTROL_TRANSCRIPTION_PROTOCOL,endpointBaseUrl:env.CONTROL_TRANSCRIPTION_URL,modelId:env.CONTROL_TRANSCRIPTION_MODEL_ID,
    runtimeCommit:env.CONTROL_TRANSCRIPTION_RUNTIME_COMMIT,deploymentDigest:env.CONTROL_TRANSCRIPTION_DEPLOYMENT_DIGEST,modelRepository:env.CONTROL_TRANSCRIPTION_MODEL_REPOSITORY,
    modelRevision:env.CONTROL_TRANSCRIPTION_MODEL_REVISION,modelSha256:env.CONTROL_TRANSCRIPTION_MODEL_SHA256,inlineWavQualified:env.CONTROL_TRANSCRIPTION_INLINE_WAV_QUALIFIED==='true',licenseStatus:env.CONTROL_TRANSCRIPTION_LICENSE_STATUS};
  if(settings.protocol===AUTHOR_MULTIWINDOW_PROTOCOL&&!wholeSource)throw new Error('Whole-source protocol cannot replace the historical default runtime.');
  if(mode==='http')return {provider:createAudioTranscriptionProvider(settings),jobTransport:null};
  if(!isAuthorTranscriptionProtocol(settings.protocol))throw new Error('Job transport requires the separately qualified author protocol.');
  const endpoint=new URL(settings.endpointBaseUrl);
  if(endpoint.protocol!=='http:'||!['127.0.0.1','[::1]','localhost'].includes(endpoint.hostname))throw new Error('Job inference must remain loopback-only.');
  // Keep a fully pinned read/recovery identity while dispatch is disabled.
  const base=createAudioTranscriptionProvider({...settings,enabled:true});
  const provider={...base,configured:enabled,async transcribe(input){if(!enabled)throw new Error('Transcription dispatch is disabled.');return base.transcribe(input);}};
  const raw=env.CONTROL_TRANSCRIPTION_JOB_TEMPLATE_JSON;
  if(typeof raw!=='string'||Buffer.byteLength(raw)>65536)throw new Error('A bounded reviewed transcription job template is required.');
  const jobTemplate=JSON.parse(raw);
  const {createTranscriptionJobTransport}=await import('./audio-transcription-job-transport.mjs');
  const maxSelectedSeconds=integer(env.CONTROL_TRANSCRIPTION_MAX_SELECTED_SECONDS,30,1,settings.protocol===AUTHOR_MULTIWINDOW_PROTOCOL?AUTHOR_MULTIWINDOW_MAX_SECONDS:300);
  const workers=jobTemplate.containers?.filter(item=>item.name===env.CONTROL_TRANSCRIPTION_JOB_CONTAINER_NAME)??[];
  const workerCaps=workers[0]?.env?.filter(item=>item.name==='TRANSCRIPTION_MAX_SELECTED_SECONDS')??[];
  if(workers.length!==1||workerCaps.length!==1||workerCaps[0].value!==String(maxSelectedSeconds))throw new Error('Transcription API and reviewed worker duration bounds must agree exactly.');
  if(settings.protocol===AUTHOR_MULTIWINDOW_PROTOCOL){
    const protocols=workers[0].env?.filter(item=>item.name==='TRANSCRIPTION_PROTOCOL')??[];
    if(protocols.length!==1||protocols[0].value!==AUTHOR_MULTIWINDOW_PROTOCOL)throw new Error('Whole-source worker protocol must be explicitly reviewed and pinned.');
    const deadlines=workers[0].env?.filter(item=>item.name==='TRANSCRIPTION_HARD_TIMEOUT_SECONDS')??[];
    if(deadlines.length!==1||deadlines[0].value!==String(integer(env.CONTROL_TRANSCRIPTION_JOB_TIMEOUT_SECONDS,600,60,1800)))throw new Error('Whole-source API and worker hard deadlines must agree exactly.');
  }
  const jobTransport=createTranscriptionJobTransport({enabled,jobResourceId:env.CONTROL_TRANSCRIPTION_JOB_RESOURCE_ID,imageDigest:settings.deploymentDigest,
    containerName:env.CONTROL_TRANSCRIPTION_JOB_CONTAINER_NAME,jobTemplate,providerIdentity:provider.identity,
    maxSelectedSeconds,maxExecutionSeconds:integer(env.CONTROL_TRANSCRIPTION_JOB_TIMEOUT_SECONDS,600,60,1800),
    ...(sharedJobAdmission?{sharedJobAdmission}:{}),
    timeoutMs:integer(env.CONTROL_TRANSCRIPTION_ARM_TIMEOUT_MS,30000,1000,60000)},
    {store:dependencies.store??createTranscriptionJobStore(),credential:dependencies.credential??azureCredential(),...(dependencies.fetchImpl?{fetchImpl:dependencies.fetchImpl}:{})});
  return {provider,jobTransport,transport:mode,preparationLimits:{maxDurationSeconds:maxSelectedSeconds}};
}

/** A bounded server-owned allowlist, never inferred from a saved/client identity.
 * Disabled provider/transport construction preserves exact historical validation
 * without loading or launching the historical native image. */
async function retainedRuntimes(env,dependencies){
  const raw=env.CONTROL_TRANSCRIPTION_RETAINED_PROFILES_JSON;
  if(raw===undefined||raw==='')return [];
  if(typeof raw!=='string'||Buffer.byteLength(raw)>131072)throw new Error('Retained transcription profiles exceed their bound.');
  const value=JSON.parse(raw);
  if(!value||Array.isArray(value)||!same(Object.keys(value).sort(),['profiles','schemaVersion'])||value.schemaVersion!==1||
    !Array.isArray(value.profiles)||value.profiles.length<1||value.profiles.length>2)throw new Error('Invalid retained transcription profile allowlist.');
  const result=[],seen=new Set();
  for(const profile of value.profiles){
    if(!profile||Array.isArray(profile)||!same(Object.keys(profile).sort(),['configuration','providerConfigSha256'])||
      !/^[a-f0-9]{64}$/.test(profile.providerConfigSha256??'')||!profile.configuration||Array.isArray(profile.configuration)||
      !same(Object.keys(profile.configuration).sort(),retainedFields)||Object.values(profile.configuration).some(v=>typeof v!=='string')||
      profile.configuration.CONTROL_TRANSCRIPTION_TRANSPORT!=='azure-containerapps-job-blob-v1'||
      profile.configuration.CONTROL_TRANSCRIPTION_PROTOCOL!=='service-road-sheetsage2-author-v1'||
      profile.configuration.CONTROL_TRANSCRIPTION_JOB_RESOURCE_ID!==env.CONTROL_TRANSCRIPTION_JOB_RESOURCE_ID)
      throw new Error('Retained transcription profile must be an exact reviewed legacy identity on the existing job.');
    const runtime=await createSingleRuntime({...profile.configuration,CONTROL_TRANSCRIPTION_DISPATCH_ENABLED:'false'},dependencies);
    if(hash(runtime.provider.identity)!==profile.providerConfigSha256||seen.has(profile.providerConfigSha256))throw new Error('Retained transcription profile identity hash is incorrect or duplicated.');
    seen.add(profile.providerConfigSha256);result.push(runtime);
  }
  return result;
}

/** Additive opt-in. Never changes the identity or duration of a retained v1 job.
 * Both configured transports remain available for exact-identity reconciliation.
 * No configuration is enabled or derived from a client-provided provider value. */
export async function createConfiguredAudioTranscriptionRuntime(env=process.env,dependencies={},options={}) {
  const policy=options.sourcePreparationPolicy;
  if(policy!=null&&policy!==WHOLE_SOURCE_TRANSCRIPTION_POLICY)throw new Error('Unknown source preparation policy.');
  const wantsWhole=policy===WHOLE_SOURCE_TRANSCRIPTION_POLICY;
  let legacy,legacyError;
  try { legacy=await createSingleRuntime(env,dependencies); } catch(error) { legacyError=error; }
  let whole,wholeError;
  const raw=env.CONTROL_TRANSCRIPTION_MULTIWINDOW_CONFIG_JSON;
  if(raw!==undefined&&raw!=='')try {
    if(typeof raw!=='string'||Buffer.byteLength(raw)>65536)throw new Error('Whole-source configuration exceeds its bound.');
    const config=JSON.parse(raw);
    if(!config||Array.isArray(config)||config.schemaVersion!==1||typeof config.enabled!=='boolean'||
       config.protocol!==AUTHOR_MULTIWINDOW_PROTOCOL||Object.keys(config).some(k=>!['schemaVersion','enabled','protocol','runtimeCommit','deploymentDigest','jobTemplate','maxSelectedSeconds','jobTimeoutSeconds'].includes(k)))throw new Error('Invalid explicit whole-source runtime configuration.');
    if(!Number.isSafeInteger(config.maxSelectedSeconds)||!Number.isSafeInteger(config.jobTimeoutSeconds)||typeof config.runtimeCommit!=='string'||typeof config.deploymentDigest!=='string')throw new Error('Whole-source runtime needs exact reviewed bounds and artifact pins.');
    if(env.CONTROL_TRANSCRIPTION_TRANSPORT!=='azure-containerapps-job-blob-v1')throw new Error('Whole-source transcription requires supervised job transport.');
    // The application portion stays the separately committed whole-source
    // template. Only qualified saved-Job infrastructure may be added; each
    // protocol keeps its own exact Start template
    // and provider identity; legacy manifests are not rebound to the new image.
    const {createSharedTranscriptionJobAdmission}=await import('./audio-transcription-job-transport.mjs');
    const sharedJobAdmission=createSharedTranscriptionJobAdmission({jobTemplate:config.jobTemplate,maxExecutionSeconds:config.jobTimeoutSeconds},env);
    whole=await createSingleRuntime({...env,CONTROL_TRANSCRIPTION_DISPATCH_ENABLED:String(config.enabled),
      CONTROL_TRANSCRIPTION_PROTOCOL:config.protocol,CONTROL_TRANSCRIPTION_RUNTIME_COMMIT:config.runtimeCommit,
      CONTROL_TRANSCRIPTION_DEPLOYMENT_DIGEST:config.deploymentDigest,CONTROL_TRANSCRIPTION_JOB_TEMPLATE_JSON:JSON.stringify(config.jobTemplate),
      CONTROL_TRANSCRIPTION_MAX_SELECTED_SECONDS:String(config.maxSelectedSeconds),CONTROL_TRANSCRIPTION_JOB_TIMEOUT_SECONDS:String(config.jobTimeoutSeconds)},dependencies,true,sharedJobAdmission);
    if(legacy?.jobTransport)try { legacy=await createSingleRuntime(env,dependencies,false,sharedJobAdmission); }
      catch(error) { legacy=undefined;legacyError=error; }
  } catch(error) { wholeError=error; }
  const retained=await retainedRuntimes(env,dependencies);
  let selected=wantsWhole?whole:legacy;
  if(!selected){
    const readable=whole??legacy??retained[0];
    if(!readable)throw (wantsWhole?wholeError:legacyError)??new Error('Whole-source transcription is not configured; no source was shortened.');
    selected={...readable,provider:{configured:false,identity:null,configurationError:'Requested transcription dispatch is unavailable. Exact saved attempts remain readable.',async transcribe(){throw new Error('Requested transcription dispatch is unavailable.');}}};
  }
  const activeImages=new Set([legacy,whole].filter(Boolean).map(item=>item.provider.identity?.configured?.deploymentDigest));
  if(retained.some(item=>activeImages.has(item.provider.identity.configured.deploymentDigest)))throw new Error('A retained historical image cannot remain an active dispatch profile.');
  const routes=new Map();
  for(const [runtime,historical] of [[legacy,false],[whole,false],...retained.map(item=>[item,true])]){
    if(!runtime?.jobTransport)continue;
    const identity=runtime.provider.identity,key=hash(identity);
    if(routes.has(key))throw new Error('Active and retained transcription identities must be distinct.');
    routes.set(key,{runtime,identity,historical});
  }
  if(!routes.size)return selected;
  const transport={...selected.jobTransport};
  for(const method of ['validate','dispatch','observe','retainedResponse','cancel','reconcile'])transport[method]=async args=>{
    const identity=args?.identity,route=routes.get(identity?.providerConfigSha256);
    if(!route||identity.options?.protocol!==route.identity.protocol||!same(identity.options?.providerIdentity,route.identity))
      throw new Error('No exact reviewed transport matches this saved transcription identity.');
    // Reads and explicit exact-execution stop/terminal reconciliation never Start
    // an old image. Historical profiles cannot admit or dispatch new attempts.
    if(route.historical&&['validate','dispatch'].includes(method))throw Object.assign(new Error('Retained transcription profiles cannot dispatch or admit new inference.'),{code:'TRANSCRIPTION_RETAINED_PROFILE_READ_ONLY'});
    return route.runtime.jobTransport[method](args);
  };
  return {...selected,jobTransport:Object.freeze(transport)};
}
