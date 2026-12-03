"""Focused offline assertions for the observed transient replica-read failure."""
import importlib.util
import contextlib
import io
import json
from pathlib import Path
import subprocess
import threading
import time
import unittest

spec = importlib.util.spec_from_file_location('read_control_replicas', Path(__file__).with_name('read-control-replicas.py'))
m = importlib.util.module_from_spec(spec)
spec.loader.exec_module(m)
PREFIX = 'ca-serviceroad-control-api--'


def response(code=0, out='[]', err=''):
    return subprocess.CompletedProcess([], code, out, err)


class ReplicaReadTests(unittest.TestCase):
    def test_all_revisions_including_inactive_four_at_once_and_ordered(self):
        lock = threading.Lock()
        active = peak = 0
        calls = []
        def run(command, **kwargs):
            nonlocal active, peak
            name = command[command.index('--revision') + 1]
            with lock:
                active += 1
                peak = max(peak, active)
                calls.append(name)
            self.assertLessEqual(kwargs['timeout'], 45)
            self.assertEqual(command[command.index('--name')+1], 'ca-serviceroad-control-api')
            self.assertEqual(command[command.index('--resource-group')+1], '<resource-group>')
            time.sleep(0.02)
            with lock: active -= 1
            return response(out=json.dumps([{'name': name + '-replica'}]))
        rows = [{'name': PREFIX + str(i), 'properties': {'active': False}} for i in range(12)]
        result = m.collect(rows, runner=run)
        self.assertEqual(list(result), [r['name'] for r in rows])
        self.assertEqual(set(calls), set(result))
        self.assertEqual(peak, 4)

    def test_explicit_service_unavailable_then_success(self):
        calls, delays = [], []
        def run(command, **kwargs):
            calls.append(command)
            return response(1, err='ERROR: Service Unavailable(<!DOCTYPE html PUBLIC \"-//W3C//DTD XHTML 1.0 Transitional//EN\"><title>AzureResourceManager</title>Our services aren’t available right now...)') if len(calls) == 1 else response()
        self.assertEqual(m.collect([{'name': PREFIX+'0000057'}], runner=run, sleep=delays.append), {PREFIX+'0000057': []})
        self.assertEqual(len(calls), 2)
        self.assertEqual(delays, [1])

    def test_transient_attempts_are_bounded(self):
        calls, delays = [], []
        def run(*args, **kwargs):
            calls.append(1)
            return response(1, err='ERROR: HTTP 429')
        with self.assertRaisesRegex(ValueError, 'no inventory published'):
            m.collect([{'name': PREFIX+'1'}], runner=run, sleep=delays.append)
        self.assertEqual(len(calls), 3)
        self.assertEqual(delays, [1, 2])

    def test_access_missing_unknown_and_bad_output_never_retry(self):
        cases = [response(1, err='ERROR: (AuthorizationFailed) HTTP 403 ServiceUnavailable'),
                 response(1, err='HTTP 401'), response(1, err='ERROR: (ResourceNotFound) HTTP 404'),
                 response(1, err='Unrecognized failure'), response(out='{broken'), response(out='{}')]
        for case in cases:
            with self.subTest(case=str(case)):
                calls, delays = [], []
                def run(*args, **kwargs):
                    calls.append(1)
                    if isinstance(case, Exception): raise case
                    return case
                with self.assertRaises(ValueError):
                    m.collect([{'name': PREFIX+'1'}], runner=run, sleep=delays.append)
                self.assertEqual(len(calls), 1)
                self.assertEqual(delays, [])

    def test_local_timeout_then_success_retries_exact_read(self):
        calls, delays = [], []
        def run(command, **kwargs):
            calls.append((command, kwargs['timeout']))
            if len(calls) == 1:
                raise subprocess.TimeoutExpired(command, kwargs['timeout'], output=b'[{partial')
            return response()
        self.assertEqual(m.collect([{'name': PREFIX+'1'}], runner=run, sleep=delays.append), {PREFIX+'1': []})
        self.assertEqual(calls[0][0], calls[1][0])
        self.assertEqual([call[1] for call in calls], [45, 45])
        self.assertEqual(delays, [1])

    def test_timeout_exhaustion_and_transient_failures_share_retry_budget(self):
        for mixed in (False, True):
            calls, delays = [], []
            def run(command, **kwargs):
                calls.append(1)
                if mixed and len(calls) == 2:
                    return response(1, err='HTTP 503')
                raise subprocess.TimeoutExpired(command, kwargs['timeout'])
            with self.subTest(mixed=mixed), self.assertRaisesRegex(ValueError, 'timed out.*no inventory published'):
                m.collect([{'name': PREFIX+'1'}], runner=run, sleep=delays.append)
            self.assertEqual(len(calls), 3)
            self.assertEqual(delays, [1, 2])

    def test_timeout_with_partial_denial_never_retries_or_leaks_body(self):
        for stderr in ('HTTP 401 private-body', b'HTTP 403 private-body',
                       b'ERROR: (ResourceNotFound) HTTP 503 private-body',
                       'PermissionDenied; temporarily unavailable private-body'):
            calls, delays = [], []
            def run(command, **kwargs):
                calls.append(1)
                raise subprocess.TimeoutExpired(command, kwargs['timeout'], stderr=stderr)
            with self.subTest(stderr=stderr), self.assertRaisesRegex(ValueError, 'no inventory published') as caught:
                m.collect([{'name': PREFIX+'1'}], runner=run, sleep=delays.append)
            self.assertNotIn('private-body', str(caught.exception))
            self.assertEqual(len(calls), 1)
            self.assertEqual(delays, [])

    def test_timeout_retry_respects_global_deadline_and_cancellation(self):
        target = m.deployment_values()
        for cancel in (False, True):
            clock, calls, delays = [290], [], []
            stopped = threading.Event()
            def run(command, **kwargs):
                calls.append(kwargs['timeout'])
                clock[0] = 291 if cancel else 300
                if cancel:
                    stopped.set()
                raise subprocess.TimeoutExpired(command, kwargs['timeout'])
            with self.subTest(cancel=cancel), self.assertRaisesRegex(ValueError, 'time bound'):
                m.read_revision(PREFIX+'1', target, 300, stopped, run, delays.append, lambda: clock[0])
            self.assertEqual(calls, [10])
            self.assertEqual(delays, [])

    def test_error_label_retains_code_without_html_or_body(self):
        self.assertEqual(m.failure_label('ERROR: Service Unavailable(<!DOCTYPE html>body)', 1), 'Service_Unavailable')
        self.assertEqual(m.failure_label('ERROR: (AuthorizationFailed) private diagnostic', 1), 'AuthorizationFailed')
        self.assertEqual(m.failure_label('unknown private diagnostic', 7), 'unclassified_cli_exit_7')

    def test_validation_happens_before_any_read(self):
        for rows in [[{'name': PREFIX+'1'}, {'name': 'other-app--1'}], [{'name': PREFIX+'1'}]*2, {}]:
            with self.assertRaises(ValueError):
                m.collect(rows, runner=lambda *a, **k: self.fail('No read before full validation'))

    def test_incomplete_inventory_publishes_nothing_and_deadline_blocks_reads(self):
        output = io.StringIO()
        def run(command, **kwargs):
            return response() if command[command.index('--revision')+1].endswith('1') else response(1, err='HTTP 403')
        with contextlib.redirect_stdout(output), self.assertRaises(ValueError):
            m.collect([{'name': PREFIX+'1'}, {'name': PREFIX+'2'}], runner=run)
        self.assertEqual(output.getvalue(), '')
        ticks = iter([0, 301])
        with self.assertRaisesRegex(ValueError, 'time bound'):
            m.collect([{'name': PREFIX+'1'}], now=lambda: next(ticks), runner=lambda *a, **k: self.fail('No read after deadline'))

    def test_known_temporary_network_errors_and_denials(self):
        for text in ['HTTP 503', 'status code: 502', 'ConnectionResetError', 'Temporary failure in name resolution', '(TooManyRequests)', 'ERROR: Too Many Requests(<html>)']:
            self.assertTrue(m.transient_failure(text), text)
        for text in ['SSL certificate verification failed', 'ConnectionError', 'HTTP 403; HTTP 503', 'PermissionDenied; temporarily unavailable', 'ERROR: Service Unavailable(<!DOCTYPE html> HTTP 403 Forbidden)', '<html>Service Unavailable</html>']:
            self.assertFalse(m.transient_failure(text), text)


if __name__ == '__main__':
    unittest.main()
