"""Build-only evidence writer. Consumes actual successful TLS outputs, no inference."""
import hashlib,json,pathlib,subprocess
ROOT=pathlib.Path('/opt/service-road/infra/renderer/job-image')
def sha(p):
 h=hashlib.sha256()
 with open(p,'rb') as stream:
  for b in iter(lambda:stream.read(1024*1024),b''): h.update(b)
 return h.hexdigest()
POSITIVE={'go.dev','python.org'}
INCIDENT={f'{t}-{g}{a}-emudhra.we-have-a-problem.com' for t in ['dv','ov','ev'] for g in ['g3b','g3c'] for a in ['','-aaa']}
def validate_tls(values,kind):
 summaries=[v for v in values if v.get('kind')=='tls_summary']
 results=[v for v in values if v.get('kind')=='tls_result']
 assert len(summaries)==1 and summaries[0]['passed'] is True
 assert summaries[0]['checks']==len(results)
 clients={v.get('client') for v in results}
 if kind=='node': assert clients=={'node_tls','node_fetch','azure_node_http'}
 else: assert clients in ({'python_default'},{'python_default','python_certifi'})
 assert len(results)==14*len(clients)
 for client in clients:
  group=[v for v in results if v['client']==client]
  assert len(group)==14 and {v['host'] for v in group}==POSITIVE|INCIDENT
  for v in group:
   expected='accepted' if v['host'] in POSITIVE else 'certificate_rejected'
   assert v['expected']==expected and v['outcome']==expected
 return results

def main():
 logs=[]
 for name in ['node','python']:
  p=pathlib.Path('/tmp/renderer-'+name+'-tls.jsonl')
  values=[json.loads(line) for line in p.read_text().splitlines() if line.strip()]
  validate_tls(values,name)
  logs.append({'client':name,'sha256':sha(p),'results':values})
 engine=sha('/app/audiocpp_server')
 assert engine=='cc1fca205dfbc067c0e62352a13c413f58587ed7f57cfb44dbc17cf1e33687d7'
 receipt={'schemaVersion':1,'kind':'renderer-build-security','engineSha256':engine,
  'nodeSha256':sha('/opt/node/bin/node'),'caBundleSha256':sha('/etc/ssl/certs/ca-certificates.crt'),
  'caPackageVersion':subprocess.check_output(['dpkg-query','-W','-f=${Version}','ca-certificates'],text=True),
  'osReleaseSha256':sha('/etc/os-release'),'tls':logs,'inferenceInvoked':False}
 (ROOT/'build-security-receipt.json').write_text(json.dumps(receipt,sort_keys=True,separators=(',',':'))+'\n')
 print(json.dumps({'kind':'renderer_build_security_receipt','sha256':sha(ROOT/'build-security-receipt.json'),'checks':sum(len([v for v in x['results'] if v.get('kind')=='tls_result']) for x in logs)}))
if __name__=='__main__': main()
