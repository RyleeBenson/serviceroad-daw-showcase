import concurrent.futures, hashlib, json, os, pathlib, socket, ssl, sys

def emit(v): print(json.dumps(v,sort_keys=True),flush=True)
try:
 import certifi
 certifi_file=certifi.where()
 certifi_version=getattr(certifi,'__version__','unknown')
except ImportError:
 certifi_file=None
 certifi_version=None
paths=ssl.get_default_verify_paths()
def file_info(p):
 try:
  q=pathlib.Path(p)
  return {'path':str(q),'sha256':hashlib.sha256(q.read_bytes()).hexdigest()} if q.is_file() else {'path':str(q),'exists':False}
 except (OSError,TypeError): return {'path':p,'readable':False}
emit({'kind':'python_inventory','executable':sys.executable,'python':sys.version.split()[0],'openssl':ssl.OPENSSL_VERSION,'defaultVerifyPaths':paths._asdict(),'certifiVersion':certifi_version,'certifiBundle':file_info(certifi_file) if certifi_file else None,'defaultBundle':file_info(paths.cafile)})
if '--inspect-only' in sys.argv: raise SystemExit(0)
incident=[f'{t}-{g}{a}-emudhra.we-have-a-problem.com' for t in ['dv','ov','ev'] for g in ['g3b','g3c'] for a in ['','-aaa']]
positive=['go.dev','python.org']
def check(pair):
 mode,host=pair
 out={'kind':'tls_result','client':'python_'+mode,'executable':sys.executable,'host':host,'expected':'accepted' if host in positive else 'certificate_rejected'}
 try:
  if mode=='certifi' and not certifi_file: raise RuntimeError('certifi unavailable')
  ctx=ssl.create_default_context(cafile=certifi_file) if mode=='certifi' else ssl.create_default_context()
  with socket.create_connection((host,443),timeout=8) as raw:
   raw.settimeout(8)
   with ctx.wrap_socket(raw,server_hostname=host): out['outcome']='accepted'
 except ssl.SSLCertVerificationError as e: out.update(outcome='certificate_rejected',verifyCode=e.verify_code)
 except (OSError,TimeoutError) as e: out.update(outcome='network_failure',error=type(e).__name__,errno=getattr(e,'errno',None))
 except Exception as e: out.update(outcome='probe_error',error=type(e).__name__)
 return out
modes=['default'] + (['certifi'] if certifi_file else [])
pairs=[(m,h) for m in modes for h in positive+incident]
with concurrent.futures.ThreadPoolExecutor(max_workers=14) as pool: results=list(pool.map(check,pairs))
for r in results: emit(r)
passed=len(results)==14*len(modes) and all(r['outcome']==r['expected'] for r in results)
emit({'kind':'tls_summary','client':'python','executable':sys.executable,'checks':len(results),'passed':passed})
raise SystemExit(0 if passed else 2)
