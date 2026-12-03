/** Pure transcription attempt identity. Importing this module has no storage,
 * credential, control-plane configuration, network or process side effects. */
import {HttpError,requireUuid,stableJson} from './domain.mjs';
const invalid=message=>new HttpError(400,'invalid_transcription_request',message);
function jsonCopy(value,label,maxBytes=1024*1024){
  const seen=new Set();
  function check(v,depth){
    if(depth>64)throw invalid(`${label} exceeds its nesting limit.`);
    if(v===null||typeof v==='string'||typeof v==='boolean'||(typeof v==='number'&&Number.isFinite(v)))return;
    if(typeof v!=='object'||seen.has(v)||(!Array.isArray(v)&&Object.getPrototypeOf(v)!==Object.prototype))throw invalid(`${label} must contain only JSON data.`);
    seen.add(v);for(const item of Object.values(v))check(item,depth+1);seen.delete(v);
  }
  check(value,0);const text=stableJson(value);
  if(Buffer.byteLength(text,'utf8')>maxBytes)throw invalid(`${label} exceeds its storage limit.`);
  return JSON.parse(text);
}
function frozen(value){if(value&&typeof value==='object'){Object.values(value).forEach(frozen);Object.freeze(value);}return value;}
function digest(value,label){if(typeof value!=='string'||!/^[a-f0-9]{64}$/i.test(value))throw invalid(`${label} must be SHA-256.`);return value.toLowerCase();}
function record(value,label){if(!value||Array.isArray(value)||typeof value!=='object')throw invalid(`${label} must be a JSON object.`);return jsonCopy(value,label);}

/** Identity is built by the server after validating original bytes and decoding.
 * It contains no signed URL, provider secret, or original waveform bytes. */
export function audioTranscriptionAttemptIdentity(input){
  if(!input||typeof input!=='object')throw invalid('A transcription input identity is required.');
  const identity={
    songId:requireUuid(input.songId,'songId'),requestId:requireUuid(input.requestId,'requestId'),
    refId:requireUuid(input.refId,'refId'),baseRevisionId:requireUuid(input.baseRevisionId,'baseRevisionId'),
    referenceSha256:digest(input.referenceSha256,'referenceSha256'),sourceSha256:digest(input.sourceSha256,'sourceSha256'),
    selection:record(input.selection,'selection'),decodedAudio:record(input.decodedAudio,'decodedAudio'),
    providerConfigSha256:digest(input.providerConfigSha256,'providerConfigSha256'),options:record(input.options??{},'options')
  };
  return frozen(identity);
}

