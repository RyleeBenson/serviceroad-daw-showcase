#!/usr/bin/env python3
"""Fixed read-only image/model qualification. Never initializes the model."""
import hashlib
import json
import os
from pathlib import Path
import re
import signal
import stat
import sys
import time

ENGINE_PATH = '/app/audiocpp_server'
ENGINE_SHA256 = 'cc1fca205dfbc067c0e62352a13c413f58587ed7f57cfb44dbc17cf1e33687d7'
MODEL_PATH = '/models/Yue2-3B-Q4_0/yue2-3b-q4_0.gguf'
MOUNT_PATH = '/models/Yue2-3B-Q4_0'
MODEL_SOURCE = '//stmediagen788794672fc6.file.core.windows.net/models'
SECURITY_RECEIPT = '/opt/service-road/infra/renderer/job-image/build-security-receipt.json'


def decode_mount(value):
    return re.sub(r'\\([0-7]{3})', lambda m: chr(int(m.group(1), 8)), value)


def verify_mount(text):
    matches = []
    for line in text.splitlines():
        fields = line.split()
        if len(fields) < 10 or '-' not in fields:
            continue
        split = fields.index('-')
        if split < 6 or len(fields) < split + 4:
            continue
        if decode_mount(fields[4]).startswith(MOUNT_PATH + '/'):
            raise ValueError('Nested model mount override')
        if decode_mount(fields[4]) != MOUNT_PATH:
            continue
        source = decode_mount(fields[split + 2])
        options = set(fields[5].split(','))
        root = decode_mount(fields[3])
        if fields[split + 1] != 'cifs' or source != MODEL_SOURCE or root != '/Yue2-3B-Q4_0' or 'ro' not in options or 'rw' in options:
            raise ValueError('Unqualified model mount')
        matches.append({'mountPath': MOUNT_PATH, 'root': root, 'source': MODEL_SOURCE,
                        'filesystem': 'cifs', 'readOnly': True})
    if len(matches) != 1:
        raise ValueError('Exact model mount is missing or ambiguous')
    return matches[0]


def fingerprint(st):
    return (st.st_dev, st.st_ino, st.st_size, st.st_mtime_ns, st.st_ctime_ns)


def hash_file(path, deadline, maximum_bytes):
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_CLOEXEC)
    try:
        before = os.fstat(fd)
        if not stat.S_ISREG(before.st_mode) or before.st_size < 1 or before.st_size > maximum_bytes:
            raise ValueError('Invalid fixed file')
        digest = hashlib.sha256()
        count = 0
        while True:
            if time.monotonic() >= deadline:
                raise TimeoutError('Qualification deadline')
            chunk = os.read(fd, 128 * 1024)
            if not chunk:
                break
            count += len(chunk)
            if count > maximum_bytes:
                raise ValueError('Fixed file exceeded byte bound')
            digest.update(chunk)
        after = os.fstat(fd)
        final = os.stat(path, follow_symlinks=False)
        if count != before.st_size or fingerprint(before) != fingerprint(after) or fingerprint(after) != fingerprint(final):
            raise ValueError('Fixed file changed during read')
        return {'sha256': digest.hexdigest(), 'bytes': count}
    finally:
        os.close(fd)


def read_fixed_text(path):
    with open(path, 'rb') as stream:
        value = stream.read(1024 ** 2 + 1)
    if len(value) > 1024 ** 2:
        raise ValueError('Fixed metadata exceeded byte bound')
    return value.decode('utf-8', errors='strict')


def qualification(*, deadline, read_text=read_fixed_text, hash_impl=hash_file):
    mount = verify_mount(read_text('/proc/self/mountinfo'))
    engine = hash_impl(ENGINE_PATH, deadline, 512 * 1024 ** 2)
    if engine['sha256'] != ENGINE_SHA256:
        raise ValueError('Engine binary hash changed')
    model = hash_impl(MODEL_PATH, deadline, 16 * 1024 ** 3)
    trust = hash_impl('/etc/ssl/certs/ca-certificates.crt', deadline, 32 * 1024 ** 2)
    security = hash_impl(SECURITY_RECEIPT, deadline, 1024 ** 2)
    if verify_mount(read_text('/proc/self/mountinfo')) != mount:
        raise ValueError('Model mount changed during qualification')
    release = read_text('/etc/os-release')
    if 'ID=ubuntu\n' not in release or 'VERSION_ID="24.04"' not in release:
        raise ValueError('Unexpected image distribution')
    return {'schemaVersion': 1, 'kind': 'renderer-image-model-read-only-qualification-v1',
            'modelInitialized': False, 'inferencePosted': False, 'mount': mount,
            'engine': engine, 'model': model, 'systemCaBundle': trust,
            'buildSecurityReceipt': security, 'distribution': {'id': 'ubuntu', 'versionId': '24.04'}}


def main():
    if len(sys.argv) != 1 or sys.platform != 'linux':
        return 1
    os.umask(0o077)
    try:
        ms = os.environ.get('RENDERER_QUALIFICATION_BUDGET_MS', '')
        if not re.fullmatch(r'[1-9]\d{0,5}', ms) or int(ms) > 225000:
            raise ValueError('Fixed qualification budget required')
        def timeout(_sig, _frame):
            raise TimeoutError('Qualification deadline')
        signal.signal(signal.SIGALRM, timeout)
        signal.setitimer(signal.ITIMER_REAL, int(ms) / 1000)
        value = qualification(deadline=time.monotonic() + int(ms) / 1000)
        print(json.dumps(value, sort_keys=True, separators=(',', ':')), flush=True)
        return 0
    except Exception:
        print('{"schemaVersion":1,"qualified":false,"code":"RENDERER_QUALIFICATION_FAILED"}', flush=True)
        return 1
    finally:
        signal.setitimer(signal.ITIMER_REAL, 0)


if __name__ == '__main__':
    sys.exit(main())
