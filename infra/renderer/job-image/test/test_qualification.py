import importlib.util
import os
from pathlib import Path
import tempfile
import time
import unittest
SPEC=importlib.util.spec_from_file_location('qualify',Path(__file__).resolve().parents[1]/'qualify.py')
q=importlib.util.module_from_spec(SPEC);SPEC.loader.exec_module(q)
MOUNT='123 12 0:1 /Yue2-3B-Q4_0 /models/Yue2-3B-Q4_0 ro,relatime - cifs //stmediagen788794672fc6.file.core.windows.net/models rw,vers=3.1.1\n'
class QualificationTests(unittest.TestCase):
 def test_exact_readonly_mount(self):
  value=q.verify_mount(MOUNT);self.assertTrue(value['readOnly']);self.assertNotIn('options',value)
 def test_write_partial_wrong_source_and_duplicate_rejected(self):
  for text in [MOUNT.replace(' ro,',' rw,'),MOUNT.replace('/Yue2-3B-Q4_0 /models','/ /models'),MOUNT.replace('stmediagen788794672fc6','anotheraccount'),MOUNT+MOUNT,MOUNT+MOUNT.replace('/models/Yue2-3B-Q4_0 ro,','/models/Yue2-3B-Q4_0/nested ro,'),'']:
   with self.assertRaises(ValueError):q.verify_mount(text)
 def test_fixed_regular_file_hash_and_symlink(self):
  with tempfile.TemporaryDirectory() as t:
   p=Path(t)/'fixed';p.write_bytes(b'complete model fixture');result=q.hash_file(str(p),time.monotonic()+5,1024);self.assertEqual(result['bytes'],22)
   link=Path(t)/'link';link.symlink_to(p)
   with self.assertRaises(OSError):q.hash_file(str(link),time.monotonic()+5,1024)
 def test_deadline_bound(self):
  with tempfile.NamedTemporaryFile() as f:
   f.write(b'abc');f.flush()
   with self.assertRaises(TimeoutError):q.hash_file(f.name,time.monotonic()-1,1024)
 def test_no_model_invocation_and_exact_read_paths(self):
  reads=[];hashes=[]
  def read(p):
   reads.append(p);return MOUNT if p=='/proc/self/mountinfo' else 'ID=ubuntu\nVERSION_ID="24.04"\n'
  def hashed(p,deadline,bound):
   hashes.append(p);return {'sha256':q.ENGINE_SHA256 if p==q.ENGINE_PATH else 'a'*64,'bytes':100}
  evidence=q.qualification(deadline=time.monotonic()+5,read_text=read,hash_impl=hashed)
  self.assertFalse(evidence['inferencePosted']);self.assertFalse(evidence['modelInitialized']);self.assertEqual(hashes,[q.ENGINE_PATH,q.MODEL_PATH,'/etc/ssl/certs/ca-certificates.crt',q.SECURITY_RECEIPT]);self.assertEqual(reads,['/proc/self/mountinfo','/proc/self/mountinfo','/etc/os-release'])
if __name__=='__main__':unittest.main()
