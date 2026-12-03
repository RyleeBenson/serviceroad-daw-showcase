"""Offline POSIX children only: no Azure, GPU, model or private audio."""
import importlib.util
import json
import shutil
import os
from pathlib import Path
import signal
import subprocess
import sys
import tempfile
import time
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location('supervisor', Path(__file__).resolve().parents[1] / 'supervisor.py')
supervisor = importlib.util.module_from_spec(spec)
spec.loader.exec_module(supervisor)


class SupervisorTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        supervisor.subreaper()

    def test_inert_import_and_fixed_no_argument_cli(self):
        result = subprocess.run([sys.executable, str(Path(supervisor.__file__)), '--override-command'], capture_output=True, timeout=3)
        self.assertEqual(result.returncode, 1)
        self.assertEqual(result.stdout, b'')
        self.assertEqual(result.stderr, b'')

    def test_success_hides_child_private_stdout_and_stderr(self):
        self.assertEqual(supervisor.supervise([sys.executable, '-c', 'import sys; print("private-audio");print("secret",file=sys.stderr)'],
            env=os.environ, hard_seconds=2, retention_seconds=.5, grace_seconds=.01), 0)

    def test_replaces_untrusted_internal_budget(self):
        env = dict(os.environ, RENDERER_INTERNAL_BUDGET_MS='999999999')
        code = supervisor.supervise([sys.executable, '-c', 'import os; assert 0<int(os.environ["RENDERER_INTERNAL_BUDGET_MS"])<=1500'],
            env=env, hard_seconds=2, retention_seconds=.5, grace_seconds=.01)
        self.assertEqual(code, 0)

    def test_hard_deadline_kills_unresponsive_group_and_grandchild(self):
        with tempfile.TemporaryDirectory() as tmp:
            pidfile = Path(tmp) / 'child.pid'
            script = f'''import os,signal,time
signal.signal(signal.SIGTERM,signal.SIG_IGN)
pid=os.fork()
if pid==0:
 open({str(pidfile)!r},'w').write(str(os.getpid()))
while True: time.sleep(1)
'''
            start = time.monotonic()
            code = supervisor.supervise([sys.executable, '-c', script], env=os.environ,
                hard_seconds=.5, retention_seconds=.2, grace_seconds=.01)
            self.assertEqual(code, 124)
            self.assertLess(time.monotonic() - start, 1.2)
            pid = int(pidfile.read_text())
            for _ in range(20):
                supervisor.reap()
                try: os.kill(pid, 0)
                except ProcessLookupError: break
                time.sleep(.01)
            else: self.fail('Owned grandchild survived hard timeout')

    def test_successful_node_exit_cleans_orphaned_engine_group(self):
        with tempfile.TemporaryDirectory() as tmp:
            pidfile = Path(tmp) / 'child.pid'
            script = f'''import os,signal,time
pid=os.fork()
if pid==0:
 signal.signal(signal.SIGTERM,signal.SIG_IGN)
 open({str(pidfile)!r},'w').write(str(os.getpid()))
 while True: time.sleep(1)
while not os.path.exists({str(pidfile)!r}): time.sleep(.005)
'''
            code = supervisor.supervise([sys.executable, '-c', script], env=os.environ,
                hard_seconds=2, retention_seconds=.5, grace_seconds=.05)
            self.assertEqual(code, 0)
            pid = int(pidfile.read_text())
            for _ in range(20):
                supervisor.reap()
                try: os.kill(pid, 0)
                except ProcessLookupError: break
                time.sleep(.01)
            else: self.fail('Owned orphan survived normal exit')

    def test_termination_allows_bounded_durable_cleanup_before_nonzero_exit(self):
        with tempfile.TemporaryDirectory() as tmp:
            ready = Path(tmp) / 'ready'
            terminal = Path(tmp) / 'terminal'
            script = f'''import signal,time,sys
from pathlib import Path
def stop(*_):
 Path({str(terminal)!r}).write_text('sanitized terminal')
 sys.exit(0)
signal.signal(signal.SIGTERM,stop)
Path({str(ready)!r}).write_text('ready')
while True: time.sleep(.01)
'''
            def interrupt(_):
                limit = time.monotonic() + .5
                while not ready.exists() and time.monotonic() < limit:
                    time.sleep(.005)
                self.assertTrue(ready.exists())
                os.kill(os.getpid(), signal.SIGTERM)
            code = supervisor.supervise([sys.executable, '-c', script], env=os.environ,
                hard_seconds=2, retention_seconds=.5, grace_seconds=.01, on_spawn=interrupt)
            self.assertEqual(code, 143)
            self.assertEqual(terminal.read_text(), 'sanitized terminal')

    def test_does_not_signal_unrelated_process(self):
        unrelated = subprocess.Popen([sys.executable, '-c', 'import time; time.sleep(5)'], start_new_session=True)
        try:
            supervisor.supervise([sys.executable, '-c', 'import time; time.sleep(5)'], env=os.environ,
                hard_seconds=.2, retention_seconds=.1, grace_seconds=.01)
            self.assertIsNone(unrelated.poll())
        finally:
            unrelated.terminate()
            unrelated.wait(timeout=2)

    def test_termination_racing_popen_is_forwarded_immediately(self):
        original = subprocess.Popen
        def racing_spawn(*args, **kwargs):
            os.kill(os.getpid(), signal.SIGTERM)
            return original(*args, **kwargs)
        started = time.monotonic()
        with patch.object(supervisor.subprocess, 'Popen', racing_spawn):
            code = supervisor.supervise([sys.executable, '-c', 'import time; time.sleep(5)'], env=os.environ,
                hard_seconds=2, retention_seconds=.8, grace_seconds=.01)
        self.assertEqual(code, 143)
        self.assertLess(time.monotonic() - started, .5)

    def test_python_and_node_use_same_linux_monotonic_clock(self):
        env = dict(os.environ, RENDERER_INTERNAL_SOFT_DEADLINE_NS='1', RENDERER_INTERNAL_BUDGET_MS='999999999')
        node = shutil.which('node')
        self.assertIsNotNone(node)
        script = "const left=BigInt(process.env.RENDERER_INTERNAL_SOFT_DEADLINE_NS)-process.hrtime.bigint(); if(!(left>0n && left<=1500000000n)) process.exit(1);"
        self.assertEqual(supervisor.supervise([node, '-e', script], env=env, hard_seconds=2, retention_seconds=.5, grace_seconds=.01), 0)

    def test_real_renderer_runtime_stop_cannot_leak_engine_grandchild(self):
        with tempfile.TemporaryDirectory() as tmp:
            pidfile = Path(tmp) / 'descendant.pid'
            runtime = Path(supervisor.__file__).with_name('runtime.mjs').as_uri()
            script = f'''import os,signal,time
pid=os.fork()
if pid==0:
 signal.signal(signal.SIGTERM,signal.SIG_IGN)
 open({str(pidfile)!r},'w').write(str(os.getpid()))
 while True: time.sleep(1)
while True: time.sleep(1)
'''
            node = f'''import {{startEngine,ORIGIN,REQUEST_PATH}} from {json.dumps(runtime)};
import {{access}} from 'node:fs/promises';
const launch=()=>({{qualified:true,engineImageDigest:'sha256:898699c2d96c23a4120915174b81bdc25b4abcda4077151aa6a08f001406fa65',origin:ORIGIN,requestPath:REQUEST_PATH,executable:{json.dumps(sys.executable)},argv:['-u','-c',{json.dumps(script)}],probe:async()=>{{try{{await access({json.dumps(str(pidfile))});}}catch{{throw Object.assign(Error('not ready'),{{code:'RENDERER_NOT_READY'}});}}}}}});
const engine = await startEngine({{config:{{startupMs:1000}},launch,verifyFiles:async()=>({{fileIntegrity:{{}},verifyUnchanged:async()=>{{}}}})}});
await engine.stop();
'''
            code = supervisor.supervise([shutil.which('node'), '--input-type=module', '-e', node], env=os.environ,
                hard_seconds=4, retention_seconds=1, grace_seconds=.05)
            self.assertEqual(code, 0)
            pid = int(pidfile.read_text())
            for _ in range(20):
                supervisor.reap()
                try: os.kill(pid, 0)
                except ProcessLookupError: break
                time.sleep(.01)
            else: self.fail('Owned renderer descendant survived runtime exit')

    def test_invalid_deadlines(self):
        for value in ('-1', '0', '1.5', '0600', '1801', 'NaN'):
            with self.assertRaises(ValueError):
                supervisor.seconds({'TEST': value}, 'TEST', 600, 60, 1800)


    def test_production_values_and_fixed_argv(self):
        with patch.dict(os.environ, {}, clear=True), patch.object(supervisor, 'subreaper'), patch.object(supervisor, 'supervise', return_value=0) as run, patch.object(sys, 'argv', ['supervisor.py']):
            self.assertEqual(supervisor.main(), 0)
            args, kwargs = run.call_args
            self.assertEqual(args[0], ['/opt/node/bin/node', '/opt/service-road/infra/renderer/job-image/runtime.mjs', '--supervised'])
            self.assertEqual(kwargs['hard_seconds'], 1800)
            self.assertEqual(kwargs['retention_seconds'], 75)
        for variable, value in [('RENDERER_HARD_TIMEOUT_SECONDS', '1801'), ('RENDERER_HARD_TIMEOUT_SECONDS', '600'), ('RENDERER_RETENTION_GRACE_SECONDS', '120')]:
            with patch.dict(os.environ, {variable: value}, clear=True), patch.object(supervisor, 'supervise') as run, patch.object(sys, 'argv', ['supervisor.py']):
                self.assertEqual(supervisor.main(), 1)
                run.assert_not_called()

    def test_soft_deadline_preserves_reserved_terminal_window(self):
        with tempfile.TemporaryDirectory() as tmp:
            terminal = Path(tmp) / 'terminal'
            script = f'''import signal,time,sys
from pathlib import Path
def stop(*_):
 time.sleep(.04)
 Path({str(terminal)!r}).write_text('typed terminal retained')
 sys.exit(0)
signal.signal(signal.SIGTERM,stop)
while True: time.sleep(.01)
'''
            start = time.monotonic()
            code = supervisor.supervise([sys.executable, '-c', script], env=os.environ, hard_seconds=.35, retention_seconds=.15, grace_seconds=.01)
            self.assertEqual(code, 124)
            self.assertEqual(terminal.read_text(), 'typed terminal retained')
            self.assertLess(time.monotonic() - start, .65)


if __name__ == '__main__':
    unittest.main()
