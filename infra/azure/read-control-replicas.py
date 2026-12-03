#!/usr/bin/env python3
"""Read every fixed CPU revision, with bounded concurrency and transient retries.

No inactive-revision exemption and no partial JSON publication. Failed observations
remain blockers; no authentication, missing-resource or malformed-output retry.
"""
from concurrent.futures import ThreadPoolExecutor, as_completed, TimeoutError as FuturesTimeout
import json
import re
import subprocess
import sys
import threading
import time
from target_config import deployment_values

MAX_WORKERS = 4
CALL_TIMEOUT_SECONDS = 45
COLLECTION_TIMEOUT_SECONDS = 300
MAX_RETRIES = 2


def permanent_failure(stderr):
    # Never let a timeout or secondary transient phrase mask an explicit denial.
    return bool(re.search(r'\b(?:AuthorizationFailed|AuthorizationFailure|AuthorizationPermissionMismatch|AuthenticationFailed|AuthenticationFailure|InvalidAuthenticationToken|ExpiredAuthenticationToken|Forbidden|Unauthorized|AccessDenied|PermissionDenied|ResourceNotFound)\b|(?:status(?:\s+code)?|HTTP)[\s:=]+(?:401|403|404)\b', stderr, re.I))


def transient_failure(stderr):
    if permanent_failure(stderr):
        return False
    return bool(re.search(
        r'(?m)^ERROR:[ \t]+(?:Service Unavailable|Too Many Requests|Internal Server Error|Bad Gateway|Gateway Timeout)\('
        r'|\((?:ServiceUnavailable|TooManyRequests|InternalServerError|BadGateway|GatewayTimeout)\)'
        r'|(?:status(?:\s+code)?|HTTP)[\s:=]+(?:429|5\d\d)\b'
        r'|\b(?:ConnectionResetError|RemoteDisconnected|ConnectTimeout|ReadTimeout)\b'
        r'|\b(?:connection reset by peer|temporary failure in name resolution|temporarily unavailable|connection timed out|read timed out)\b',
        stderr, re.I))


def failure_label(stderr, returncode):
    # Report a bounded code/known heading, never raw HTML, tokens or response bodies.
    match = re.search(r'(?m)^ERROR:[ \t]+\(([A-Za-z][A-Za-z0-9_]{0,63})\)', stderr)
    if match:
        return match.group(1)
    match = re.search(r'(?m)^ERROR:[ \t]+(Service Unavailable|Too Many Requests|Internal Server Error|Bad Gateway|Gateway Timeout)\(', stderr)
    if match:
        return match.group(1).replace(' ', '_')
    match = re.search(r'(?:status(?:\s+code)?|HTTP)[\s:=]+(\d{3})\b', stderr, re.I)
    if match:
        return 'HTTP_' + match.group(1)
    return 'unclassified_cli_exit_' + str(returncode)


def read_revision(name, target, deadline, stopped, runner=subprocess.run, sleep=time.sleep, now=time.monotonic):
    command = [
        'az', 'containerapp', 'replica', 'list', '--name', target['CONTROL_APP_NAME'],
        '--resource-group', target['CONTROL_RESOURCE_GROUP'], '--subscription', target['CONTROL_SUBSCRIPTION_ID'],
        '--revision', name, '--only-show-errors', '-o', 'json',
    ]
    for attempt in range(MAX_RETRIES + 1):
        remaining = deadline - now()
        if stopped.is_set() or remaining <= 0:
            raise ValueError('Replica collection cancelled or exceeded its time bound; no inventory published.')
        try:
            result = runner(command, text=True, capture_output=True, timeout=min(CALL_TIMEOUT_SECONDS, remaining))
        except subprocess.TimeoutExpired as error:
            # This idempotent read may be retried, but its partial output is
            # never an observation. TimeoutExpired stderr can be bytes even
            # with text=True; keep explicit denials terminal and diagnostics safe.
            stderr = error.stderr or ''
            if isinstance(stderr, bytes):
                stderr = stderr.decode('utf-8', errors='replace')
            if permanent_failure(stderr):
                label = failure_label(stderr, 'timeout')
                raise ValueError(f'Replica CLI read failed for {name} ({label}); no inventory published.') from error
            if attempt == MAX_RETRIES:
                raise ValueError(f'Replica read timed out for {name}; no inventory published.') from error
        else:
            if result.returncode == 0:
                try:
                    rows = json.loads(result.stdout)
                except (ValueError, TypeError) as error:
                    raise ValueError(f'Replica read returned invalid JSON for {name}; no inventory published.') from error
                if not isinstance(rows, list):
                    raise ValueError(f'Replica read returned a non-list for {name}; no inventory published.')
                return rows
            if attempt == MAX_RETRIES or not transient_failure(result.stderr or ''):
                label = failure_label(result.stderr or '', result.returncode)
                raise ValueError(f'Replica CLI read failed for {name} ({label}); no inventory published.')
        delay = 2 ** attempt
        if stopped.is_set() or deadline - now() <= delay:
            raise ValueError('Replica collection exceeded its time bound; no inventory published.')
        sleep(delay)
    raise AssertionError('Unreachable replica retry state')


def collect(rows, runner=subprocess.run, sleep=time.sleep, now=time.monotonic):
    target = deployment_values()
    if not isinstance(rows, list):
        raise ValueError('CPU revision inventory must be a complete list.')
    names = []
    for revision in rows:
        name = revision.get('name') if isinstance(revision, dict) else None
        if not isinstance(name, str) or not re.fullmatch(re.escape(target['CONTROL_APP_NAME']) + r'--[a-z0-9-]+', name):
            raise ValueError('Unexpected CPU revision name; replica read stopped.')
        if name in names:
            raise ValueError('Duplicate CPU revision name; replica read stopped.')
        names.append(name)
    deadline = now() + COLLECTION_TIMEOUT_SECONDS
    stopped = threading.Event()
    pool = ThreadPoolExecutor(max_workers=MAX_WORKERS)
    pending = {}
    replicas = {}
    try:
        pending = {pool.submit(read_revision, name, target, deadline, stopped, runner, sleep, now): name for name in names}
        for future in as_completed(pending, timeout=COLLECTION_TIMEOUT_SECONDS):
            replicas[pending[future]] = future.result()
        if now() > deadline:
            raise ValueError('Replica collection exceeded its time bound; no inventory published.')
        return {name: replicas[name] for name in names}
    except FuturesTimeout as error:
        raise ValueError('Replica collection exceeded its time bound; no inventory published.') from error
    finally:
        stopped.set()
        for future in pending:
            future.cancel()
        pool.shutdown(wait=True, cancel_futures=True)


if __name__ == '__main__':
    try:
        if len(sys.argv) != 2:
            raise ValueError('Expected the complete CPU revision inventory path.')
        # Serialize only after all retained revisions have complete observations.
        result = collect(json.load(open(sys.argv[1])))
        json.dump(result, sys.stdout)
    except (ValueError, KeyError, TypeError, OSError) as error:
        sys.exit(str(error))
