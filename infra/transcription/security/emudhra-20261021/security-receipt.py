import hashlib,importlib.metadata,json,os,pathlib,ssl,stat,subprocess,sys
ROOT=pathlib.Path('/opt/service-road-security/emudhra-20261021')
PYTHONS=['/opt/conda/bin/python','/opt/author/bin/python']
def sha(p):
 h=hashlib.sha256()
 with pathlib.Path(p).open('rb') as f:
  for block in iter(lambda:f.read(8<<20),b''):h.update(block)
 return h.hexdigest()
def protected_tree(root):
 root=pathlib.Path(root); assert root.is_dir() and not root.is_symlink()
 rows=[]; total=0
 for path in sorted(root.rglob('*')):
  st=path.lstat();row={'path':path.relative_to(root).as_posix(),'mode':stat.S_IMODE(st.st_mode)}
  if stat.S_ISLNK(st.st_mode):row.update(type='symlink',target=os.readlink(path))
  elif stat.S_ISREG(st.st_mode):
   total+=st.st_size;assert total<=32*1024**3, 'Protected tree byte bound exceeded'
   row.update(type='file',bytes=st.st_size,sha256=sha(path))
  elif stat.S_ISDIR(st.st_mode):row.update(type='directory')
  else:raise RuntimeError('Unexpected protected file type')
  rows.append(row);assert len(rows)<=200000, 'Protected tree entry bound exceeded'
 encoded=json.dumps(rows,sort_keys=True,separators=(',',':')).encode()
 return {'entries':len(rows),'canonicalSha256':hashlib.sha256(encoded).hexdigest()}
def inventory(py):
 code="import importlib.metadata as m,json; names=sorted({d.metadata['Name'].lower().replace('_','-') for d in m.distributions() if d.metadata.get('Name')}); print(json.dumps({n:m.version(n) for n in names},sort_keys=True))"
 return json.loads(subprocess.check_output([py,'-I','-B','-c',code],text=True))
def current():
 return {'protectedTrees':{r:protected_tree(r) for r in ['/opt/service-road','/opt/author-cache','/opt/node']},'python':{py:inventory(py) for py in PYTHONS},'originalSealReceiptSha256':sha('/opt/worker-build/python-receipt.json'),'originalVerificationSha256':sha('/opt/worker-build/verification.json'),'osBundleSha256':sha('/etc/ssl/certs/ca-certificates.crt'),'condaBundleSha256':sha('/opt/conda/ssl/cert.pem')}
mode=sys.argv[1]
if mode=='before':
 ROOT.mkdir(parents=True,exist_ok=True)
 (ROOT/'before.json').write_text(json.dumps(current(),sort_keys=True)+'\n')
elif mode=='conda-default-bundle':
 paths=ssl.get_default_verify_paths()
 assert paths.openssl_cafile=='/opt/conda/ssl/cert.pem', paths
 target=pathlib.Path(paths.openssl_cafile)
 assert target.parent.resolve()==pathlib.Path('/opt/conda/ssl')
 tmp=target.with_name('cert.pem.serviceroad-security-tmp')
 assert not tmp.exists() and not tmp.is_symlink()
 tmp.write_bytes(pathlib.Path('/etc/ssl/certs/ca-certificates.crt').read_bytes());tmp.chmod(0o644)
 os.replace(tmp,target)
elif mode=='after':
 before=json.loads((ROOT/'before.json').read_text());after=current()
 assert before['protectedTrees']==after['protectedTrees'], 'Application, model or Node tree changed'
 for py in PYTHONS:
  b,a=before['python'][py],after['python'][py]
  assert {k:v for k,v in b.items() if k not in ('pip','certifi')}=={k:v for k,v in a.items() if k not in ('pip','certifi')}, 'Unrelated Python distribution changed'
  assert a['pip']=='26.2.2' and a['certifi']=='2026.10.19'
 for k in ['originalSealReceiptSha256','originalVerificationSha256']:assert before[k]==after[k], 'Historical proof was changed'
 assert after['condaBundleSha256']==after['osBundleSha256']
 receipt={'schemaVersion':1,'kind':'native-security-overlay-v1','baseImage':sys.argv[2],'effectiveInventory':after,'historicalSealScope':'Unchanged historical application/model build. Its Python inventory is superseded only by this separately validated security overlay.','modelInitialized':False,'gpuQualified':False,'tlsQualified':False,'allowedPythonChanges':['certifi','pip']}
 (ROOT/'security-overlay.json').write_text(json.dumps(receipt,sort_keys=True)+'\n')
 print(json.dumps(receipt,sort_keys=True))
else: raise SystemExit('Unknown mode')
