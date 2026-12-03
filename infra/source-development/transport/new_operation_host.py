#!/usr/bin/env python3
"""Actual experimental host: full encoding checkpoint -> NEW sections -> NAR/VAE.

A separately deployed entrypoint. It never imports or replaces the accepted
reconstruction/continuation transport, never authorizes its own cloud job and
never treats native process success as musical/owner acceptance.
"""
from __future__ import annotations
import datetime as dt
import hashlib
import json
import math
import os
import pathlib
import re
import signal
import struct
import sys
import time

HERE=pathlib.Path(__file__).resolve().parent
sys.path.insert(0,str(HERE.parent/'python'))
from blob_checkpoint import (BlobStore,Deadline,EncodingPublisher,MAX_BLOB_BYTES,
    MAX_SOURCE_BYTES,checked_path,file_identity,write_json_new,write_new,open_immutable)
from request_contract import (OPERATION,MODEL_FILES,MAX_REQUEST_BYTES,MAX_EVIDENCE_BYTES,
    require,integer,digest,parse_json,validate_request,validate_admission,object_hash)
from tokenization_checkpoint import (run_tokenization_checkpoint,run_bounded,
    load_accepted_wave_inspector,ACCEPTED_RUNNER_SHA256)
from whole_source_accounting import (SourceIdentity,canonical_extent,
    validate_progression_map,token_count_from_canonical)

HOST_FILES={'transport/blob_checkpoint.py','transport/request_contract.py','transport/new_operation_host.py',
            'python/tokenization_checkpoint.py','python/whole_source_accounting.py','python/source_development_manifest.py'}
CODEC_OFFSET=151853


def source_identity(value):
    return SourceIdentity(value['sha256'],value['sampleCount'],value['sampleRateHz'],value['channels'])


def read_json(path, maximum=MAX_REQUEST_BYTES):
    with open_immutable(path) as (stream,before):
        require(before.st_size<=maximum,'JSON artifact exceeds byte limit')
        return parse_json(stream.read(),maximum)


def match_file(path, expected, gate, maximum=None):
    observed=file_identity(path,gate,maximum)
    require(observed=={'sha256':expected['sha256'],'byteCount':expected['byteCount']},'file identity mismatch: '+pathlib.Path(path).name)
    return observed


def verify_runtime(root, request, models_dir, gate, accepted_runner_path):
    """Check an immutable deployed source/binary roster, not caller-selected code."""
    root=pathlib.Path(root)
    manifest_path=checked_path(root,'host-manifest.json')
    identity=file_identity(manifest_path,gate,MAX_REQUEST_BYTES)
    require(identity['sha256']==request['runtime']['hostManifestSha256'],'deployed host manifest hash mismatch')
    manifest=read_json(manifest_path)
    require(manifest.get('schemaVersion')=='serviceroad.source-developed.host-manifest.v1','unsupported host manifest')
    require(manifest.get('nativeSourceCommit')==request['runtime']['nativeSourceCommit'],'deployed native source commit mismatch')
    # Actual image/template are verified by the coordinator against the cloud
    # platform. A running image cannot contain its own final digest.
    require(os.environ.get('WAVEFORM_IMAGE_DIGEST')==request['runtime']['imageDigest'],'trusted launch image digest differs from admission')
    require(os.environ.get('WAVEFORM_TEMPLATE_SHA256')==request['runtime']['templateSha256'],'trusted launch template differs from admission')
    files=manifest.get('files')
    require(isinstance(files,dict) and HOST_FILES|{'bin/srd-new-audio-stages','bin/source-developed-sections'}==set(files),'exact deployed host/binary roster required')
    require(len(files)<=128,'host manifest file roster exceeds bound')
    for relative,expected in files.items():
        require(isinstance(expected,dict) and set(expected)=={'sha256','byteCount'},'invalid host roster entry')
        digest(expected['sha256'],'host file sha256');integer(expected['byteCount'],'host file byte count',1)
        match_file(checked_path(root,relative),expected,gate)
    require((root/'transport/new_operation_host.py').resolve()==pathlib.Path(__file__).resolve(),'manifest does not describe this running host')
    engines={name:checked_path(root,relative) for name,relative in (
        ('native','bin/srd-new-audio-stages'),('semantic','bin/source-developed-sections'))}
    for name,key in (('native','engineSha256'),('semantic','semanticEngineSha256')):
        require(file_identity(engines[name],gate)['sha256']==request['runtime'][key],'runtime executable hash mismatch')
        require(os.access(engines[name],os.X_OK),'runtime file is not executable')
    require(file_identity(accepted_runner_path,gate)['sha256']==ACCEPTED_RUNNER_SHA256,'accepted WAV parser bytes changed')
    # The caller mounts models and this runtime read-only. Hash checks also run
    # before and after stages; they do not manufacture an immutable-filesystem
    # guarantee against another writer with equal privileges.
    models=pathlib.Path(models_dir)
    require(models.is_dir() and not models.is_symlink(),'models must be a real immutable caller-provided directory')
    model_stats={}
    for name,(sha,size) in MODEL_FILES.items():
        path=checked_path(models,name)
        match_file(path,{'sha256':sha,'byteCount':size},gate)
        st=path.stat();model_stats[name]=(st.st_dev,st.st_ino,st.st_size,st.st_mtime_ns,st.st_ctime_ns)
    return engines,model_stats


def check_model_stats(models, expected):
    for name,identity in expected.items():
        path=checked_path(models,name);st=path.stat()
        require((st.st_dev,st.st_ino,st.st_size,st.st_mtime_ns,st.st_ctime_ns)==identity,'immutable model changed during job')


def verify_conversion(inputs,receipt):
    """Verify immutable coordinator-attested consumption, not re-decode an asset.

    Original bytes stay in owner input storage. This worker receives the full
    canonical waveform and the coordinator's exact authenticated conversion
    receipt. The receipt must report full original frame consumption explicitly.
    """
    primary=inputs['primaryOriginal'];canonical=inputs['canonicalSource']
    require(receipt.get('schemaVersion')=='serviceroad.source-developed.canonical-lineage.v1' and
            receipt.get('status')=='complete','complete original-to-canonical receipt required')
    for key,identity in (('originalSource',primary),('canonicalSource',canonical)):
        expected={k:identity[k] for k in ('assetId','sha256','sampleCount','sampleRateHz','channels','region')}
        require(receipt.get(key)==expected,'conversion receipt '+key+' identity mismatch')
    coverage=receipt.get('originalConsumption')
    require(coverage=={'startSample':0,'endSample':primary['sampleCount'],
                      'decodedSampleCount':primary['sampleCount'],'droppedSamples':0,'paddedSamples':0},
            'conversion receipt does not attest complete original consumption')
    require(receipt.get('canonicalFramesWritten')==canonical['sampleCount'],'canonical output frame receipt mismatch')
    require(receipt.get('originalPcmLosslessClaim') is False,'canonical conversion must not claim lossless original PCM identity')
    canonical_extent(source_identity(primary),canonical['sampleCount'])
    return {'receiptSha256':inputs['conversionEvidence']['sha256'],
            'originalSha256':primary['sha256'],'originalRegion':primary['region'],
            'canonicalSha256':canonical['sha256'],'canonicalRegion':canonical['region'],
            'readbackVerified':True,'wholeOriginalConsumptionVerified':True}


def verify_listening(inputs,receipt,mapping):
    reference=inputs['referenceOriginal']
    require(receipt.get('schemaVersion')=='serviceroad.source-developed.whole-listening.v1' and
            receipt.get('status')=='complete_retained_listening_not_rhythm_qualification','retained complete listening receipt required')
    require(receipt.get('source')==reference,'listening evidence exact original identity mismatch')
    observations=receipt.get('observations')
    require(isinstance(observations,list) and observations==mapping.get('observations'),
            'progression observations differ from retained whole-reference listening')
    require(mapping.get('listeningEvidenceSha256')==inputs['listeningEvidence']['sha256'],'progression map listening artifact binding mismatch')
    require(receipt.get('exactBeatGridQualified') is False and receipt.get('musicalAcceptance') is False,
            'listening receipt must retain its unqualified timing/acceptance limits')
    return validate_progression_map(source_identity(reference),mapping)


def read_i32(path,*,raw=False,allow_empty=False):
    with open_immutable(path) as (stream,before):
        require(before.st_size%4==0 and before.st_size<=4*24576 and (before.st_size>0 or allow_empty),'invalid bounded i32 vector')
        data=stream.read()
    values=[x[0] for x in struct.iter_unpack('<i',data)]
    if raw:require(all(0<=v<32768 for v in values),'raw code artifact contains invalid/vocabulary IDs')
    return values


def native_f32(value):
    require(type(value) in (int,float) and math.isfinite(value),'native scalar must be finite numeric data')
    return struct.unpack('<f',struct.pack('<f',value))[0]


def id_hash(values):
    return hashlib.sha256(b''.join(struct.pack('<i',v) for v in values)).hexdigest()


def verify_preflight(path,request,mapping,source_count):
    result=read_json(path)
    require(result.get('status')=='preflight_only_not_inference' and result.get('prefixCacheReusePermitted') is False,'missing real-tokenizer preflight')
    rows=result.get('sections');sections=mapping['sections']
    require(isinstance(rows,list) and len(rows)==len(sections),'preflight section count mismatch')
    previous=0;total_prefill=0
    cfg=native_f32(request['sampling']['guidanceScale'])!=1
    for i,(row,section) in enumerate(zip(rows,sections)):
        size=section['endCode']-section['startCode']
        require(row.get('id')==section['id'] and row.get('seed')==request['sampling']['seed']+i and
                row.get('fullSourceTokens')==source_count and row.get('priorNewTokensUpperBound')==previous and
                row.get('maxNewFrames')==size,'preflight source/prior/control bound mismatch')
        for branch in ('positive','negative'):
            prefix=integer(row.get(branch+'TextPrefixTokens'),branch+' prefix',0,24576)
            prefill=row.get(branch+'PrefillTokensUpperBound');context=row.get(branch+'ContextTokensUpperBound')
            if branch=='negative' and not cfg:
                require(prefix==0 and prefill==0 and context==0,'unexpected CFG branch')
            else:
                require(prefix>0 and prefill==prefix+source_count+previous and context==prefill+size and context<=24576,'preflight context drops source/prior or exceeds native context')
                total_prefill+=prefill
        previous+=size
    require(result.get('newFramesMax')==previous and result.get('totalPrefillTokensUpperBound')==total_prefill,'preflight aggregate mismatch')
    require(44+8*(1920*previous-64)<=MAX_BLOB_BYTES,'new output exceeds64MiB audio cap; no slicing/truncation permitted')
    return result


def verify_semantics(root,request,mapping,checkpoint,manifest_sha,preflight):
    receipt=read_json(checked_path(root,'receipt.json'))
    require(receipt.get('status')=='semantic_generation_complete_not_acoustic_or_musical_qualification' and
            receipt.get('manifestSha256')==manifest_sha and receipt.get('sourceCodesInOutput')==0,'semantic completion lineage mismatch')
    require(receipt.get('requestedDevice')=='cuda' and receipt.get('requestedAttention')==request['runtime']['attention'] and
            receipt.get('requestedThreads')==request['runtime']['threads'],'semantic runtime receipt mismatch')
    source=read_i32(checkpoint['semanticPath'],raw=True)
    cumulative=[];artifacts=['preflight.json','receipt.json','new-only.i32'];cfg=native_f32(request['sampling']['guidanceScale'])!=1
    observations={x['id']:x for x in mapping['observations']}
    for i,section in enumerate(mapping['sections']):
        stem=f'section-{i:04d}'
        section_path=checked_path(root,stem+'.receipt.json');r=read_json(section_path)
        new=read_i32(checked_path(root,stem+'.new-only.i32'),raw=True)
        sampled=read_i32(checked_path(root,stem+'.sampled-vocabulary.i32'))
        allnew=read_i32(checked_path(root,stem+'.cumulative-new-only.i32'),raw=True)
        expected_control=(request['style']+'\nInstrumental music only; no sung or spoken vocals.\n'
            'Develop new musical material from the complete preceding source context.\n'
            f'New section {i+1} of {len(mapping["sections"])}.\n'+section['nativeStyle']+'\n'
            'Use these relative changes as musical guidance, not as an exact beat grid.\n')
        wanted={'sectionId':section['id'],'sourceCodesInOutput':0,'semanticLoraAdapters':[],
          'operation':'experimental_causal_full_source_prefix_new_semantics','trainedReferenceChannel':False,
          'musicalQualification':False,'controlClaim':'prompt_conditioned_best_effort','timingClaim':'codec_clock_not_exact_musical_onsets',
          'controlText':expected_control,'controlTextSha256':hashlib.sha256(expected_control.encode()).hexdigest(),
          'nativeStyleSha256':hashlib.sha256(section['nativeStyle'].encode()).hexdigest(),
          'primaryContentSha256':request['inputs']['primaryOriginal']['sha256'],
          'primaryCoverageReceiptSha256':checkpoint['receiptSha256'],
          'referenceContentSha256':request['inputs']['referenceOriginal']['sha256'],
          'evidenceReceiptSha256':request['inputs']['listeningEvidence']['sha256'],
          'primaryRawCodesSha256':checkpoint['semanticSha256'],'priorNewRawCodesSha256':id_hash(cumulative),
          'newRawCodesSha256':id_hash(new),'sampledVocabularyIdsSha256':id_hash(sampled),'cumulativeNewRawCodesSha256':id_hash(allnew),
          'fullSourceTokens':len(source),'priorNewTokens':len(cumulative),'generatedCodecFrames':len(new),'cumulativeGeneratedCodecFrames':len(allnew),
          'semanticCheckpointSha256':MODEL_FILES['yue2-3.6B-v1.0-Q8_0.gguf'][0],
          'tokenizerSha256':MODEL_FILES['yue2-qwen.tiktoken'][0],'nativeSourceCommit':request['runtime']['nativeSourceCommit'],
          'seed':request['sampling']['seed']+i,
          'prefillChunkTokens':request['sampling']['prefillChunkTokens'],
          'effectiveMaxTokens':section['endCode']-section['startCode'],
          'effectiveMinTokens':section['endCode']-section['startCode'] if i+1<len(mapping['sections']) else request['finalMinNewCodes'],
          'observations':[{k:observations[x][k] for k in ('id','startSample','endSample','evidenceExcerpt','uncertainty')} for x in section['observationIds']]}
        require(all(r.get(k)==v for k,v in wanted.items()),'native semantic section receipt differs from actual bound lineage/control')
        require(native_f32(r.get('guidanceScale'))==native_f32(request['sampling']['guidanceScale']),'native guidance float32 binding mismatch')
        require(sampled==[CODEC_OFFSET+x for x in new] and allnew==cumulative+new,'semantic artifacts do not contain only new sampled IDs')
        require(wanted['effectiveMinTokens']<=len(new)<=wanted['effectiveMaxTokens'],'native output outside exact section budget')
        require(type(r.get('reachedMusicEnd')) is bool and r.get('codecBudgetBoundary') is not r['reachedMusicEnd'],'invalid section ending receipt')
        require((r['reachedMusicEnd'] and len(new)<wanted['effectiveMaxTokens']) or
                (not r['reachedMusicEnd'] and len(new)==wanted['effectiveMaxTokens']),'native end-token/budget mismatch')
        suffix=[CODEC_OFFSET+x for x in source+cumulative]
        for branch in ('positive','negative'):
            prefix_name=stem+'.'+branch+'-prefix.i32'
            if branch=='negative' and not cfg:
                require(not (root/prefix_name).exists() and r.get('negativePrefixIdsSha256')=='' and r.get('negativePrefillTokens')==0,'unexpected negative branch artifacts')
                continue
            prefix=read_i32(checked_path(root,prefix_name))
            n=r.get(branch+'TextPrefixTokens')
            require(type(n) is int and n>0 and prefix[n:]==suffix and len(prefix)==n+len(suffix),'section prefix does not include exact full source plus all prior NEW codes')
            require(id_hash(prefix)==r.get(branch+'PrefixIdsSha256') and len(prefix)==r.get(branch+'PrefillTokens'),'prefix byte/hash receipt mismatch')
            require(n==preflight['sections'][i][branch+'TextPrefixTokens'],'generation prefix count differs from real-tokenizer preflight')
            artifacts.append(prefix_name)
        cumulative=allnew
        artifacts += [stem+x for x in ('.receipt.json','.new-only.i32','.sampled-vocabulary.i32','.cumulative-new-only.i32')]
    final=read_i32(checked_path(root,'new-only.i32'),raw=True)
    require(final==cumulative and receipt.get('newOnlyCodeCount')==len(final) and receipt.get('newOnlyCodesSha256')==id_hash(final) and receipt.get('sections')==len(mapping['sections']),'final semantic vector/receipt mismatch')
    require({str(p.relative_to(root)) for p in root.rglob('*') if p.is_file()}==set(artifacts),'unexpected semantic output artifact')
    return receipt,artifacts


def verify_floats(path,expected_count,gate):
    require(file_identity(path,gate,MAX_BLOB_BYTES)['byteCount']==expected_count*4,'latent float shape mismatch')
    with open_immutable(path) as (stream,_):
        for data in iter(lambda:stream.read(1024*1024),b''):
            gate.check();require(all(math.isfinite(x[0]) for x in struct.iter_unpack('<f',data)),'nonfinite latent/audio sample')


def verify_wav(path,count,inspect,gate):
    identity=file_identity(path,gate,MAX_BLOB_BYTES);info=inspect(path)
    require((info['sampleRateHz'],info['channels'],info['bits'],info['kind'],info['sampleCount'])==(48000,2,32,3,1920*count-64),'new waveform has invalid exact decoder dimensions')
    with open_immutable(path) as (stream,_):
        stream.seek(info['dataOffset']);remaining=info['dataBytes']
        while remaining:
            gate.check();data=stream.read(min(1024*1024,remaining));require(bool(data),'truncated new audio')
            require(all(math.isfinite(x[0]) for x in struct.iter_unpack('<f',data)),'new audio contains nonfinite samples')
            remaining-=len(data)
    return {**identity,'sampleCount':info['sampleCount'],'sampleRateHz':48000,'channels':2,'sourcePrefixFramesInOutput':0}


def reuse_checkpoint(*,root,request,store,publisher,gate):
    """Rehydrate only an exact separately admitted, remotely verified checkpoint.

    Reuse does not mean retrying an uncertain write. All old reads must match
    the complete publication marker, source dimensions, model and engine pins;
    the new job creates one new lineage marker only after every byte verifies.
    """
    reuse=request['checkpointReuse'];job=reuse['jobId'];canonical=request['inputs']['canonicalSource']
    publication_expected={'sha256':reuse['publicationSha256'],'byteCount':reuse['publicationByteCount']}
    marker_bytes=store.read_prior_blob(job,'checkpoint/encoding-publication.json',expected=publication_expected,maximum=MAX_REQUEST_BYTES)
    marker=parse_json(marker_bytes)
    require(marker.get('schemaVersion')=='serviceroad.experimental.encoding-publication.v1' and
            marker.get('status')=='complete_encoding_durable_not_music_qualified' and marker.get('readbackVerified') is True,
            'prior checkpoint is not a complete verified encoding publication')
    binding=marker.get('binding',{})
    require(binding.get('jobId')==job and binding.get('operation')==OPERATION and
            binding.get('requestSha256')==reuse['requestSha256'] and binding.get('admissionSha256')==reuse['admissionSha256'],
            'prior checkpoint publication belongs to different admitted work')
    # Deliberately support only a native encoding publication as the origin,
    # not an unbounded chain of nested reuse markers.
    require('reusedFrom' not in marker,'reuse must name the original encoding publication, not a chained reuse marker')
    require(marker.get('sourceBinding')==reuse['sourceBinding']==publisher.source_binding,'prior publication full source/model/engine lineage differs')
    artifacts=marker.get('artifacts')
    limits={'encoded/semantic.i32':4*token_count_from_canonical(canonical['sampleCount']),
            'encoded/tokenizer-input-mono24.f32':4*(canonical['sampleCount']//2),'tokenize.log':MAX_EVIDENCE_BYTES}
    require(isinstance(artifacts,list) and len(artifacts)==3 and {x.get('path') for x in artifacts}==set(limits),
            'prior encoding does not bind the exact three complete artifacts')
    rows=artifacts+[marker.get('receipt')]
    require(isinstance(rows[-1],dict) and rows[-1].get('path')=='checkpoint/encoding-checkpoint.json',
            'prior checkpoint receipt has an unexpected path')
    local=pathlib.Path(root)/'encoding';local.mkdir(mode=0o700,exist_ok=False);(local/'encoded').mkdir(mode=0o700)
    new_rows=[];new_receipt=None
    for row in rows:
        logical=row['path']
        receipt_row=logical=='checkpoint/encoding-checkpoint.json'
        local_name='encoding-checkpoint.json' if receipt_row else logical
        digest(row.get('sha256'),'prior artifact sha256');integer(row.get('byteCount'),'prior artifact byte count',1)
        maximum=MAX_REQUEST_BYTES if receipt_row else limits[logical]
        require(row['byteCount']<=maximum and row.get('readbackVerified') is True,'prior artifact exceeds exact source/evidence size')
        if logical!='tokenize.log' and not receipt_row:require(row['byteCount']==maximum,'prior complete source artifact has wrong dimensions')
        parts=row.get('parts')
        require(isinstance(parts,list) and 1<=len(parts)<=16,'bounded complete prior artifact parts required')
        offset=0;data_hash=hashlib.sha256();target=checked_path(local,local_name,must_exist=False)
        fd=os.open(target,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o600)
        readback_parts=[]
        with os.fdopen(fd,'wb') as output:
            for index,part in enumerate(parts):
                expected_path=('checkpoint/'+logical if not receipt_row else logical)
                if len(parts)>1:expected_path+=f'.part-{index:06d}'
                require(part.get('path')==expected_path and part.get('offsetBytes')==offset and part.get('readbackVerified') is True,
                        'prior artifact part path/order mismatch')
                integer(part.get('byteCount'),'part byte count',1,MAX_BLOB_BYTES);digest(part.get('sha256'),'part hash')
                require(offset+part['byteCount']<=row['byteCount'],'prior part exceeds logical artifact size')
                data=store.read_prior_blob(job,part['path'],expected={'sha256':part['sha256'],'byteCount':part['byteCount']})
                output.write(data);data_hash.update(data);offset+=len(data)
                readback_parts.append({**part,'storageJobId':job})
            output.flush();os.fsync(output.fileno())
        require(offset==row['byteCount'] and data_hash.hexdigest()==row['sha256'],'prior full artifact ordered hash mismatch')
        completed={**row,'parts':readback_parts,'storageJobId':job}
        if receipt_row:new_receipt=completed
        else:new_rows.append(completed)
    receipt=read_json(local/'encoding-checkpoint.json')
    require(new_receipt['sha256']==marker.get('receiptSha256') and
            receipt.get('canonicalSource')=={'sha256':canonical['sha256'],'region':canonical['region'],'channels':canonical['channels']},
            'reused encoding source bytes or whole scope differs')
    require(receipt.get('nativeStagesSha256')==request['runtime']['engineSha256'] and
            receipt.get('semanticTokenizerSha256')==MODEL_FILES['yue2-semantic-tokenizer-0.7B-v1.0-F16.gguf'][0],
            'reused encoder binary or tokenizer model differs')
    ack={'schemaVersion':'serviceroad.experimental.encoding-publication.v1','status':'complete_encoding_durable_not_music_qualified',
         'binding':publisher.binding,'sourceBinding':publisher.source_binding,'receiptSha256':marker['receiptSha256'],'receipt':new_receipt,
         'artifacts':new_rows,'readbackVerified':True,'reusedFrom':reuse}
    # Validate all coverage bytes before creating the new publication marker.
    validation_ack={**ack,'publicationReceipt':{'path':'checkpoint/encoding-publication.json',**publication_expected,
                                               'storageJobId':job,'readbackVerified':True}}
    result={'receiptPath':str(local/'encoding-checkpoint.json'),'receiptSha256':marker['receiptSha256'],
            'semanticPath':str(local/'encoded/semantic.i32'),'semanticSha256':receipt['coverage']['codesSha256'],
            'coverage':receipt['coverage'],'durableCheckpoint':validation_ack}
    from source_development_manifest import _verified_checkpoint
    _verified_checkpoint(result)
    write_json_new(local/'encoding-publication.json',ack)
    marker_readback=store.publish_file('checkpoint/encoding-publication.json',local/'encoding-publication.json')
    publisher.completed={**ack,'publicationReceipt':marker_readback}
    result['durableCheckpoint']=publisher.completed
    write_json_new(local/'encoding-checkpoint-ack.json',publisher.completed)
    return result


def run_pipeline(*,root,request,request_sha,admission,admission_sha,store,gate,runtime_root,models_dir,accepted_runner_path):
    """Invoked only after exact downloaded request/admission integrity checks."""
    root=pathlib.Path(root);models=pathlib.Path(models_dir)
    raw_request=(root/'request.json').read_bytes()
    raw_admission=(root/'admission.json').read_bytes()
    require(hashlib.sha256(raw_request).hexdigest()==request_sha and hashlib.sha256(raw_admission).hexdigest()==admission_sha,
            'local request/admission bytes differ from expected immutable hashes')
    require(parse_json(raw_admission)==admission,'parsed admission differs from exact immutable artifact')
    dispatch_sha=validate_request(request,raw_request)
    allowed=validate_admission(admission,request,request_sha,dispatch_sha)
    gate.end=min(gate.end,time.monotonic()+allowed);gate.check()
    binding={'jobId':request['jobId'],'operation':OPERATION,'requestSha256':request_sha,
             'admissionSha256':admission_sha,'sourceUseDispatchSha256':dispatch_sha}
    source_binding={'primaryOriginal':request['inputs']['primaryOriginal'],
        'canonicalSource':{k:v for k,v in request['inputs']['canonicalSource'].items() if k not in ('path','byteCount')},
        'encoder':{'engineSha256':request['runtime']['engineSha256'],
                   'semanticTokenizerSha256':MODEL_FILES['yue2-semantic-tokenizer-0.7B-v1.0-F16.gguf'][0],
                   'nativeSourceCommit':request['runtime']['nativeSourceCommit'],
                   'hostManifestSha256':request['runtime']['hostManifestSha256']}}
    publisher=EncodingPublisher(store,binding=binding,source_binding=source_binding)
    stages=[];completed_artifacts=[];checkpoint=None
    logs=root/'logs';logs.mkdir(exist_ok=False)
    def run(name,command):
        gate.check();check_model_stats(models,model_stats)
        result=run_bounded([str(x) for x in command],logs/(name+'.log'),gate.end,gate.cancel_requested)
        gate.check();check_model_stats(models,model_stats)
        file_identity(logs/(name+'.log'),gate,MAX_BLOB_BYTES)
        if name in ('semantic-generate','flow-generated','decode-new'):
            observed=re.findall(r'^\[yue2\] backend: (CUDA[^\r\n]{0,200})$',(logs/(name+'.log')).read_text(),re.M)
            require(bool(observed),'native stage did not report an observed CUDA backend: '+name)
            result['observedCudaBackends']=observed
        stages.append({'stage':name,**result})
        write_json_new(logs/(name+'.receipt.json'),{'stage':name,**result,'binding':binding})
        return result
    try:
        inputs=request['inputs']
        for name in ('canonicalSource','conversionEvidence','listeningEvidence','progressionMap'):
            match_file(checked_path(root,inputs[name]['path']),inputs[name],gate,MAX_SOURCE_BYTES if name=='canonicalSource' else MAX_EVIDENCE_BYTES)
        conversion=read_json(checked_path(root,inputs['conversionEvidence']['path']),MAX_EVIDENCE_BYTES)
        lineage=verify_conversion(inputs,conversion)
        mapping=read_json(checked_path(root,inputs['progressionMap']['path']),MAX_EVIDENCE_BYTES)
        listening=read_json(checked_path(root,inputs['listeningEvidence']['path']),MAX_EVIDENCE_BYTES)
        progression=verify_listening(inputs,listening,mapping)
        # Exact bounded publication roster, before any model work. Native receipt
        # verifier uses the same 128-artifact/512MiB aggregate contract.
        cfg=native_f32(request['sampling']['guidanceScale'])!=1
        expected_artifacts=25+2*len(mapping['observations'])+(6+int(cfg))*len(mapping['sections'])
        require(expected_artifacts<=128,'requested control schedule exceeds bounded artifact roster')
        source_count=token_count_from_canonical(inputs['canonicalSource']['sampleCount'])
        require(source_count+progression['outputCodes']<24576,'whole source plus new budget exceeds native context before prefix; no crop allowed')
        require(44+8*(1920*progression['outputCodes']-64)<=MAX_BLOB_BYTES,'requested new audio exceeds single-Blob64MiB limit')
        require(len(mapping['sections'])+request['sampling']['seed']<=2**32,'section seed overflow')
        require(1<=request['finalMinNewCodes']<=mapping['sections'][-1]['endCode']-mapping['sections'][-1]['startCode'],'invalid explicitly bound final minimum')
        engines,model_stats=verify_runtime(runtime_root,request,models,gate,accepted_runner_path)
        canonical_path=checked_path(root,inputs['canonicalSource']['path'])
        if 'checkpointReuse' in request:
            checkpoint=reuse_checkpoint(root=root,request=request,store=store,publisher=publisher,gate=gate)
        else:
            checkpoint=run_tokenization_checkpoint(canonical_path=canonical_path,canonical_identity=source_identity(inputs['canonicalSource']),
                region=inputs['canonicalSource']['region'],accepted_runner_path=accepted_runner_path,native_stages_path=engines['native'],
                native_stages_sha256=request['runtime']['engineSha256'],models_dir=models,attempt_dir=root/'encoding',
                deadline=gate.end,on_checkpoint=publisher,cancel_requested=gate.cancel_requested,threads=request['runtime']['threads'])
        # The function cannot return before all encoding bytes + receipt +
        # publication marker have completed independent remote readback.
        require(publisher.completed is not None,'encoding durability barrier missing')
        from source_development_manifest import emit_manifest
        manifest=emit_manifest(output_dir=root/'semantic-input',checkpoint=checkpoint,
            primary={**inputs['primaryOriginal'],'originalToCanonical':lineage},reference=inputs['referenceOriginal'],
            progression_map=mapping,listening_evidence_sha256=inputs['listeningEvidence']['sha256'],overall_style=request['style'],
            sampling=request['sampling'],models={'baseModelSha256':MODEL_FILES['yue2-3.6B-v1.0-Q8_0.gguf'][0],
                'textTokenizerSha256':MODEL_FILES['yue2-qwen.tiktoken'][0],'nativeSourceCommit':request['runtime']['nativeSourceCommit']},
            final_min_new_codes=request['finalMinNewCodes'])
        manifest_path=pathlib.Path(manifest['manifestPath'])
        require(manifest_path.is_relative_to(root/'semantic-input') and file_identity(manifest_path,gate)['sha256']==manifest['manifestSha256'],'emitted manifest hash/path mismatch')
        semantic_args=[engines['semantic'],manifest_path,models/'yue2-qwen.tiktoken',models/'yue2-3.6B-v1.0-Q8_0.gguf']
        run('semantic-preflight',semantic_args+[root/'semantic-preflight','--preflight-only','--threads',str(request['runtime']['threads']),'--attention',request['runtime']['attention']])
        preflight=verify_preflight(checked_path(root/'semantic-preflight','preflight.json'),request,mapping,source_count)
        # Re-check bound code bytes and exact input files before loading AR.
        require(file_identity(checkpoint['semanticPath'],gate)['sha256']==checkpoint['semanticSha256'],'source codes changed after durable checkpoint')
        run('semantic-generate',semantic_args+[root/'semantic-output','--device','cuda','--threads',str(request['runtime']['threads']),'--attention',request['runtime']['attention']])
        semantic_receipt,semantic_files=verify_semantics(root/'semantic-output',request,mapping,checkpoint,manifest['manifestSha256'],preflight)
        write_new(root/'semantic-output/style.txt',request['style'].encode())
        write_new(root/'semantic-output/lyrics.txt',request['lyrics'].encode())
        count=semantic_receipt['newOnlyCodeCount']
        native_tail=[str(request['runtime']['threads']),str(request['sampling']['seed']),str(request['runtime']['narSteps']),'cuda',request['runtime']['attention']]
        run('flow-generated',[engines['native'],'flow_generated',models,root/'semantic-output/new-only.i32',root/'flow-output']+native_tail)
        verify_floats(checked_path(root/'flow-output','latent.f32'),count*64,gate)
        acoustic_prefix=read_i32(checked_path(root/'flow-output','positive-prefix.i32'))
        # Native ordinary NAR internally may chunk. The exact log counts bind
        # only NEW semantic codes, never a source+new stream cropped afterward.
        flowlog=(logs/'flow-generated.log').read_text()
        expected=f'FLOW_RESULT requested_code_role=new_semantic_only host_lineage_verification=required lora=none prefix_tokens={len(acoustic_prefix)} new_codes={count} latent_frames={count}'
        require(flowlog.splitlines().count(expected)==1,'native NEW-code flow receipt missing or inconsistent')
        run('decode-new',[engines['native'],'decode',models,root/'flow-output/latent.f32',root/'decode-output']+native_tail)
        audio=verify_wav(checked_path(root/'decode-output','new-recording.wav'),count,load_accepted_wave_inspector(accepted_runner_path),gate)
        decoded_line=f'DECODE_RESULT new_frames={audio["sampleCount"]} source_prefix_exclusion=requires_bound_semantic_receipt stereo=true sample_rate=48000'
        require((logs/'decode-new.log').read_text().splitlines().count(decoded_line)==1,'native decoded output receipt missing')
        check_model_stats(models,model_stats)
        match_file(canonical_path,inputs['canonicalSource'],gate,MAX_SOURCE_BYTES)
        allowed_outputs={'semantic-input':{x['path'] for x in manifest['artifacts']},
            'semantic-preflight':{'preflight.json'},'semantic-output':set(semantic_files)|{'style.txt','lyrics.txt'},
            'flow-output':{'positive-prefix.i32','latent.f32'},'decode-output':{'new-recording.wav'},
            'logs':{name+suffix for name in ('semantic-preflight','semantic-generate','flow-generated','decode-new') for suffix in ('.log','.receipt.json')}}
        selected=[]
        for directory in ('semantic-input','semantic-preflight','semantic-output','flow-output','decode-output','logs'):
            actual={str(p.relative_to(root/directory)) for p in (root/directory).rglob('*') if not p.is_dir()}
            require(actual==allowed_outputs[directory],'unexpected output artifact in '+directory)
            for path in sorted((root/directory).rglob('*')):
                if path.is_dir():continue
                relative=str(path.relative_to(root));checked_path(root,relative)
                selected.append((relative,path))
        require(len(selected)==expected_artifacts and sum(p.stat().st_size for _,p in selected)<=512*1024*1024,
                'output aggregate exceeds bounded expected roster/size')
        # Every artifact is remotely read back before the final completion marker.
        # Canonical/source inputs are never placed in the generated namespace.
        for relative,path in selected:
            completed_artifacts.append(store.publish_file(relative,path))
        final={'schemaVersion':'serviceroad.source-developed.receipt.v1','status':'completed',
            'qualification':'experimental_unqualified','operation':OPERATION,'binding':binding,
            'admission':{'reservationId':admission['reservationId'],'reservationFingerprint':admission['reservationFingerprint'],
                         'maximumNanoUsd':admission['maximumNanoUsd'],'dispatchEvidenceSha256':admission['dispatchEvidenceSha256'],
                         'settledCostKnown':False},'runtime':request['runtime'],'inputs':inputs,
            'sourceUseDispatchSha256':dispatch_sha,'encodingCheckpoint':checkpoint['durableCheckpoint'],
            'semanticManifestSha256':manifest['manifestSha256'],'semanticReceiptSha256':file_identity(root/'semantic-output/receipt.json',gate)['sha256'],
            'newOnlyCodesSha256':semantic_receipt['newOnlyCodesSha256'],'newOnlyCodeCount':count,
            'sourceCodesInDecodedOutput':0,'originalsUnchanged':True,'separateRecording':True,
            'musicQualified':False,'ownerAccepted':False,'exactRhythmQualified':False,'genreOrMotifSuccessClaim':False,
            'audio':{'path':'decode-output/new-recording.wav',**audio},
            'runtimeObservation':{'requestedDevice':'cuda','nativeStageLogsRetained':True,'nativeCudaBackendObserved':True,'backendEvidence':'exact_pinned_native_backend_log_lines','actualBackendIndependentlyVerified':False,
                'gpuMemoryMeasurement':{'status':'not_measured','sampledPeakBytes':None,'trueAllocatorPeakKnown':False},
                'runtimeFeasibilityQualified':False,'processSuccessIsNotHardwareOrMusicQualification':True},
            'stages':stages,'artifacts':completed_artifacts}
        write_json_new(root/'receipt.json',final)
        final_publication=store.publish_file('receipt.json',root/'receipt.json')
        return {'status':'completed','qualification':'experimental_unqualified','jobId':request['jobId'],
                'receipt':final_publication,'encodingCheckpoint':checkpoint['durableCheckpoint']['publicationReceipt']}
    except Exception as error:
        # No success marker, no unverified audio. Preserve exact completed
        # encoding remotely even when later AR/NAR/VAE or publication fails.
        final_uncertain='receipt.json' in store.attempted
        failure={'schemaVersion':'serviceroad.source-developed.failure.v1','status':'failed',
                 'binding':binding,'qualification':'experimental_unqualified','errorType':type(error).__name__,
                 'error':str(error)[:4096],'encodingCheckpoint':publisher.completed,'stages':stages,
                 'verifiedPublishedArtifacts':completed_artifacts,'settledCostKnown':False,'retryPermitted':False,
                 'publicationOutcome':'final_receipt_uncertain_read_before_deciding' if final_uncertain else 'no_final_receipt_dispatched'}
        try:write_json_new(root/'failure.json',failure)
        except Exception:pass
        # Remain within the original total deadline. An expired/cancelled job
        # keeps local diagnostics; it does not extend paid execution for upload.
        failures=[]
        if final_uncertain:
            # The final create-only write may already be visible. Never publish
            # a contradictory later failure marker or write anything afterward.
            error.diagnostic_publication_failures=[{'path':'receipt.json','error':'final publication uncertain; only independent reads may resolve it'}]
            raise
        for path in sorted(logs.glob('*')):
            relative=str(path.relative_to(root))
            if relative in store.attempted:continue
            try:store.publish_file(relative,checked_path(root,relative))
            except Exception as upload_error:failures.append({'path':relative,'error':str(upload_error)[:512]})
        if (root/'failure.json').exists() and 'failure.json' not in store.attempted:
            try:store.publish_file('failure.json',root/'failure.json')
            except Exception as upload_error:failures.append({'path':'failure.json','error':str(upload_error)[:512]})
        error.diagnostic_publication_failures=failures
        raise


def required(name):
    value=os.environ.get(name)
    require(isinstance(value,str) and value,'missing '+name)
    return value


def main():
    # Production-only dependencies are deferred. Offline tests require neither
    # Azure credentials nor requests nor a model installation.
    import requests
    from azure.identity import ManagedIdentityCredential
    request_sha=digest(required('WAVEFORM_REQUEST_SHA256'),'request hash')
    admission_sha=digest(required('WAVEFORM_ADMISSION_SHA256'),'admission hash')
    request_blob=required('WAVEFORM_REQUEST_BLOB')
    match=re.fullmatch(r'source-development-jobs/v1/requests/([a-f0-9-]{36})/request\.json',request_blob)
    require(match is not None,'exact new-operation request namespace required')
    job_id=match.group(1)
    require(required('WAVEFORM_OUTPUT_PREFIX')==f'source-development-jobs/v1/outputs/{job_id}/','exact output prefix binding required')
    # Bootstrap deadline comes from trusted launch configuration, not a new
    # default authorization. The request/admission can only shorten it.
    seconds=float(required('WAVEFORM_RUN_TIMEOUT'))
    require(math.isfinite(seconds) and 0<seconds<=86400,'finite trusted launch deadline required')
    cancellation={'requested':False}
    def cancel(_signum,_frame):cancellation['requested']=True
    signal.signal(signal.SIGTERM,cancel);signal.signal(signal.SIGINT,cancel)
    gate=Deadline(time.monotonic()+seconds,lambda:cancellation['requested'])
    work=pathlib.Path(required('WAVEFORM_WORK_ROOT'))
    require(work.is_absolute() and work.is_dir() and not work.is_symlink(),'work root must be an existing private absolute directory')
    root=work/job_id;root.mkdir(mode=0o700,exist_ok=False)
    credential=ManagedIdentityCredential(client_id=required('WAVEFORM_CLIENT_ID'))
    session=requests.Session();session.trust_env=False
    # Disable all HTTP retry adapters explicitly. Never follow a redirect with
    # Authorization, and never print response bodies/headers or credential data.
    session.mount('https://',requests.adapters.HTTPAdapter(max_retries=0))
    store=BlobStore(account=required('WAVEFORM_STORAGE_ACCOUNT'),container=required('WAVEFORM_CONTAINER'),
                    job_id=job_id,credential=credential,session=session,gate=gate,journal_dir=root/'publication-journal')
    try:
        store.download('request.json',root/'request.json',expected_sha256=request_sha,maximum=MAX_REQUEST_BYTES)
        store.download('admission.json',root/'admission.json',expected_sha256=admission_sha,maximum=MAX_REQUEST_BYTES)
        request=read_json(root/'request.json');admission=read_json(root/'admission.json')
        dispatch_sha=validate_request(request,(root/'request.json').read_bytes())
        require(request['jobId']==job_id,'request job identity differs from storage path')
        allowed=validate_admission(admission,request,request_sha,dispatch_sha)
        require(seconds==request['runtime']['deadlineSeconds'],'launch timeout differs from exact admitted runner deadline')
        gate.end=min(gate.end,time.monotonic()+allowed)
        for name in ('canonicalSource','conversionEvidence','listeningEvidence','progressionMap'):
            entry=request['inputs'][name]
            target=checked_path(root,entry['path'],must_exist=False)
            target.parent.mkdir(mode=0o700,parents=True,exist_ok=True)
            store.download(entry['path'],target,expected_sha256=entry['sha256'],expected_bytes=entry['byteCount'],
                           maximum=MAX_SOURCE_BYTES if name=='canonicalSource' else MAX_EVIDENCE_BYTES)
            os.chmod(target,0o400)
        result=run_pipeline(root=root,request=request,request_sha=request_sha,admission=admission,admission_sha=admission_sha,
            store=store,gate=gate,runtime_root=HERE.parent,models_dir=required('WAVEFORM_MODELS'),
            accepted_runner_path=required('WAVEFORM_ACCEPTED_RUNNER'))
        print(json.dumps(result,sort_keys=True));return 0
    finally:
        credential.close();session.close()


if __name__=='__main__':
    try:raise SystemExit(main())
    except Exception as error:
        print('source-developed host: '+type(error).__name__+': '+str(error),file=sys.stderr)
        raise SystemExit(2)
