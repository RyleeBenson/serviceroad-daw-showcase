import {HttpError,stableJson} from './domain.mjs';

export const PRODUCTION_STAGE_RECEIPT_BYTES=64*1024;
export const PRODUCTION_STAGE_STRUCTURAL_RECEIPT_BYTES=512*1024;
/** Retain complete structural lineage under its explicit byte budget. The same
 * deterministic UTF-8 measurement is used at admission and after execution. */
export function assertProductionStageReceiptBound(operation,receipt){
 const limit=operation?.kind==='edit_composition'&&operation.parameters?.schemaVersion===3
  ?PRODUCTION_STAGE_STRUCTURAL_RECEIPT_BYTES:PRODUCTION_STAGE_RECEIPT_BYTES;
 const bytes=Buffer.byteLength(stableJson(receipt),'utf8');
 if(bytes>limit)throw new HttpError(409,'production_stage_receipt_bound',`The complete stage receipt is ${bytes} bytes and exceeds its ${limit}-byte bound. Narrow this candidate before execution; no lineage was truncated.`,{bytes,limit});
 return bytes;
}
