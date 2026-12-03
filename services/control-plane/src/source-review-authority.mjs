import {HttpError,requireUuid,sha256Hex,stableJson} from './domain.mjs';
const hash=v=>sha256Hex(stableJson(v));
const fail=m=>{throw new HttpError(409,'source_review_authority_changed',m);};
const digest=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const step=v=>typeof v==='string'&&/^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/.test(v);
export function validateSourceReviewPreviewAuthority(value){
 const fields=['version','actionId','stepId','requestId','previewId','baseRevisionId','sourceDocumentSha256','sourceSha256','mappingSha256','ownerKeySha256','purpose','authoritySha256',...(value?.version==='source-sample-preview-authority-v2'?['renderPreparationPolicy']:[])];
 if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).some(k=>!fields.includes(k))||fields.some(k=>!Object.hasOwn(value,k)))fail('Use the exact saved preview authority.');
 const {authoritySha256,...body}=value;
 if(!['source-sample-preview-authority-v1','source-sample-preview-authority-v2'].includes(value.version)||(value.version==='source-sample-preview-authority-v2'&&![null,'source-render-preparation-v1'].includes(value.renderPreparationPolicy))||value.purpose!=='preview_only'||!step(value.stepId)||authoritySha256!==hash(body))fail('The preview authority changed.');
 for(const k of ['actionId','requestId','previewId','baseRevisionId'])requireUuid(value[k],k);
 for(const k of ['sourceDocumentSha256','sourceSha256','mappingSha256','ownerKeySha256'])if(!digest(value[k]))fail('The preview evidence hash is invalid.');
 return structuredClone(value);
}
export function validateSourceReviewPreviewChoice(value){
 const fields=['version','actionId','stepId','requestId','previewId','baseRevisionId','sourceDocumentSha256','scopeStepIds','previewAuthoritySha256','profileId','definitionSha256','outputSha256','materialBindingId','ownerKeySha256','choiceSha256'];
 if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).some(k=>!fields.includes(k))||fields.some(k=>!Object.hasOwn(value,k)))fail('Use the exact saved preview choice.');
 const {choiceSha256,...body}=value;
 if(value.version!=='audio-plan-source-preview-choice-v1'||choiceSha256!==hash(body)||!step(value.stepId)||!Array.isArray(value.scopeStepIds)||!value.scopeStepIds.includes(value.stepId)||value.scopeStepIds.length>32||new Set(value.scopeStepIds).size!==value.scopeStepIds.length||value.scopeStepIds.some(id=>!step(id)))fail('The preview choice scope changed.');
 for(const k of ['actionId','requestId','previewId','baseRevisionId','materialBindingId'])requireUuid(value[k],k);
 for(const k of ['sourceDocumentSha256','previewAuthoritySha256','definitionSha256','outputSha256','ownerKeySha256'])if(!digest(value[k]))fail('The preview choice hash is invalid.');
 if(!/^source\.sample\.[0-9a-f-]{36}$/i.test(value.profileId??''))fail('The chosen source profile is invalid.');
 return structuredClone(value);
}

export function compactSourceReviewProfileCheckpoint(profile){
 if(!profile?.definition?.review)return structuredClone(profile);
 const d=profile.definition,keys=['version','songId','ownerKeySha256','source','mapping','review','selectionPolicy','definitionSha256','baseProfileVersion','renderPreparationPolicy'];
 return {...structuredClone(profile),definition:Object.fromEntries(keys.filter(k=>d[k]!==undefined).map(k=>[k,structuredClone(d[k])]))};
}
export function compactSourceReviewPublicationProfile(profile){
 if(!profile?.sourceSampleDefinition?.review)return structuredClone(profile);
 const {sourceSampleDefinition,...rest}=profile;
 return {...structuredClone(rest),sourceSampleDefinitionRef:{profileId:profile.id,definitionSha256:sourceSampleDefinition.definitionSha256,ownerKeySha256:sourceSampleDefinition.ownerKeySha256}};
}
