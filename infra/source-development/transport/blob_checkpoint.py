"""Experimental create-only Blob publication, with exact remote byte readback.

No network happens at import. Managed identity is the sole production credential
source. Every PUT is attempted at most once, including uncertain outcomes. A
logical checkpoint artifact may span independent <=64 MiB blobs; this is NOT
Put Block/List and does not increase the accepted single-Blob cap.
"""
from __future__ import annotations

import contextlib
import datetime as dt
import hashlib
import io
import json
import math
import os
import pathlib
import re
import signal
import stat
import threading
import time
import urllib.parse

MAX_BLOB_BYTES = 64 * 1024 * 1024
MAX_SOURCE_BYTES = 512 * 1024 * 1024
CHUNK_BYTES = 1024 * 1024


class DeadlineExceeded(RuntimeError):
    pass


class Cancelled(RuntimeError):
    pass


class PublicationUncertain(RuntimeError):
    """A PUT was dispatched; it must not be repeated automatically."""


def safe_relative(value):
    if not isinstance(value, str) or not value or len(value) > 1024:
        raise ValueError('invalid relative artifact path')
    if any(not re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9._-]{0,200}', p)
           or p in ('.', '..') for p in value.split('/')):
        raise ValueError('artifact path must contain only safe relative components')
    return value


def checked_path(root, relative, *, must_exist=True):
    root = pathlib.Path(root)
    if root.is_symlink() or not root.is_dir():
        raise ValueError('artifact root must be a real directory')
    target = root / safe_relative(relative)
    cursor = root
    for part in pathlib.PurePosixPath(relative).parts:
        cursor = cursor / part
        if cursor.is_symlink():
            raise ValueError('symlink artifact paths are forbidden')
    if not target.resolve(strict=must_exist).is_relative_to(root.resolve()):
        raise ValueError('artifact path escapes root')
    if must_exist and not stat.S_ISREG(target.lstat().st_mode):
        raise ValueError('artifact must be a regular file')
    return target


def fingerprint(s):
    return s.st_dev, s.st_ino, s.st_size, s.st_mtime_ns, s.st_ctime_ns


@contextlib.contextmanager
def open_immutable(path):
    path = pathlib.Path(path)
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW)
    with os.fdopen(fd, 'rb') as stream:
        before = os.fstat(stream.fileno())
        if not stat.S_ISREG(before.st_mode):
            raise ValueError('only regular file artifacts are accepted')
        if fingerprint(before) != fingerprint(path.stat(follow_symlinks=False)):
            raise ValueError('artifact changed before read')
        yield stream, before
        if (fingerprint(before) != fingerprint(os.fstat(stream.fileno())) or
                fingerprint(before) != fingerprint(path.stat(follow_symlinks=False))):
            raise ValueError('artifact changed while its bytes were read')


def file_identity(path, gate=None, maximum=None):
    digest = hashlib.sha256()
    with open_immutable(path) as (stream, before):
        if maximum is not None and before.st_size > maximum:
            raise ValueError('artifact exceeds declared byte bound')
        for chunk in iter(lambda: stream.read(CHUNK_BYTES), b''):
            if gate: gate.check()
            digest.update(chunk)
    return {'sha256': digest.hexdigest(), 'byteCount': before.st_size}


def write_new(path, data):
    path = pathlib.Path(path)
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
    with os.fdopen(fd, 'wb') as stream:
        stream.write(data)
        stream.flush()
        os.fsync(stream.fileno())
    fd = os.open(path.parent, os.O_RDONLY | os.O_DIRECTORY)
    try: os.fsync(fd)
    finally: os.close(fd)


def write_json_new(path, value):
    raw = (json.dumps(value, sort_keys=True, indent=2, allow_nan=False) + '\n').encode()
    write_new(path, raw)
    return hashlib.sha256(raw).hexdigest()


class Deadline:
    def __init__(self, monotonic_end, cancel_requested=lambda: False):
        if (isinstance(monotonic_end, bool) or not isinstance(monotonic_end, (int, float))
                or not math.isfinite(monotonic_end)):
            raise ValueError('finite total monotonic deadline is required')
        self.end = monotonic_end
        self.cancel_requested = cancel_requested

    def check(self):
        if self.cancel_requested():
            raise Cancelled('operation cancelled')
        if time.monotonic() >= self.end:
            raise DeadlineExceeded('total operation deadline expired')

    def timeout(self):
        self.check()
        remaining = self.end - time.monotonic()
        return min(10.0, remaining / 2), min(30.0, remaining / 2)

    @contextlib.contextmanager
    def interruptible_io(self):
        """POSIX wall deadline/cancellation even when a peer trickles bytes.

        requests' socket read timeout alone is NOT a total deadline. Production
        calls run on the main Linux host thread so SIGALRM can interrupt tokens,
        connects, body upload, and slow streaming reads. Refuse an incompatible
        caller rather than silently weakening that contract.
        """
        self.check()
        if threading.current_thread() is not threading.main_thread() or not hasattr(signal, 'setitimer'):
            raise RuntimeError('bounded Blob transport requires POSIX main thread')
        if signal.getitimer(signal.ITIMER_REAL) != (0.0, 0.0):
            raise RuntimeError('another real-time alarm is active')
        previous = signal.getsignal(signal.SIGALRM)
        def tick(_signum, _frame):
            self.check()
        signal.signal(signal.SIGALRM, tick)
        signal.setitimer(signal.ITIMER_REAL, min(.2, max(.001, self.end-time.monotonic())), .2)
        try:
            yield
            self.check()
        finally:
            signal.setitimer(signal.ITIMER_REAL, 0)
            signal.signal(signal.SIGALRM, previous)


class BlobStore:
    """One account/container, exact request namespace and exact output prefix."""
    def __init__(self, *, account, container, job_id, credential, session, gate, journal_dir):
        if not re.fullmatch(r'[a-z0-9]{3,24}', account):
            raise ValueError('invalid storage account')
        if not re.fullmatch(r'[a-z0-9][a-z0-9-]{1,61}[a-z0-9]', container):
            raise ValueError('invalid storage container')
        if not re.fullmatch(r'[A-Za-z0-9-]{1,128}', job_id):
            raise ValueError('invalid job ID')
        self.base = f'https://{account}.blob.core.windows.net/{container}/'
        self.request_prefix = f'source-development-jobs/v1/requests/{job_id}/'
        self.output_prefix = f'source-development-jobs/v1/outputs/{job_id}/'
        self.credential, self.session, self.gate = credential, session, gate
        self.journal = pathlib.Path(journal_dir)
        self.journal.mkdir(exist_ok=False)
        self.attempted = set()
        self.readbacks = {}

    def _headers(self):
        # No token is persisted, printed, placed in a URL or passed to a child.
        token = self.credential.get_token('https://storage.azure.com/.default').token
        return {'Authorization': 'Bearer ' + token, 'x-ms-version': '2023-11-03',
                'x-ms-date': dt.datetime.now(dt.timezone.utc).strftime('%a, %d %b %Y %H:%M:%S GMT')}

    def _url(self, blob, *, output=False):
        prefix = self.output_prefix if output else self.request_prefix
        if not isinstance(blob, str) or not blob.startswith(prefix):
            raise ValueError('Blob path is outside its exact job namespace')
        safe_relative(blob[len(prefix):])
        return self.base + urllib.parse.quote(blob, safe='/')

    @staticmethod
    def _status(response, expected, operation):
        if response.status_code != expected:
            code = response.headers.get('x-ms-error-code', 'unknown')
            if not re.fullmatch(r'[A-Za-z0-9_-]{1,100}', code): code = 'invalid_error_code'
            raise RuntimeError(f'{operation}: HTTP {response.status_code}, code={code}')

    def download(self, relative, target, *, expected_sha256, expected_bytes=None, maximum=MAX_SOURCE_BYTES):
        blob = self.request_prefix + safe_relative(relative)
        url = self._url(blob)
        digest, count = hashlib.sha256(), 0
        target = pathlib.Path(target)
        with self.gate.interruptible_io():
            response = self.session.get(url, headers=self._headers(), stream=True,
                                        timeout=self.gate.timeout(), allow_redirects=False)
            try:
                self._status(response, 200, 'Blob read failed')
                fd = os.open(target, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
                with os.fdopen(fd, 'wb') as stream:
                    for chunk in response.iter_content(CHUNK_BYTES):
                        self.gate.check()
                        count += len(chunk)
                        if count > maximum or (expected_bytes is not None and count > expected_bytes):
                            raise ValueError('input exceeds declared transport bound')
                        digest.update(chunk); stream.write(chunk)
                    stream.flush(); os.fsync(stream.fileno())
            finally:
                response.close()
        if digest.hexdigest() != expected_sha256 or (expected_bytes is not None and count != expected_bytes):
            raise ValueError('downloaded artifact hash or byte count mismatch')
        return {'sha256': digest.hexdigest(), 'byteCount': count}

    def read_prior_blob(self, prior_job_id, relative, *, expected, maximum=MAX_BLOB_BYTES):
        """Read-only reuse of an explicitly request-bound former job artifact.

        The host passes only the admitted old checkpoint's deterministic paths,
        never arbitrary URLs. Each actual body is independently hash-verified.
        """
        if not re.fullmatch(r'[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}',prior_job_id):
            raise ValueError('invalid explicitly admitted prior job UUID')
        relative=safe_relative(relative)
        if not relative.startswith('checkpoint/'):
            raise ValueError('checkpoint reuse cannot read unrelated job artifacts')
        if expected['byteCount']>maximum or expected['byteCount']>MAX_BLOB_BYTES:
            raise ValueError('prior Blob exceeds declared bound')
        url=self.base+f'source-development-jobs/v1/outputs/{prior_job_id}/'+relative
        content=bytearray();digest_=hashlib.sha256()
        with self.gate.interruptible_io():
            response=self.session.get(url,headers=self._headers(),stream=True,
                                      timeout=self.gate.timeout(),allow_redirects=False)
            try:
                self._status(response,200,'Prior checkpoint read failed')
                for chunk in response.iter_content(CHUNK_BYTES):
                    self.gate.check();content.extend(chunk)
                    if len(content)>expected['byteCount'] or len(content)>maximum:
                        raise ValueError('prior checkpoint read exceeds exact bound')
                    digest_.update(chunk)
            finally:response.close()
        if len(content)!=expected['byteCount'] or digest_.hexdigest()!=expected['sha256']:
            raise ValueError('prior checkpoint body hash or byte count mismatch')
        return bytes(content)

    def put_bytes_readback(self, relative, data, *, aggregate_digest=None):
        """Returns only after the actual stored body hash and size are verified."""
        relative = safe_relative(relative)
        if not isinstance(data, bytes) or len(data) > MAX_BLOB_BYTES:
            raise ValueError('output exceeds the single-Put-Blob artifact cap')
        url = self._url(self.output_prefix + relative, output=True)
        if relative in self.attempted:
            raise PublicationUncertain('a prior PUT attempt may have executed; retry forbidden: ' + relative)
        identity = {'sha256': hashlib.sha256(data).hexdigest(), 'byteCount': len(data)}
        # Durable local dispatch record BEFORE PUT, including known-failed writes.
        # Restarting the same job root fails; recovery must READ before deciding.
        journal_name = hashlib.sha256(relative.encode()).hexdigest() + '.json'
        write_json_new(self.journal/journal_name, {'path': relative, **identity,
                       'state': 'put_dispatch_may_execute_no_automatic_retry'})
        self.attempted.add(relative)
        with self.gate.interruptible_io():
            headers = self._headers()
            headers.update({'If-None-Match': '*', 'x-ms-blob-type': 'BlockBlob',
                            'Content-Length': str(len(data)), 'Content-Type': 'application/octet-stream',
                            'x-ms-meta-sha256': identity['sha256']})
            try:
                response = self.session.put(url, data=data, headers=headers,
                                            timeout=self.gate.timeout(), allow_redirects=False)
            except (Cancelled, DeadlineExceeded):
                raise
            except Exception as error:
                raise PublicationUncertain('create-only PUT outcome uncertain; no retry: ' + relative) from error
            try: self._status(response, 201, 'Create-only Blob write failed')
            finally: response.close()
        observed = self.readback(relative, expected=identity, digest=aggregate_digest)
        self.readbacks[relative] = observed
        return observed

    def readback(self, relative, *, expected, digest=None):
        url = self._url(self.output_prefix + safe_relative(relative), output=True)
        total, actual = 0, hashlib.sha256()
        if expected['byteCount'] > MAX_BLOB_BYTES:
            raise ValueError('readback exceeds the single-Blob cap')
        with self.gate.interruptible_io():
            response = self.session.get(url, headers=self._headers(), stream=True,
                                        timeout=self.gate.timeout(), allow_redirects=False)
            try:
                self._status(response, 200, 'Blob readback failed')
                for chunk in response.iter_content(CHUNK_BYTES):
                    self.gate.check(); total += len(chunk)
                    if total > expected['byteCount'] or total > MAX_BLOB_BYTES:
                        raise ValueError('readback byte count exceeds exact bound')
                    actual.update(chunk)
                    if digest is not None: digest.update(chunk)
            finally: response.close()
        if (total, actual.hexdigest()) != (expected['byteCount'], expected['sha256']):
            raise ValueError('remote body readback hash or byte count mismatch')
        return {'path': relative, **expected, 'readbackVerified': True}

    def publish_file(self, relative, path, *, expected=None, allow_parts=False):
        relative = safe_relative(relative)
        observed = file_identity(path, self.gate)
        if expected is not None and observed != expected:
            raise ValueError('local artifact differs from bound manifest')
        size = observed['byteCount']
        if size > MAX_BLOB_BYTES and not allow_parts:
            raise ValueError('output exceeds the single-Put-Blob artifact cap')
        chunks, readback_hash, count = [], hashlib.sha256(), 0
        with open_immutable(path) as (stream, before):
            index = 0
            while count < size or (not size and index == 0):
                self.gate.check()
                data = stream.read(MAX_BLOB_BYTES)
                if size and not data: raise ValueError('artifact truncated during publication')
                name = relative if size <= MAX_BLOB_BYTES else relative + f'.part-{index:06d}'
                # Feed only actual remote readback bytes into the whole-file digest.
                row = self.put_bytes_readback(name, data, aggregate_digest=readback_hash)
                chunks.append({**row, 'offsetBytes': count})
                count += len(data); index += 1
        if count != size or readback_hash.hexdigest() != observed['sha256']:
            raise ValueError('ordered remote parts fail complete artifact verification')
        return {'path': relative, **observed, 'readbackVerified': True, 'parts': chunks}


class EncodingPublisher:
    def __init__(self, store, *, binding, source_binding=None):
        self.store, self.binding = store, binding
        self.source_binding = source_binding
        self.completed = None

    def __call__(self, root, receipt_path, receipt_hash, manifest):
        if self.completed is not None:
            raise ValueError('encoding checkpoint callback may execute only once')
        root = pathlib.Path(root)
        expected_names = {'encoded/semantic.i32', 'encoded/tokenizer-input-mono24.f32', 'tokenize.log'}
        if (not isinstance(manifest, list) or len(manifest) != len(expected_names) or
                {row.get('path') for row in manifest} != expected_names):
            raise ValueError('encoding manifest must contain exactly complete code, mono and coverage log artifacts')
        rows = []
        for row in manifest:
            path = checked_path(root, row['path'])
            expected = {'sha256': row['sha256'], 'byteCount': row['byteCount']}
            published = self.store.publish_file('checkpoint/' + row['path'], path,
                                               expected=expected, allow_parts=True)
            rows.append({**published, 'path': row['path']})
        receipt_path = pathlib.Path(receipt_path)
        if receipt_path != checked_path(root, 'encoding-checkpoint.json'):
            raise ValueError('unexpected encoding receipt path')
        raw_identity = file_identity(receipt_path, self.store.gate, MAX_BLOB_BYTES)
        if raw_identity['sha256'] != receipt_hash:
            raise ValueError('encoding receipt changed before publication')
        receipt = json.loads(receipt_path.read_bytes())
        if receipt.get('artifacts') != manifest or receipt.get('newSemanticGenerationStarted') is not False:
            raise ValueError('encoding receipt does not bind the complete pre-generation manifest')
        receipt_readback = self.store.publish_file('checkpoint/encoding-checkpoint.json', receipt_path, expected=raw_identity)
        # Publication marker binds request, operation, source obligations, budget
        # admission and all physical part readbacks. Marker is itself read back.
        marker = {'schemaVersion': 'serviceroad.experimental.encoding-publication.v1',
                  'status': 'complete_encoding_durable_not_music_qualified',
                  'binding': self.binding, 'sourceBinding': self.source_binding, 'receiptSha256': receipt_hash,
                  'receipt': receipt_readback, 'artifacts': rows, 'readbackVerified': True}
        marker_path = root/'encoding-publication.json'
        write_json_new(marker_path, marker)
        marker_readback = self.store.publish_file('checkpoint/encoding-publication.json', marker_path)
        self.completed = {**marker, 'publicationReceipt': marker_readback}
        return self.completed
