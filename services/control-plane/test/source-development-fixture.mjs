import {audioPlanPlanningRequest,validateAudioPlanProposal} from '../src/audio-plan-contract.mjs';
import {sourceFixture,resolveIntent} from './source-use-fixture.mjs';
export function sourceDevelopmentFixture(sourceOptions={}){
 const f=sourceFixture(sourceOptions);resolveIntent(f.record);const request=audioPlanPlanningRequest(f.record);
 const raw={schemaVersion:6,title:'Source-developed candidate',summary:'Private audition with actual full-source material and progression.',steps:[{id:'source-candidate',label:'New music',purpose:'Develop actual material under the full progression.',outputKind:'mix',dependsOn:[],source:{kind:'saved_audio',assetId:f.audioContext.sources[0].id,regionId:null,stepId:null},operation:{kind:'source_developed_recording',label:'Private candidate',requestedRole:'connected instrumental song',style:'Acoustic guitar song with developing energy and a complete ending.',instrumental:true,durationSeconds:120,admissionMode:'private_audition_candidate',semanticSourceUses:null,sourceUseObligationsSha256:null},pauseAfter:false,generationPurpose:null}]};
 const options={compile:true,planningRequest:{...request,schema:request.responseSchema},admission:f.admission,audioContext:f.audioContext,sourceUseResolution:f.record.sourceUseResolution};
 return {...f,raw,options};
}
