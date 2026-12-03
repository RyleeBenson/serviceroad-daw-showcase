#!/usr/bin/env python3
"""Exercise the exact CPU-image sfizz binary with synthetic, fully-preloaded audio.
No catalog is enabled and no SQL, Blob, provider, network or owner music is used.
"""
import copy,hashlib,importlib.util,json,math,os,pathlib,shutil,struct,tempfile,wave
base=pathlib.Path(__file__).resolve().parents[1]
spec=importlib.util.spec_from_file_location('sfizz_adapter',base/'tools/sfizz-render.py')
adapter=importlib.util.module_from_spec(spec);spec.loader.exec_module(adapter)
with tempfile.TemporaryDirectory(prefix='service-road-sfizz-smoke-') as directory:
 root=pathlib.Path(directory)
 library=root/'libsfizz.so';shutil.copyfile(os.environ['CONTROL_SFIZZ_LIBRARY_PATH'],library)
 sample=root/'tone.wav'
 with wave.open(str(sample),'wb') as f:
  f.setnchannels(1);f.setsampwidth(2);f.setframerate(48000)
  f.writeframes(b''.join(struct.pack('<h',round(8192*math.sin(2*math.pi*440*i/48000))) for i in range(4096)))
 instrument=root/'tone.sfz';instrument.write_text('<control> hint_ram_based=1\n<region> sample=tone.wav key=69 ampeg_attack=0 ampeg_release=0\n')
 manifest=root/'manifest.json';manifest.write_text(json.dumps({'files':[{'path':'tone.wav','bytes':sample.stat().st_size,'sha256':adapter.digest(sample)}]}))
 schedule={'schemaVersion':1,'partId':'image-smoke','profileId':'synthetic-abi-smoke','sampleRateHz':48000,'outputFrames':2048,'lanes':[{'id':'one','events':[{'frame':1,'type':'note_on','key':69,'velocity':100},{'frame':1024,'type':'note_off','key':69}]}]}
 schedule['commandsSha256']=hashlib.sha256(json.dumps(schedule,sort_keys=True,separators=(',',':')).encode()).hexdigest()
 identity=hashlib.sha256(b'synthetic image ABI and native audio smoke; not a composed Song').hexdigest()
 job={'schemaVersion':1,'sourceRoot':{'songId':'11111111-1111-4111-8111-111111111111','revisionId':'22222222-2222-4222-8222-222222222222','documentSha256':identity,'compositionSha256':identity},'adapterSha256':adapter.digest(base/'tools/sfizz-render.py'),'compilerSha256':adapter.digest(base/'src/part-performance-commands.mjs'),'libraryPath':str(library),'librarySha256':adapter.digest(library),'instrumentPath':str(instrument),'instrumentSha256':adapter.digest(instrument),'sampleRoot':str(root),'sampleManifestPath':str(manifest),'sampleManifestSha256':adapter.digest(manifest),'schedule':schedule}
 result=adapter.run(job,root/'output.wav',root)
 assert result['sampleCount']==2048 and result['channels']==2 and 0<result['peak']<1
 values=struct.unpack('<4096f',(root/'output.wav').read_bytes()[44:]);assert all(math.isfinite(v) for v in values)
 assert values[0]==0 and values[1]==0
 # Deliberately bypass the score compiler only in this isolated boundary test:
 # 256 simultaneously allocated voices must fail before publishing a WAV.
 dense=root/'dense.sfz';dense.write_text('<control> hint_ram_based=1\n<global> polyphony=256 note_polyphony=256\n<region> sample=tone.wav lokey=0 hikey=127 pitch_keycenter=69 ampeg_attack=0 ampeg_release=0\n')
 stress=copy.deepcopy(job);stress['instrumentPath']=str(dense);stress['instrumentSha256']=adapter.digest(dense)
 stress['schedule']['profileId']='synthetic-capacity-boundary'
 stress['schedule']['lanes'][0]['events']=[{'frame':0,'type':'note_on','key':i%128,'velocity':100} for i in range(256)]
 unsigned={k:v for k,v in stress['schedule'].items() if k!='commandsSha256'}
 stress['schedule']['commandsSha256']=hashlib.sha256(json.dumps(unsigned,sort_keys=True,separators=(',',':')).encode()).hexdigest()
 try:adapter.run(stress,root/'saturated.wav',root)
 except ValueError as error:assert 'Global sampler voice capacity' in str(error),str(error)
 else:raise AssertionError('Saturated native sampler did not fail closed')
 assert not (root/'saturated.wav').exists()
 print(json.dumps({'sfizzImageSmoke':'passed','scope':'synthetic native load and bounded WAV execution, not production musical qualification','librarySha256':result['librarySha256'],'sampleCount':result['sampleCount'],'peak':result['peak'],'globalVoiceCapacity':result['globalVoiceCapacity'],'maximumActiveVoicesPerLane':result['maximumActiveVoicesPerLane'],'saturationRejectedWithoutPublishedAudio':True}))
