#!/usr/bin/env python3
"""Inspect built binaries and inherited model bytes without neural inference."""
import argparse, hashlib, importlib.metadata, json, pathlib, struct

HOST_FILES = ('transport/blob_checkpoint.py','transport/request_contract.py',
 'transport/new_operation_host.py','python/tokenization_checkpoint.py',
 'python/whole_source_accounting.py','python/source_development_manifest.py')
ENGINE_COMMIT = '5e37b55d69b05ea6bb6518f31f22e2f2b61d6b8f'
INHERITED_ENGINE_SHA = 'cc645b1cac885851382c98bc662f469710768a594c7c5398c099696ff3791d43'
RUNNER_SHA = '2f66a1c401cdbd477e683c6a879afe2e9b62b31c92fb8d831b35d1768599b64b'

def identity(path):
    path=pathlib.Path(path)
    if not path.is_file() or path.is_symlink(): raise ValueError('regular immutable file required: '+str(path))
    h=hashlib.sha256()
    with path.open('rb') as f:
        for b in iter(lambda:f.read(1024*1024),b''):h.update(b)
    return {'sha256':h.hexdigest(),'byteCount':path.stat().st_size}

def elf_needed(path):
    """Inspect ELF64 little-endian DT_NEEDED without loading a CUDA driver."""
    raw=pathlib.Path(path).read_bytes()
    if len(raw)<64 or raw[:6]!=b'\x7fELF\x02\x01' or struct.unpack_from('<H',raw,18)[0]!=62:
        raise ValueError('expected Linux x86-64 little-endian ELF')
    phoff=struct.unpack_from('<Q',raw,32)[0]
    entry,count=struct.unpack_from('<HH',raw,54)
    if entry!=56 or count<1 or phoff+entry*count>len(raw):raise ValueError('invalid ELF program headers')
    loads=[];dynamic=None
    for i in range(count):
        kind,flags,offset,address,physical,size,memsize,align=struct.unpack_from('<IIQQQQQQ',raw,phoff+i*entry)
        if offset+size>len(raw):raise ValueError('ELF segment exceeds file')
        if kind==1:loads.append((address,offset,size))
        if kind==2:
            if dynamic is not None:raise ValueError('duplicate dynamic ELF segment')
            dynamic=(offset,size)
    if dynamic is None:raise ValueError('dynamic ELF metadata required')
    offset,size=dynamic;needed=[];strings=None;strings_size=None
    if size%16:raise ValueError('unaligned ELF dynamic segment')
    for at in range(offset,offset+size,16):
        tag,value=struct.unpack_from('<QQ',raw,at)
        if tag==0:break
        if tag==1:needed.append(value)
        if tag==5:strings=value
        if tag==10:strings_size=value
    if strings is None or strings_size is None:raise ValueError('ELF string table absent')
    tables=[(off+strings-addr,strings_size) for addr,off,length in loads if addr<=strings and strings+strings_size<=addr+length]
    if len(tables)!=1:raise ValueError('ELF string table is not uniquely file backed')
    offset,size=tables[0];table=raw[offset:offset+size];result=[]
    for index in needed:
        end=table.find(b'\0',index)
        if index>=size or end<0:raise ValueError('invalid ELF dependency name')
        name=table[index:end].decode('ascii')
        if not name or '/' in name:raise ValueError('unsafe ELF dependency name')
        result.append(name)
    return result

def write_new(path,value):
    data=(json.dumps(value,sort_keys=True,indent=2)+'\n').encode()
    with path.open('xb') as f:f.write(data)
    return {'sha256':hashlib.sha256(data).hexdigest(),'byteCount':len(data)}

def check(root,models,write=False):
    root=pathlib.Path(root);models=pathlib.Path(models)
    inputs=json.loads((root/'package-inputs.json').read_text())
    context=json.loads((root/'build-context.json').read_text())
    if inputs['nativeSourceCommit']!=ENGINE_COMMIT or context['nativeSourceCommit']!=ENGINE_COMMIT:
        raise ValueError('native source identity mismatch')
    files={}
    for name in HOST_FILES:
        files[name]=identity(root/name)
        if files[name]!=inputs['hostFiles'][name]:raise ValueError('host source changed: '+name)
    for name in ('package_check.py','models-manifest.json','effective-source-pins.json'):
        if identity(root/name)!=inputs['packageFiles'][name]:raise ValueError('package metadata changed: '+name)
    inherited={}
    manifest=json.loads((root/'models-manifest.json').read_text())
    for name,expected in manifest['files'].items():
        inherited[name]=identity(models/name)
        if inherited[name]!=expected:raise ValueError('inherited model changed: '+name)
    if identity(models.parent/'runner.py')['sha256']!=RUNNER_SHA:raise ValueError('accepted waveform runner changed')
    for relative,expected in inputs['acceptedWaveformFiles'].items():
        if identity(models.parent/relative)!=expected:raise ValueError('accepted waveform bytes changed: '+relative)
    cache=(root/'bin/CMakeCache.txt').read_text()
    for marker in ('BUILD_SHARED_LIBS:BOOL=OFF','SERVICEROAD_CUDA:BOOL=ON','GGML_CUDA:BOOL=ON','CMAKE_CUDA_ARCHITECTURES:UNINITIALIZED=75-real'):
        if marker not in cache:
            # CMake may type this architecture cache value STRING instead.
            if marker.startswith('CMAKE_CUDA_ARCHITECTURES:') and 'CMAKE_CUDA_ARCHITECTURES:STRING=75-real' in cache:continue
            raise ValueError('required compiled option absent: '+marker)
    dependencies={}
    for name in ('source-developed-sections','srd-new-audio-stages'):
        path=root/'bin'/name;files['bin/'+name]=identity(path)
        needed=elf_needed(path)
        if any('libggml' in item for item in needed):raise ValueError('nonstatic GGML: '+name)
        dependencies[name]={'elfNeededLibraries':needed,'driverLoadingDeferredToGpuRuntime':True}
    inherited_binary=identity(models.parent/'bin/yue2-waveform')
    if inherited_binary['sha256']!=INHERITED_ENGINE_SHA:
        raise ValueError('accepted reconstruction executable changed')
    versions={'azure-identity':'1.26.0','azure-core':'1.41.0','requests':'2.34.2','numpy':'2.2.6'}
    for name,expected in versions.items():
        if importlib.metadata.version(name)!=expected:raise ValueError('inherited Python dependency changed: '+name)
    host={'schemaVersion':'serviceroad.source-developed.host-manifest.v1',
          'nativeSourceCommit':ENGINE_COMMIT,'buildContextSha256':identity(root/'build-context.json')['sha256'],
          'files':files}
    receipt={'schemaVersion':'serviceroad.source-developed.package-receipt.v1',
             'applicationSourceCommit':context.get('applicationSourceCommit'),
             'nativeSourceCommit':ENGINE_COMMIT,'buildContextSha256':host['buildContextSha256'],
             'staticGGML':True,'targetCudaArchitecture':'75-real','runtimeFiles':files,
             'inheritedModels':inherited,'elfInspection':dependencies,'modelsLoaded':False,
             'nativeExecuted':False,'inheritedReconstructionBinary':inherited_binary,'pythonPackages':versions,
             'cudaDeviceExecutionQualified':False,'musicalQualification':False,
             'imageDigestBoundExternally':True,'deploymentTemplateBoundExternally':True}
    if write:
        receipt['hostManifest']=write_new(root/'host-manifest.json',host)
        write_new(root/'package-receipt.json',receipt)
    return receipt

if __name__=='__main__':
    p=argparse.ArgumentParser(description=__doc__);p.add_argument('--root',required=True);p.add_argument('--models',required=True);p.add_argument('--write',action='store_true');a=p.parse_args()
    result=check(a.root,a.models,a.write)
    print(json.dumps({'status':'static_package_checked_not_gpu_qualified','runtimeFiles':result['runtimeFiles']},sort_keys=True))
