import {parseRendererResponse} from './domain.mjs';
import {PROTOCOL,ENGINE_DIGEST,ENGINE_EXECUTABLE_SHA256,RAW_LIMIT,META_LIMIT,hashBytes,hashJson,decodeJson,verifyEvidence,fail} from './renderer-job-protocol.mjs';
/** New typed parser only. Never invent an HTTP revision or change legacy receipt checks. */
export function parseRendererJobResponse(retained) {
  if(!retained?.manifest||!retained.terminal||retained.execution?.terminalVerified!==true||retained.execution.status!=='Succeeded')fail('Renderer platform terminal evidence is required.');
  const {manifest:m,terminal:t,bytes}=retained,h=t.manifestSha256;
  verifyEvidence(t,m,h);
  if(m.protocol!==PROTOCOL||hashJson(m)!==h||t.outcome!=='succeeded'||retained.execution.id!==t.executionId||retained.execution.name!==t.executionName||!Buffer.isBuffer(bytes)||bytes.length>RAW_LIMIT||hashBytes(bytes)!==t.rawResponse?.sha256||bytes.length!==t.rawResponse.bytes||t.rawResponse.complete!==true)fail('Renderer retained result binding changed.');
  if(['claimed','filesVerified','engineLaunchAttempted','engineStarted','engineReady','inferencePosted','responseReceived','responseRetained'].some(k=>t.progress?.[k]!==true)||t.fileIntegrity?.engineSha256!==ENGINE_EXECUTABLE_SHA256||t.fileIntegrity?.modelSha256!==m.modelAccess.modelSha256||t.fileIntegrity?.modelMountReadOnly!==true||!Number.isSafeInteger(t.fileIntegrity?.modelBytes)||t.fileIntegrity.modelBytes<1)fail('Successful renderer result lacks measured model and execution progress.');
  const payload=decodeJson(bytes,RAW_LIMIT),submitted=JSON.parse(m.providerRequestBody);
  if(typeof payload.audio!=='string'||payload.named_audio_outputs!==undefined&&(!Array.isArray(payload.named_audio_outputs)||payload.named_audio_outputs.length))fail('Bounded renderer profile requires one complete master output.');
  if(payload.audio.length%4!==0||/[^A-Za-z0-9+/=]/.test(payload.audio)||payload.audio.indexOf('=')!==-1&&payload.audio.indexOf('=')<payload.audio.length-2)fail('Renderer master encoding is not canonical base64.');
  const metadata={...payload};delete metadata.audio;
  if(Buffer.byteLength(JSON.stringify(metadata))>META_LIMIT)fail('Renderer non-audio metadata exceeds its independent bound.');
  // A score exists only when the request asked YuE2 to write one: COT melody/full
  // without supplied notes. A COT-off render, or one given its notes as ABC
  // (abc_mode "provided"), legitimately returns audio without a score.
  const scoreExpected=submitted.request?.options?.cot!=='off'&&!submitted.request?.options?.abc,scores=Array.isArray(payload.artifacts)?payload.artifacts.filter(a=>a?.id==='score'||a?.meta?.format==='abc').length:-1;
  if(!Array.isArray(payload.artifacts)||payload.artifacts.filter(a=>a?.id==='generation_receipt'||a?.meta?.format==='service-road-generation-receipt+json').length!==1||scores>1||scoreExpected&&scores!==1)fail(scoreExpected?'Renderer requires one unambiguous receipt and score.':'Renderer requires one unambiguous receipt.');
  const parsed=parseRendererResponse(payload,{submittedRequestSha256:submitted.submitted_request_sha256,modelId:'yue2-q4',revision:null,digest:ENGINE_DIGEST,request:submitted.request,generationId:m.identity.generationId});
  if(parsed.receipt.renderer_revision!=null)fail('A Job receipt must not claim an HTTP revision.'); // engine emits renderer_revision:null for Job runs
  if(parsed.audioOutputs.length!==1||scoreExpected&&!parsed.scoreBytes||parsed.generatedAbcTruncated===true)fail('Renderer full master/score is missing or truncated.');
  if(parsed.scoreBytes)try{new TextDecoder('utf-8',{fatal:true}).decode(parsed.scoreBytes);}catch{fail('Renderer score is not complete UTF-8.');}
  const wav=parsed.audioOutputs[0].bytes;
  if(wav.length<48||wav.length>57_600_044||wav.toString('ascii',0,4)!=='RIFF'||wav.readUInt32LE(4)!==wav.length-8||wav.toString('ascii',8,16)!=='WAVEfmt '||wav.readUInt32LE(16)!==16||wav.readUInt16LE(20)!==1||wav.readUInt16LE(22)!==2||wav.readUInt32LE(24)!==48000||wav.readUInt32LE(28)!==192000||wav.readUInt16LE(32)!==4||wav.readUInt16LE(34)!==16||wav.toString('ascii',36,40)!=='data'||wav.readUInt32LE(40)!==wav.length-44||(wav.length-44)%4!==0||parsed.audioOutputs[0].sampleRate!==48000||parsed.audioOutputs[0].channels!==2)fail('Renderer master is not complete bounded 48k stereo PCM16.');
  return {...parsed,jobProvenance:{protocol:PROTOCOL,jobResourceId:t.jobResourceId,executionId:t.executionId,manifestSha256:h,providerRequestSha256:t.providerRequestSha256,sourcePlanSha256:m.identity.sourcePlanSha256,engineImageDigest:ENGINE_DIGEST,modelSha256:t.modelSha256,modelAccessSha256:t.modelAccessSha256,imageDigest:t.imageDigest,runtimeCommit:t.runtimeCommit,executionTemplateSha256:t.executionTemplateSha256,rawResponseSha256:t.rawResponse.sha256,terminalSha256:hashJson(t)},decodedFrameCount:(wav.length-44)/4};
}
/** The CPU worker can materialize through its existing saveResultAssets and completeJob.
 * Polling never re-dispatches. Shutdown requests only the exact owned execution. */
export function createRendererJobProvider({transport,wait=ms=>new Promise(r=>setTimeout(r,ms)),pollMs=5000,parse=parseRendererJobResponse,busyWaitMs=15*60*1000,now=()=>Date.now()}={}) {
  if(!transport||!Number.isSafeInteger(pollMs)||pollMs<1||pollMs>10000)fail('Renderer provider dependencies invalid.');
  async function render(input,{signal,onDispatch=()=>{},onProgress=()=>{}}={}) {
    signal?.throwIfAborted();let view=await transport.dispatch(input);
    // A busy shared GPU slot wrote nothing: wait for it instead of failing the generation.
    // The abort is checked after every wait, immediately before each new dispatch.
    for(const busyUntil=now()+busyWaitMs;view.retryable===true&&view.failureCode==='RENDERER_JOB_BUSY'&&now()<busyUntil;){await wait(pollMs);signal?.throwIfAborted();view=await transport.dispatch(input);}
    if(view.retryable===true)throw Object.assign(new Error('The shared GPU stayed busy; the renderer Job was not started.'),{code:'RENDERER_JOB_BUSY',inferencePosted:false});
    // The Start-recovery window begins when the Job is actually dispatched, not while waiting for the slot.
    const reconciliationUntil=Date.now()+120000;
    onDispatch(view);
    for(;;){
      if(signal?.aborted){await transport.cancel(input);throw Object.assign(new Error('Renderer cancellation requires terminal reconciliation.'),{code:'outcome_unknown',inferencePosted:true});}
      onProgress(view);
      if(view.status==='response_available'){
        // A bad output must fail readiness, not leave a positively terminal GPU
        // slot occupied forever. Financial holds remain untouched.
        try { const retained=await transport.retainedResponse(input);return parse(retained); }
        finally { await transport.reconcile(input); }
      }
      if(view.status==='not_started'||view.status==='not_dispatched'){
        await transport.reconcile(input);throw Object.assign(new Error('Renderer Job did not start.'),{code:view.failureCode??'renderer_not_started',inferencePosted:false});
      }
      if(view.terminalVerified){await transport.reconcile(input);throw Object.assign(new Error('Renderer Job ended without a complete validated master.'),{code:'renderer_job_failed',inferencePosted:true});}
      // An unacknowledged Start cannot be retried. Keep the durable slot/cost
      // held and return ownership to explicit recovery, not a new request.
      if(view.status==='outcome_unknown'&&!view.executionName){
        const recovered=await transport.reconcile(input);
        if(!recovered.executionName&&Date.now()<reconciliationUntil){await wait(pollMs);view=await transport.observe(input);continue;}
        if(!recovered.executionName)throw Object.assign(new Error('Renderer Start outcome remains unknown; no automatic replay.'),{code:'outcome_unknown',inferencePosted:true});
        view=recovered;continue;
      }
      await wait(pollMs);view=await transport.observe(input);
    }
  }
  return Object.freeze({render});
}
