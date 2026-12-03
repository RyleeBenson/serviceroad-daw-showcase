"""Strict experimental source-development wire/admission boundary.

An admission hash supplied by the trusted coordinator is the root of trust, not
an untrusted JSON claim or an invented budget. Validation never reserves funds,
creates policy, dispatches a cloud execution, or settles unknown charges.
"""
from __future__ import annotations
import datetime as dt
import hashlib
import json
import math
import pathlib
import re
from blob_checkpoint import safe_relative, MAX_SOURCE_BYTES

OPERATION = 'source_developed_recording'
REQUEST_SCHEMA = 'serviceroad.source-developed.request.v1'
ADMISSION_SCHEMA = 'serviceroad.source-developed.admission.v1'
MAX_REQUEST_BYTES = 4 * 1024 * 1024
MAX_EVIDENCE_BYTES = 16 * 1024 * 1024
MODEL_FILES = {
 'yue2-semantic-tokenizer-0.7B-v1.0-F16.gguf': ('e0005d6ea838e444c83561609624f85a0c0f6fc703bade2e477eb034a327a0cc',1352153056),
 'yue2-3.6B-v1.0-Q8_0.gguf': ('db3fa40df040288a41802f2af6df62e63a7e985b026ea60d1e0cdfc36469ad79',3909744064),
 'yue2-qwen.tiktoken': ('b2b1b8dfb5cc5f024bafc373121c6aba3f66f9a5a0269e243470a1de16a33186',2561218),
 'yue2-vae-v1.0-F16.gguf': ('b6d8d30e69ce997b50f25dbbdd610e9ac7e118bbda91af336550862a6d1aab1f',265190208),
}
RUNTIME_KEYS = {'imageDigest','engineSha256','semanticEngineSha256','templateSha256',
 'hostManifestSha256','nativeSourceCommit','deadlineSeconds','threads','device','attention','narSteps'}


def require(ok, message):
    if not ok: raise ValueError(message)


def integer(value, name, lo=0, hi=9007199254740991):
    require(type(value) is int and lo <= value <= hi, f'{name} must be integer in {lo}..{hi}')
    return value


def digest(value, name):
    require(isinstance(value,str) and re.fullmatch(r'[0-9a-f]{64}', value), name + ' must be lowercase SHA-256')
    return value


def uuid(value, name):
    require(isinstance(value,str) and re.fullmatch(r'[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}', value), name+' must be canonical UUID')
    return value


def text(value, name, maximum=4096, nonempty=True):
    require(isinstance(value,str) and (not nonempty or value.strip()) and len(value.encode('utf-8')) <= maximum and '\x00' not in value,
            name+' must be bounded UTF-8 text')
    return value


def exact_keys(value, keys, name):
    require(isinstance(value,dict) and set(value)==set(keys), name+' has missing or unknown fields')


def parse_json(raw, maximum=MAX_REQUEST_BYTES):
    require(len(raw)<=maximum, 'JSON exceeds declared byte bound')
    def pairs(items):
        result={}
        for key,value in items:
            require(key not in result, 'duplicate JSON object key')
            result[key]=value
        return result
    def invalid(value): raise ValueError('nonfinite JSON value')
    result=json.loads(raw,object_pairs_hook=pairs,parse_constant=invalid)
    _json_value_valid(result)
    return result


class NumberLexeme(str):
    """Number token from exact received coordinator JSON; never a float repr."""


def _json_value_valid(value):
    if isinstance(value,str):
        require(not any(0xd800<=ord(c)<=0xdfff for c in value),'lone Unicode surrogate is forbidden')
    elif type(value) is float:
        require(math.isfinite(value),'nonfinite JSON number')
    elif isinstance(value,list):
        for item in value:_json_value_valid(item)
    elif isinstance(value,dict):
        for key,item in value.items():_json_value_valid(key);_json_value_valid(item)


def wire_tree(raw):
    # Parsing regular JSON first validates finite numbers, duplicate keys and
    # Unicode. A separate lexical tree keeps ALL number spellings unchanged.
    parsed=parse_json(raw)
    def pairs(items):
        result={}
        for key,value in items:
            require(key not in result,'duplicate JSON object key')
            result[key]=value
        return result
    return json.loads(raw,parse_int=NumberLexeme,parse_float=NumberLexeme,object_pairs_hook=pairs)


def canonical_json(value):
    if isinstance(value,NumberLexeme):return str(value)
    if value is None:return 'null'
    if value is True:return 'true'
    if value is False:return 'false'
    if isinstance(value,str):
        _json_value_valid(value)
        return json.dumps(value,ensure_ascii=False,separators=(',',':'))
    if type(value) is int:
        integer(value,'non-wire canonical integer',-9007199254740991)
        return str(value)
    # Float objects have already lost their original JavaScript representation.
    # Refuse to invent it. Production signed objects MUST use wire_tree(raw).
    require(type(value) is not float,'canonical hashing requires original wire number lexemes, not Python float')
    if isinstance(value,list):return '['+','.join(canonical_json(x) for x in value)+']'
    require(isinstance(value,dict) and all(isinstance(k,str) for k in value),'non-JSON value')
    keys=sorted(value,key=lambda x:x.encode('utf-16-be'))
    return '{'+','.join(canonical_json(k)+':'+canonical_json(value[k]) for k in keys)+'}'


def object_hash(value):
    return hashlib.sha256(canonical_json(value).encode()).hexdigest()


def timestamp(value,name):
    require(isinstance(value,str) and re.fullmatch(r'\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|\+00:00)',value),name+' must be UTC RFC3339')
    parsed=dt.datetime.fromisoformat(value.replace('Z','+00:00'))
    return parsed


def artifact(value,name,maximum):
    exact_keys(value,{'path','sha256','byteCount'},name)
    require(value['path'].startswith('inputs/'),name+' must be under inputs/')
    safe_relative(value['path']);digest(value['sha256'],name+'.sha256')
    integer(value['byteCount'],name+'.byteCount',1,maximum)
    return value


def source(value,name,canonical=False):
    keys={'assetId','sha256','sampleCount','sampleRateHz','channels','region'}
    if canonical: keys|={'path','byteCount'}
    exact_keys(value,keys,name)
    uuid(value['assetId'],name+'.assetId');digest(value['sha256'],name+'.sha256')
    integer(value['sampleCount'],name+'.sampleCount',1)
    integer(value['sampleRateHz'],name+'.sampleRateHz',1,384000)
    integer(value['channels'],name+'.channels',1,2)
    exact_keys(value['region'],{'startSample','endSample','sampleRateHz'},name+'.region')
    for key,item in value['region'].items(): integer(item,name+'.region.'+key)
    require(value['region']=={'startSample':0,'endSample':value['sampleCount'],'sampleRateHz':value['sampleRateHz']},name+' must cover the exact complete original source')
    if canonical:
        artifact({k:value[k] for k in ('path','sha256','byteCount')},name,MAX_SOURCE_BYTES)
        require(value['sampleRateHz']==48000 and value['sampleCount']>=48000,'canonical source must be48k and at least1s')
        require(value['byteCount'] >= 44+4*value['channels']*value['sampleCount'],'canonical source byte count is too small for full float32 PCM')
    return value


def source_dispatch(proof,primary,reference,wire_proof):
    require(isinstance(proof,dict) and proof.get('version')=='source-use-dispatch-v1','bound source-use dispatch required')
    digest(proof.get('dispatchSha256'),'dispatchSha256')
    body={k:v for k,v in wire_proof.items() if k!='dispatchSha256'}
    require(object_hash(body)==proof['dispatchSha256'],'source-use dispatch canonical hash mismatch')
    require(proof.get('sourceOperation')==OPERATION and proof.get('actionKind')==OPERATION and proof.get('inputType')=='source_development','source-use operation/action/input mismatch')
    for name in ('inputSha256','planSha256'):digest(proof.get(name),name)
    require(object_hash(wire_proof.get('plan'))==proof['planSha256'],'source-use plan hash mismatch')
    obligations=proof.get('obligations')
    require(isinstance(obligations,dict) and obligations.get('scope')=='generative_source_development','source-development obligations required')
    require(obligations.get('output')=={'separateRecording':True,'originalsUnchanged':True},'output must be separate and originals unchanged')
    require(object_hash({k:v for k,v in wire_proof['obligations'].items() if k!='obligationsSha256'})==obligations.get('obligationsSha256'),'source obligation hash mismatch')
    uses=obligations.get('sources')
    require(isinstance(uses,list) and len(uses)==2,'exactly one complete material source and one complete progression reference required')
    for identity,role,relationship in ((primary,'generator_waveform_codes','development'),(reference,'timed_progression_control','progression_control')):
        matches=[x for x in uses if x.get('sourceIdentity',{}).get('assetId')==identity['assetId']]
        require(len(matches)==1,'source obligation identity absent or duplicated')
        use=matches[0]; expected={'assetId':identity['assetId'],'sha256':identity['sha256'],'sampleCount':identity['sampleCount'],**identity['region']}
        require(all(use['sourceIdentity'].get(k)==v for k,v in expected.items()),'source obligation complete scope differs from wire')
        require(use.get('requiredUse')==role and use.get('relationship')==relationship,'source obligation musical relationship differs')
        if role=='timed_progression_control':require(use.get('timedProgressionRequired') is True,'whole reference timed progression obligation absent')
    authority=proof.get('authority')
    require(isinstance(authority,dict) and object_hash({k:v for k,v in wire_proof['authority'].items() if k!='authoritySha256'})==authority.get('authoritySha256'),'authority hash mismatch')
    require(object_hash(wire_proof.get('sourceSelection'))==authority.get('sourceContextSha256'),'source selection authority mismatch')
    require(obligations.get('requestSha256')==authority.get('requestSha256'),'owner request authority mismatch')
    resolution=proof.get('sourceUseResolution')
    require(isinstance(resolution,dict),'independently retained owner source intent resolution required')
    # The coordinator validates intent inference and action input against the
    # saved parent. Native host never reinterprets natural-language intent.
    steps=proof['plan'].get('steps',[])
    step=[x for x in steps if x.get('id')==proof.get('stepId')]
    require(len(step)==1 and step[0].get('operation',{}).get('kind')==OPERATION,'bound source-development step missing')
    return object_hash(wire_proof)


def validate_request(request, wire_bytes):
    require(isinstance(wire_bytes,bytes) and parse_json(wire_bytes)==request,
            'request must be derived from its exact admitted wire bytes')
    lexical=wire_tree(wire_bytes)
    keys={'schemaVersion','operation','qualification','jobId','sourceUseDispatch','inputs','style','lyrics','sampling','finalMinNewCodes','runtime'}
    if 'checkpointReuse' in request:
        keys.add('checkpointReuse')
        reuse=request['checkpointReuse']
        exact_keys(reuse,{'jobId','requestSha256','admissionSha256','publicationSha256','publicationByteCount','authorization','sourceBinding'},'checkpointReuse')
        exact_keys(reuse['authorization'],{'sameOwnerVerified','sameSongVerified','songId','authorizationReceiptSha256'},'checkpointReuse.authorization')
        require(reuse['authorization']['sameOwnerVerified'] is True and reuse['authorization']['sameSongVerified'] is True,'coordinator same-owner/same-Song reuse authorization required')
        uuid(reuse['authorization']['songId'],'reuse authorized songId');digest(reuse['authorization']['authorizationReceiptSha256'],'reuse authorization receipt hash')
        exact_keys(reuse['sourceBinding'],{'primaryOriginal','canonicalSource','encoder'},'checkpointReuse.sourceBinding')
        source(reuse['sourceBinding']['primaryOriginal'],'reused primary original');source(reuse['sourceBinding']['canonicalSource'],'reused canonical source')
        exact_keys(reuse['sourceBinding']['encoder'],{'engineSha256','semanticTokenizerSha256','nativeSourceCommit','hostManifestSha256'},'reused encoder binding')
        for key in ('engineSha256','semanticTokenizerSha256','hostManifestSha256'):digest(reuse['sourceBinding']['encoder'][key],'reuse encoder '+key)
        uuid(reuse['jobId'],'prior encoding jobId')
        require(reuse['jobId']!=request.get('jobId'),'reuse must identify a previous distinct immutable job')
        for name in ('requestSha256','admissionSha256','publicationSha256'):digest(reuse[name],'checkpointReuse.'+name)
        integer(reuse['publicationByteCount'],'checkpointReuse.publicationByteCount',1,MAX_REQUEST_BYTES)
    exact_keys(request,keys,'request')
    require(request['schemaVersion']==REQUEST_SCHEMA and request['operation']==OPERATION and request['qualification']=='experimental_unqualified','unsupported or misqualified operation')
    uuid(request['jobId'],'jobId')
    exact_keys(request['inputs'],{'primaryOriginal','canonicalSource','referenceOriginal','conversionEvidence','listeningEvidence','progressionMap'},'inputs')
    inputs=request['inputs']
    source(inputs['primaryOriginal'],'primaryOriginal');source(inputs['referenceOriginal'],'referenceOriginal');source(inputs['canonicalSource'],'canonicalSource',True)
    require(inputs['canonicalSource']['assetId']==inputs['primaryOriginal']['assetId'],'canonical source must bind same original asset')
    require(inputs['referenceOriginal']['assetId']!=inputs['primaryOriginal']['assetId'],'material and progression reference must be distinct immutable sources')
    for name in ('conversionEvidence','listeningEvidence','progressionMap'):artifact(inputs[name],name,MAX_EVIDENCE_BYTES)
    paths=[inputs[name]['path'] for name in ('canonicalSource','conversionEvidence','listeningEvidence','progressionMap')]
    require(len(set(paths))==len(paths),'input artifact paths may not alias')
    dispatch_sha=source_dispatch(request['sourceUseDispatch'],inputs['primaryOriginal'],inputs['referenceOriginal'],lexical['sourceUseDispatch'])
    action_input={'type':'source_development','body':{k:v for k,v in lexical.items() if k!='sourceUseDispatch'}}
    require(object_hash(action_input)==request['sourceUseDispatch']['inputSha256'],'compiler action.input hash differs from exact native wire body')
    text(request['style'],'style');text(request['lyrics'],'lyrics',16384,False)
    require(request['lyrics']=='','this experimental instrumental section route does not accept lyric text')
    sampling=request['sampling']
    exact_keys(sampling,{'seed','guidanceScale','prefillChunkTokens','temperature','topP','topK','repetitionPenalty','penaltyWindow'},'sampling')
    integer(sampling['seed'],'seed',0,2**32-1);integer(sampling['prefillChunkTokens'],'prefillChunkTokens',0,24576)
    integer(sampling['topK'],'topK',1,32768);integer(sampling['penaltyWindow'],'penaltyWindow',1,100)
    for key,lo,hi in [('guidanceScale',0,20),('temperature',0,5),('topP',.000001,1),('repetitionPenalty',.000001,10)]:
        value=sampling[key];require(type(value) in (int,float) and math.isfinite(value) and lo<=value<=hi,'invalid sampling.'+key)
    integer(request['finalMinNewCodes'],'finalMinNewCodes',1,24576)
    runtime=request['runtime'];exact_keys(runtime,RUNTIME_KEYS,'runtime')
    for key in ('engineSha256','semanticEngineSha256','templateSha256','hostManifestSha256'):digest(runtime[key],key)
    require(isinstance(runtime['imageDigest'],str) and re.fullmatch(r'[^\s@]+@sha256:[0-9a-f]{64}',runtime['imageDigest']),'immutable runtime image digest required')
    require(isinstance(runtime['nativeSourceCommit'],str) and re.fullmatch(r'[0-9a-f]{40}',runtime['nativeSourceCommit']),'native source commit required')
    integer(runtime['deadlineSeconds'],'deadlineSeconds',1,86400);integer(runtime['threads'],'threads',1,64);integer(runtime['narSteps'],'narSteps',1,64)
    require(runtime['device']=='cuda' and runtime['attention'] in ('eager','flash'),'explicit CUDA backend with no fallback required')
    if 'checkpointReuse' in request:
        reuse=request['checkpointReuse'];binding=reuse['sourceBinding']
        require(reuse['authorization']['songId']==request['sourceUseDispatch']['authority'].get('songId'),
                'prior checkpoint reuse belongs to a different Song')
        require(binding['primaryOriginal']==inputs['primaryOriginal'] and
                binding['canonicalSource']=={k:v for k,v in inputs['canonicalSource'].items() if k not in ('path','byteCount')},
                'reused complete original/canonical source identity differs')
        require(binding['encoder']=={'engineSha256':runtime['engineSha256'],
            'semanticTokenizerSha256':MODEL_FILES['yue2-semantic-tokenizer-0.7B-v1.0-F16.gguf'][0],
            'nativeSourceCommit':runtime['nativeSourceCommit'],'hostManifestSha256':runtime['hostManifestSha256']},
            'reused encoder/source-build/coverage implementation changed')
    return dispatch_sha


def validate_admission(admission,request,request_sha,dispatch_sha,*,now=None):
    keys={'schemaVersion','status','operation','taskId','policySha256','parentImmutableSha256','parentRequestSha256',
          'actionId','attemptId','jobId','nativeWireSha256','sourceUseDispatchSha256','maximumNanoUsd','reservationId',
          'reservationFingerprint','ledgerScopeId','dispatchEvidenceSha256','issuedAt','notAfter','runtimeBinding',
          'hardJobTimeoutSeconds','allocationTailAllowanceSeconds'}
    exact_keys(admission,keys,'admission')
    require(admission['schemaVersion']==ADMISSION_SCHEMA and admission['status']=='dispatched' and admission['operation']==OPERATION,
            'only one-use coordinator markDispatched admission authorizes native work')
    for key in ('taskId','actionId','attemptId','jobId','ledgerScopeId'):uuid(admission[key],key)
    for key in ('policySha256','parentImmutableSha256','parentRequestSha256','nativeWireSha256','sourceUseDispatchSha256','reservationId','reservationFingerprint','dispatchEvidenceSha256'):digest(admission[key],key)
    require(admission['jobId']==request['jobId'] and admission['nativeWireSha256']==request_sha and admission['sourceUseDispatchSha256']==dispatch_sha,'financial admission request/job/source-use binding mismatch')
    proof=request['sourceUseDispatch']
    authority=proof['authority']
    intent_input=proof.get('sourceUseResolution',{}).get('attempt',{}).get('request',{}).get('input',{})
    require(isinstance(authority.get('actionId'),str) and admission['actionId'].lower()==authority['actionId'].lower(),
            'financial parent audio-plan action mismatch')
    require(admission['parentImmutableSha256']==intent_input.get('immutableSha256'),
            'financial immutable parent differs from retained source-intent attempt')
    require(admission['parentRequestSha256']==authority['requestSha256']==intent_input.get('requestSha256'),
            'financial admission parent request mismatch')
    integer(admission['maximumNanoUsd'],'maximumNanoUsd',1)
    require(admission['runtimeBinding']==request['runtime'],'financial runtime binding differs from exact wire')
    integer(admission['hardJobTimeoutSeconds'],'hardJobTimeoutSeconds',1,86400)
    integer(admission['allocationTailAllowanceSeconds'],'allocationTailAllowanceSeconds',1,86400)
    require(request['runtime']['deadlineSeconds']<admission['hardJobTimeoutSeconds'],'runner deadline must leave a positive retention gap before hard job timeout')
    issued=timestamp(admission['issuedAt'],'issuedAt');expires=timestamp(admission['notAfter'],'notAfter')
    now=now or dt.datetime.now(dt.timezone.utc)
    require(issued<=now<expires,'admission is future-dated or expired')
    require(issued<expires and (expires-issued).total_seconds()<=86400,'invalid bounded admission window')
    return min(request['runtime']['deadlineSeconds'],(expires-now).total_seconds())
