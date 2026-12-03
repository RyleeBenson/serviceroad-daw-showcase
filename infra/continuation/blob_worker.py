#!/usr/bin/env python3
"""Attempt-scoped managed-identity transport. No deployment or inference setup.

Runtime image activation and scoped grants are separate reviewed operations.
Input filenames are fixed; generated artifacts are create-only and result last.
"""
import datetime as dt
import json
import os
from pathlib import Path
import re
import signal
import time
import subprocess
import sys
import urllib.parse

from runner import ARTIFACTS, Cancelled, read_json, safe_file, sha

# Full native context, float32 stereo, RIFF header. These are transport bounds,
# not a promised musical duration or the old reconstruction 60-second ceiling.
MAX_ARTIFACT_BYTES = 24576 * 1920 * 2 * 4 + 44
MAX_SOURCE_BYTES = 1024 * 1024 * 1024
MAX_METADATA_BYTES = 1024 * 1024
INPUTS = ('input/selected.wav', 'input/conditioning.abc', 'source-conversion.json', 'conditioning-evidence.json')


def blob_http_error(operation, response, artifact):
    """Bounded service identity only; never response bodies, URLs or credentials."""
    label = 'Blob read' if operation == 'read' else 'Create-only Blob write'
    code = response.headers.get('x-ms-error-code', '')
    request_id = response.headers.get('x-ms-request-id', '')
    code = code if isinstance(code, str) and re.fullmatch(r'[A-Za-z][A-Za-z0-9]{0,127}', code) else 'unknown'
    request_id = request_id if isinstance(request_id, str) and re.fullmatch(
        r'[a-fA-F0-9]{8}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{12}', request_id) else 'unknown'
    allowed = ('request.json', 'result.json', *INPUTS, *ARTIFACTS.values())
    artifact = artifact if artifact in allowed else 'unknown'
    return RuntimeError(f'{label} failed: HTTP {response.status_code}, code={code}, requestId={request_id}, artifact={artifact}')


def required(name):
    value = os.environ.get(name, '')
    if not value:
        raise ValueError('missing ' + name)
    return value


def resolve_boundary(environment):
    account = environment['CONTINUATION_STORAGE_ACCOUNT']
    container = environment.get('CONTINUATION_CONTAINER', 'service-road-assets')
    if not re.fullmatch(r'[a-z0-9]{3,24}', account) or not re.fullmatch(r'[a-z0-9][a-z0-9-]{1,61}[a-z0-9]', container):
        raise ValueError('invalid storage account/container')
    request_blob = environment['CONTINUATION_REQUEST_BLOB']
    match = re.fullmatch(r'continuation-jobs/v1/requests/([a-fA-F0-9]{8}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{12})/request\.json', request_blob)
    if not match:
        raise ValueError('request outside continuation request namespace')
    job_id = match.group(1); prefix = environment['CONTINUATION_OUTPUT_PREFIX']
    if prefix != 'continuation-jobs/v1/outputs/' + job_id + '/':
        raise ValueError('generated output namespace must match attempt ID')
    expected = environment['CONTINUATION_REQUEST_SHA256']
    if not re.fullmatch(r'[a-f0-9]{64}', expected):
        raise ValueError('invalid request hash')
    return account, container, request_blob, job_id, prefix, expected


def publishable_artifacts(root, result):
    selected = {}
    for key, entry in result.get('artifacts', {}).items():
        if key not in ARTIFACTS or entry.get('path') != ARTIFACTS[key]:
            raise ValueError('unknown artifact path/key')
        # Failed output bytes remain locally retained; only diagnostic logs can
        # be advertised for a failed attempt. Successful outputs include full
        # and suffix, and are verified independently by the app on download.
        if result.get('status') != 'completed' and key != 'log':
            continue
        path = safe_file(root, entry['path'])
        if path.stat().st_size != entry.get('byteCount') or sha(path) != entry.get('sha256'):
            raise ValueError('runner artifact identity changed before upload')
        if path.stat().st_size > MAX_ARTIFACT_BYTES:
            raise ValueError('artifact exceeds native-context transport bound')
        selected[key] = entry
    if result.get('status') == 'completed' and set(selected) != set(ARTIFACTS):
        raise ValueError('successful result missing native artifacts')
    return selected


class AttemptCancellation:
    """Signals only this worker's fresh child process group, never other jobs."""
    def __init__(self, root):
        self.root = root
        self.child = None
        self.cancelled = False
        self.sent_at = None
        self.previous = {}

    def install(self):
        self.previous = {sig: signal.signal(sig, self.handle) for sig in (signal.SIGTERM, signal.SIGINT)}

    def restore(self):
        for sig, previous in self.previous.items():
            signal.signal(sig, previous)

    def handle(self, _sig, _frame):
        self.cancelled = True
        (self.root/'cancel.request').touch(exist_ok=True)
        self.forward()

    def forward(self):
        if self.child is not None and self.child.poll() is None and self.sent_at is None:
            try:
                os.killpg(self.child.pid, signal.SIGTERM)
            except ProcessLookupError:
                pass
            self.sent_at = time.monotonic()

    def check(self):
        if self.cancelled:
            raise Cancelled('continuation Blob worker cancelled')

    def run(self, command):
        self.check()
        self.child = subprocess.Popen(command, start_new_session=True)
        # A signal can arrive between the precheck and Popen returning.
        if self.cancelled:
            self.forward()
        try:
            while self.child.poll() is None:
                if self.cancelled:
                    self.forward()
                    # Runner gives native five seconds. Allow terminal cleanup,
                    # then stop this attempt's group and confirm actual exit.
                    if self.sent_at is not None and time.monotonic()-self.sent_at > 10:
                        try:
                            os.killpg(self.child.pid, signal.SIGKILL)
                        except ProcessLookupError:
                            pass
                time.sleep(0.1)
            return self.child.wait()
        finally:
            # Runner may crash while its native descendant still runs. This
            # session was created by this invocation solely for this attempt.
            # Mirror the local adapter's orphan-group cleanup on every exit.
            try:
                os.killpg(self.child.pid, signal.SIGKILL)
            except ProcessLookupError:
                pass
            self.child.wait()


def main():
    # Static and isolated contract tests do not import cloud SDKs or authenticate.
    import requests
    from azure.identity import ManagedIdentityCredential

    account, container, request_blob, job_id, prefix, expected = resolve_boundary(os.environ)
    root = Path(os.environ.get('CONTINUATION_WORK_ROOT', '/work')) / job_id
    root.mkdir(parents=True, exist_ok=False, mode=0o700)
    credential = ManagedIdentityCredential(client_id=required('CONTINUATION_CLIENT_ID'))
    session = requests.Session(); base = f'https://{account}.blob.core.windows.net/{container}/'
    cancellation = AttemptCancellation(root); cancellation.install()

    def headers():
        token = credential.get_token('https://storage.azure.com/.default').token
        return {'Authorization': 'Bearer ' + token, 'x-ms-version': '2023-11-03',
                'x-ms-date': dt.datetime.now(dt.timezone.utc).strftime('%a, %d %b %Y %H:%M:%S GMT')}

    def get(blob, target, maximum):
        cancellation.check()
        # No automatic retry, redirect, or alternate destination for private files.
        response = session.get(base + urllib.parse.quote(blob, safe='/'), headers=headers(), stream=True,
                               timeout=(30, 180), allow_redirects=False)
        try:
            if response.status_code != 200:
                raise blob_http_error('read', response, target.relative_to(root).as_posix())
            target.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
            count = 0
            with target.open('xb') as stream:
                for chunk in response.iter_content(1024 * 1024):
                    cancellation.check()
                    count += len(chunk)
                    if count > maximum:
                        raise ValueError('input exceeds declared transport bound')
                    stream.write(chunk)
        finally:
            response.close()

    def put_new(blob, path):
        cancellation.check()
        size = path.stat().st_size
        if size > MAX_ARTIFACT_BYTES or not blob.startswith(prefix):
            raise ValueError('output path/size outside generated namespace bounds')
        h = headers(); h.update({'If-None-Match': '*', 'x-ms-blob-type': 'BlockBlob', 'Content-Length': str(size),
                                'Content-Type': 'application/octet-stream', 'x-ms-meta-sha256': sha(path)})
        with path.open('rb') as stream:
            response = session.put(base + urllib.parse.quote(blob, safe='/'), data=stream, headers=h,
                                   timeout=(30, 180), allow_redirects=False)
        try:
            if response.status_code != 201:
                raise blob_http_error('write', response, blob[len(prefix):])
        finally:
            response.close()

    try:
        request_path = root/'request.json'; get(request_blob, request_path, MAX_METADATA_BYTES)
        if sha(request_path) != expected:
            raise ValueError('request hash mismatch')
        request = read_json(request_path)
        if request.get('jobId') != job_id or request.get('mode') != 'continue_recording':
            raise ValueError('request identity does not match continuation namespace')
        request_prefix = request_blob.rsplit('/', 1)[0] + '/'
        for relative in INPUTS:
            maximum = MAX_SOURCE_BYTES if relative == 'input/selected.wav' else MAX_METADATA_BYTES
            get(request_prefix + relative, root/relative, maximum)
        if sha(root/'input/selected.wav') != request['source']['sha256'] or sha(root/'input/conditioning.abc') != request['conditioning']['sha256']:
            raise ValueError('prepared selected audio/ABC changed')
        timeout = required('CONTINUATION_RUN_TIMEOUT')
        command = [sys.executable, str(Path(__file__).with_name('runner.py')), '--request', str(request_path),
                   '--models', os.environ.get('CONTINUATION_MODELS', '/models'), '--engine',
                   os.environ.get('CONTINUATION_ENGINE', '/opt/continuation/bin/yue2-continue'), '--timeout-seconds', timeout]
        exit_code = cancellation.run(command)
        cancellation.check()
        result_path = root/'result.json'
        if not result_path.exists():
            raise RuntimeError('continuation runner ended without terminal result')
        result = read_json(result_path)
        if result.get('requestSha256') != expected or result.get('jobId') != job_id:
            raise ValueError('runner request binding mismatch')
        selected = publishable_artifacts(root, result)
        for entry in selected.values():
            put_new(prefix + entry['path'], root/entry['path'])
        # Error results cannot advertise incomplete audio not uploaded above.
        # Keep the exact local result and publish a separate transport envelope.
        published = dict(result, artifacts=selected)
        final_path = root/'published-result.json'
        with final_path.open('x', encoding='utf-8') as stream:
            json.dump(published, stream, indent=2, allow_nan=False); stream.write('\n')
        if final_path.stat().st_size > MAX_METADATA_BYTES:
            raise ValueError('result exceeds metadata transport bound')
        put_new(prefix+'result.json', final_path)
        cancellation.check()
        print(json.dumps({'jobId':job_id,'status':result.get('status'),'outputPrefix':prefix,'artifactsCreated':len(selected)+1}))
        return exit_code
    finally:
        cancellation.restore(); credential.close(); session.close()


if __name__ == '__main__':
    raise SystemExit(main())
