#!/usr/bin/env python3
"""Assemble a fresh hash-locked image context locally. Never build or dispatch."""
import argparse,hashlib,io,json,pathlib,re,tarfile

ROOT=pathlib.Path(__file__).resolve().parents[1]
HOST=('transport/blob_checkpoint.py','transport/request_contract.py','transport/new_operation_host.py',
      'python/tokenization_checkpoint.py','python/whole_source_accounting.py','python/source_development_manifest.py')
NATIVE=('CMakeLists.txt','semantic/CMakeLists.txt','semantic/source_developed_sections.h',
        'semantic/source_developed_sections.cpp','semantic/source_developed_main.cpp',
        'runtime/CMakeLists.txt','runtime/new_audio_stages.cpp')
COMMIT='5e37b55d69b05ea6bb6518f31f22e2f2b61d6b8f'
WHEEL_SHA='3c17bb24dba15f8ecc3fd706afe04264410ef88796f4115c119327c961d5dc57'

def sha(data):return hashlib.sha256(data).hexdigest()
def row(data):return {'sha256':sha(data),'byteCount':len(data)}
def encoded(value):return (json.dumps(value,sort_keys=True,indent=2)+'\n').encode()
def checked(path):
    if not path.is_file() or path.is_symlink():raise ValueError('regular source file required: '+str(path))
    return path.read_bytes()

def assemble(output, native_source_archive, cmake_wheel, application_source_commit):
    if not isinstance(application_source_commit,str) or not re.fullmatch(r'[0-9a-f]{40}',application_source_commit):
        raise ValueError('explicit published application commit required; never substitute upstream engine commit')
    base_bytes=checked(ROOT/'packaging/base-source-pins.json')
    if sha(base_bytes)!='49eff33119de68dfad1243141445b1c5297c313dea4fa8da109701c9cb09f41d':
        raise ValueError('accepted base roster changed')
    base=json.loads(base_bytes)
    if base['engineCommit']!=COMMIT or base['ggmlCommit']!='60f49e09ce67df544831a357b654318ec2722fb0':
        raise ValueError('wrong engine or GGML revision')
    payload=checked(pathlib.Path(native_source_archive))
    if sha(payload)!='69174122d462484dca0fca0ef2d3dce9065bdc42ebb3e0aad4b85a3b76d7826d' or len(payload)!=5362579:
        raise ValueError('retained source-only archive changed')
    native={}
    with tarfile.open(fileobj=io.BytesIO(payload),mode='r:gz') as tar:
        for item in tar:
            if item.isdir():continue
            if not item.name.startswith('src/yuey.cpp/') or not item.isfile():raise ValueError('unexpected native archive member')
            name=item.name[len('src/yuey.cpp/'):]
            if name not in base['files'] or name in native:raise ValueError('unpinned or duplicate native archive member')
            data=tar.extractfile(item).read()
            if sha(data)!=base['files'][name]:raise ValueError('native base file changed: '+name)
            native[name]=data
    if set(native)!=set(base['files']) or len(native)!=2285:raise ValueError('native source inventory incomplete')
    overlay_bytes=checked(ROOT/'packaging/bounded-prefill-exact-overlay.json')
    overlay=json.loads(overlay_bytes)
    if overlay.get('schemaVersion')!='serviceroad.source-developed.exact-native-overlay.v1' or overlay.get('baseSourcePinsSha256')!=sha(base_bytes):
        raise ValueError('native overlay does not bind exact accepted base')
    changes=overlay.get('files',[])
    if {x['path'] for x in changes}!={'include/yue2/autoregressive.h','src/autoregressive.cpp'} or len(changes)!=2:
        raise ValueError('unexpected overlay scope')
    pins=json.loads(base_bytes)
    for change in changes:
        name=change['path'];data=native[name]
        if sha(data)!=change['beforeSha256']:raise ValueError('overlay base mismatch')
        text=data.decode('utf-8')
        for item in change['replacements']:
            before,after=item['before'],item['after']
            if not before or text.count(before)!=1:raise ValueError('nonunique exact overlay replacement')
            text=text.replace(before,after)
        data=text.encode('utf-8')
        if sha(data)!=change['afterSha256']:raise ValueError('overlay output mismatch')
        native[name]=data;pins['files'][name]=sha(data)
    pins['schemaVersion']='serviceroad.experimental.effective-source-pins.v1'
    pins['appliedNewPatch']={'bounded-prefill-exact-overlay.json':sha(overlay_bytes)}
    package={name:checked(ROOT/name) for name in HOST+NATIVE}
    package.update({'src/yuey.cpp/'+name:data for name,data in native.items()})
    package['effective-source-pins.json']=encoded(pins)
    package['bounded-prefill-exact-overlay.json']=overlay_bytes
    for name in ('Dockerfile','package_check.py','acr-task.yaml'):package[name]=checked(ROOT/'packaging'/name)
    package['models-manifest.json']=checked(ROOT/'packaging/models-manifest.json')
    if sha(package['models-manifest.json'])!='ec5227ab7d1755feafdd8ec860817302040f25b3f52796c4ca0d75fffa65f4df':raise ValueError('accepted model roster changed')
    package['cmake.whl']=checked(pathlib.Path(cmake_wheel))
    if sha(package['cmake.whl'])!=WHEEL_SHA:raise ValueError('official pinned CMake wheel changed')
    accepted=json.loads(checked(ROOT/'packaging/accepted-waveform-files.json'))
    if len(accepted)!=7:raise ValueError('accepted waveform preservation roster incomplete')
    package['package-inputs.json']=encoded({'schemaVersion':'serviceroad.source-developed.package-inputs.v1',
        'nativeSourceCommit':COMMIT,'hostFiles':{n:row(package[n]) for n in HOST},
        'packageFiles':{n:row(package[n]) for n in ('package_check.py','models-manifest.json','effective-source-pins.json')},
        'acceptedWaveformFiles':accepted})
    context={'schemaVersion':'serviceroad.source-developed.build-context.v1','nativeSourceCommit':COMMIT,
        'applicationSourceCommit':application_source_commit,
        'applicationSourceVerification':'release owner must verify selected source bytes against this published commit before dispatch',
        'ggmlCommit':pins['ggmlCommit'],'acceptedRuntimeImageDigest':'sha256:81a9d571cc0de34366f9d7c2afc247d8b3d6fcbab765c69edbfe89c2d9f1c2a3',
        'cudaBuilderImageDigest':'sha256:6617a625f4090c76c545a0e7d63f2e441718ef9af7f4efe7dd1242a29e289fd7',
        'nativeSourceOnlyArchiveSha256':'69174122d462484dca0fca0ef2d3dce9065bdc42ebb3e0aad4b85a3b76d7826d',
        'effectiveSourcePinsSha256':sha(package['effective-source-pins.json']),
        'files':{n:row(d) for n,d in sorted(package.items())},
        'qualification':'local immutable context only; build, GPU execution and music unqualified'}
    package['build-context.json']=encoded(context)
    package['BUILD-SHA256SUMS']=''.join(sha(data)+'  '+name+'\n' for name,data in sorted(package.items())).encode()
    # No source asset, private evidence, generated audio, model or compiler output
    # is selected by the whitelist. All native tree bytes were pre-existing pins.
    output=pathlib.Path(output);output.mkdir(parents=False,exist_ok=False)
    for name,data in package.items():
        p=output/name;p.parent.mkdir(parents=True,exist_ok=True)
        with p.open('xb') as f:f.write(data)
    receipt={'context':str(output),'files':len(package),'bytes':sum(map(len,package.values())),
             'buildContextSha256':sha(package['build-context.json']),
             'buildChecksumsSha256':sha(package['BUILD-SHA256SUMS']),
             'built':False,'containsPrivateSourceFixtures':False,'containsModelWeights':False}
    print(json.dumps(receipt,indent=2));return receipt

if __name__=='__main__':
    p=argparse.ArgumentParser(description=__doc__);p.add_argument('--output',required=True);p.add_argument('--native-source-archive',required=True);p.add_argument('--cmake-wheel',required=True);p.add_argument('--application-source-commit',required=True);a=p.parse_args();assemble(a.output,a.native_source_archive,a.cmake_wheel,a.application_source_commit)
