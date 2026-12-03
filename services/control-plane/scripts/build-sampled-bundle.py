#!/usr/bin/env python3
"""Build pinned ordinary instrument dependencies offline. Does not qualify/enable them."""
import argparse
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import shutil
import tempfile
import zipfile

PACKS = {
 'BlackAndGreen1000': ('Karoryfer_Black_And_Green_Guitars_1000.zip', 'ba95221d32fb6386c5d0a0799b93904fd55520aca017c5f121da290075c140c0'),
 'BlackAndBlue1002': ('Black_And_Blue_Basses_1002.zip', 'cf77fc782abf996826fe75cfd948d356968de7c8b967c471c6a433835d2b4f55'),
 'Virtuosity0925': ('Virtuosity_Drums_v0.925.zip', 'c6c5d0fe11a394e94be3146a950c3377ec102cb57d189d5a23cec26183d1963a'),
}

def digest(file):
 with open(file,'rb') as source: return hashlib.file_digest(source,'sha256').hexdigest()

def validate_archive(archive):
 seen=set(); total=0
 for item in archive.infolist():
  path=Path(item.filename)
  if path.is_absolute() or '..' in path.parts or '\\' in item.filename or item.filename in seen or (item.external_attr>>16)&0o170000==0o120000:
   raise ValueError('Unsafe or duplicate archive entry')
  seen.add(item.filename);total+=item.file_size
  if item.file_size>1024**3 or total>5*1024**3 or len(seen)>20000:raise ValueError('Instrument archive exceeds bounds')
 return total

def build(archives,output):
 archives=Path(archives).resolve();output=Path(output).resolve()
 if output.exists():raise FileExistsError('Use a new output directory; prior assets are retained')
 for name,(file,sha) in PACKS.items():
  if digest(archives/file)!=sha:raise ValueError('Pinned archive digest mismatch: '+name)
 spec=importlib.util.spec_from_file_location('sampled_adapter',Path(__file__).parent.parent/'tools/sfizz-render.py')
 adapter=importlib.util.module_from_spec(spec);spec.loader.exec_module(adapter)
 output.parent.mkdir(parents=True,exist_ok=True)
 with tempfile.TemporaryDirectory(prefix='sampled-bundle-',dir=output.parent) as temporary:
  stage=Path(temporary)
  for name,(file,sha) in PACKS.items():
   dest=stage/'assets'/name;dest.mkdir(parents=True)
   with zipfile.ZipFile(archives/file) as archive:
    validate_archive(archive);archive.extractall(dest)
  (stage/'profiles').mkdir()
  guitar=(stage/'assets/BlackAndGreen1000/Programs/modules/maps_green/ord.sfz').read_text()
  guitar='\n'.join(line for line in guitar.splitlines() if not line.strip().startswith('lfo'))
  guitar=guitar.replace('sample=../Samples/','sample=../assets/BlackAndGreen1000/Samples/')
  (stage/'profiles/green-ordinary-v1.sfz').write_text('<control>\nhint_ram_based=1\n<global>\nampeg_attack=0.01\nampeg_release=0.25\nvolume=0\n'+guitar+'\n')
  bass='<control>\nhint_ram_based=1\n<global>\nampeg_attack=0.001\nampeg_release=0.25\nvolume=0\nseq_length=4\n'
  for dynamic,lo,hi in [('p',0,31),('mp',32,63),('mf',64,95),('f',96,127)]:
   bass+=f'<master>\nlovel={lo}\nhivel={hi}\namp_velcurve_{hi}=1\n'
   text=(stage/f'assets/BlackAndBlue1002/Programs/maps/darkblack_reg_{dynamic}_map.sfz').read_text().replace('\\','/')
   bass+=text.replace('sample=../Samples/','sample=../assets/BlackAndBlue1002/Samples/')+'\n'
  (stage/'profiles/darkblack-ordinary-v1.sfz').write_text(bass)
  drums=stage/'assets/Virtuosity0925/Programs/01-basic-kit-ram-v1.sfz'
  drums.write_text((stage/'assets/Virtuosity0925/Programs/01-basic-kit.sfz').read_text().replace('<control>','<control>\nhint_ram_based=1',1))
  class Inventory(set):
   def __init__(self,values):super().__init__(values);self.used=set()
   def __contains__(self,value):
    if super().__contains__(value):self.used.add(value);return True
    return False
  built=stage/'output';built.mkdir();records=[]
  for part,name,sfz in [('guitar','BlackAndGreen1000',stage/'profiles/green-ordinary-v1.sfz'),('bass','BlackAndBlue1002',stage/'profiles/darkblack-ordinary-v1.sfz'),('drums','Virtuosity0925',drums)]:
   source=stage/'assets'/name
   inventory=Inventory(p.resolve() for p in source.rglob('*') if p.is_file())
   dependencies=adapter.verify_instrument_dependencies(sfz,inventory)
   used=inventory.used|{p.resolve() for p in source.rglob('*') if p.is_file() and (p.suffix.lower() in ['.txt','.md','.pdf'] or p.name.lower().startswith(('license','copying','authors')))}
   if sfz.is_relative_to(source):used.add(sfz)
   for file in used|{sfz}:
    dest=built/file.relative_to(stage);dest.parent.mkdir(parents=True,exist_ok=True);os.link(file,dest)
   files=[{'path':str(p.relative_to(source)),'bytes':p.stat().st_size,'sha256':digest(p)} for p in sorted(used)]
   manifest=built/'assets'/name/'asset-manifest.json'
   manifest.write_text(json.dumps({'schemaVersion':1,'archive':PACKS[name][0],'archive_sha256':PACKS[name][1],'scope':'Complete literal dependency closure plus original notices for ordinary performer v1','files':files},sort_keys=True,indent=2)+'\n')
   instrument=built/sfz.relative_to(stage)
   records.append({'part':part,'sampleRoot':str(source.relative_to(stage)),'sampleManifestPath':str(manifest.relative_to(built)),'sampleManifestSha256':digest(manifest),'instrumentPath':str(instrument.relative_to(built)),'instrumentSha256':digest(instrument),'dependencies':dependencies,'bytes':sum(p['bytes'] for p in files)})
  (built/'bundle-provenance.json').write_text(json.dumps({'schemaVersion':1,'qualification':'unqualified','ownerReview':'unreviewed','scope':'Ordinary plucks and fixed mapped jazz/live drum kit; no expressive/vocal qualification','parts':records},sort_keys=True,indent=2)+'\n')
  os.rename(built,output)
 return records

if __name__=='__main__':
 parser=argparse.ArgumentParser();parser.add_argument('--archives',required=True);parser.add_argument('--output',required=True);args=parser.parse_args()
 print(json.dumps(build(args.archives,args.output)))
