import os
import signal
import copy
import pathlib
import sys
import tempfile
import time
import unittest
sys.path.insert(0,str(pathlib.Path(__file__).resolve().parents[1]))
from tokenization_checkpoint import run_bounded,write_new_json,load_accepted_wave_inspector,validate_checkpoint_ack

class CheckpointTest(unittest.TestCase):
 def test_native_stage_success(self):
  with tempfile.TemporaryDirectory() as d:
   result=run_bounded([sys.executable,'-c','print("synthetic child")'],pathlib.Path(d)/'log',time.monotonic()+5)
   self.assertEqual(result['exitCode'],0)
   self.assertIsNone(result['terminationReason'])
 def test_expired_nan_and_cancelled_before_dispatch(self):
  with tempfile.TemporaryDirectory() as d:
   for deadline in [float('nan'),float('inf'),True]:
    with self.assertRaises(ValueError):run_bounded(['never-started'],pathlib.Path(d)/'log',deadline)
   for deadline,cancel in [(time.monotonic()-1,lambda:False),(time.monotonic()+5,lambda:True)]:
    with self.assertRaises(RuntimeError):run_bounded(['never-started'],pathlib.Path(d)/'log',deadline,cancel)
   self.assertFalse((pathlib.Path(d)/'log').exists())
 def test_deadline_stops_child(self):
  with tempfile.TemporaryDirectory() as d:
   started=time.monotonic()
   with self.assertRaises(RuntimeError) as caught:
    run_bounded([sys.executable,'-c','import time;time.sleep(60)'],pathlib.Path(d)/'log',started+.1)
   self.assertEqual(caught.exception.stage_result['terminationReason'],'deadline_expired')
   self.assertLess(time.monotonic()-started,3)
 def test_callback_exception_does_not_leak_child(self):
  with tempfile.TemporaryDirectory() as d:
   calls=0
   def cancel():
    nonlocal calls
    calls+=1
    if calls>1:raise RuntimeError('synthetic callback failure')
    return False
   started=time.monotonic()
   with self.assertRaisesRegex(RuntimeError,'synthetic callback failure'):
    run_bounded([sys.executable,'-c','import time;time.sleep(60)'],pathlib.Path(d)/'log',started+5,cancel)
   self.assertLess(time.monotonic()-started,3)
 def test_deadline_cleans_descendant_after_leader_exits(self):
  with tempfile.TemporaryDirectory() as d:
   pidfile=pathlib.Path(d)/'child.pid'
   script="import os,signal,time,pathlib; p=os.fork(); " + "\nif p==0:\n signal.signal(signal.SIGTERM,signal.SIG_IGN);pathlib.Path("+repr(str(pidfile))+").write_text(str(os.getpid()));time.sleep(60)\nelse:\n time.sleep(60)"
   pid=None
   try:
    with self.assertRaises(RuntimeError):run_bounded([sys.executable,'-c',script],pathlib.Path(d)/'log',time.monotonic()+.3)
    self.assertTrue(pidfile.exists());pid=int(pidfile.read_text());time.sleep(.05)
    stat=pathlib.Path('/proc')/str(pid)/'stat'
    self.assertTrue(not stat.exists() or stat.read_text().split()[2]=='Z','background child survived deadline')
   finally:
    if pid is None and pidfile.exists():pid=int(pidfile.read_text())
    if pid:
     try:os.kill(pid,signal.SIGKILL)
     except ProcessLookupError:pass
 def test_ack_requires_every_artifact_readback(self):
  manifest=[dict(path='ids.i32',sha256='a'*64,byteCount=100),dict(path='mono.f32',sha256='b'*64,byteCount=400)]
  valid=dict(receiptSha256='c'*64,readbackVerified=True,artifacts=[dict(x,readbackVerified=True) for x in manifest])
  validate_checkpoint_ack(valid,'c'*64,manifest)
  invalids=[dict(receiptSha256='c'*64,readbackVerified=True),dict(valid,artifacts=valid['artifacts'][:1])]
  for field,value in [('sha256','d'*64),('byteCount',99),('readbackVerified',False),('path','other')]:
   bad=copy.deepcopy(valid);bad['artifacts'][0][field]=value;invalids.append(bad)
  for bad in invalids:
   with self.assertRaises(RuntimeError):validate_checkpoint_ack(bad,'c'*64,manifest)
 def test_checkpoint_write_cannot_overwrite(self):
  with tempfile.TemporaryDirectory() as d:
   path=pathlib.Path(d)/'receipt.json';first=write_new_json(path,{'a':1})
   with self.assertRaises(FileExistsError):write_new_json(path,{'a':2})
   self.assertEqual(len(first),64)
 def test_recovered_parser_hash_required(self):
  with tempfile.TemporaryDirectory() as d:
   path=pathlib.Path(d)/'runner.py';path.write_text('raise RuntimeError("must not execute")')
   with self.assertRaisesRegex(ValueError,'identity mismatch'):load_accepted_wave_inspector(path)
if __name__=='__main__':unittest.main()
