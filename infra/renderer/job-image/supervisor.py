#!/usr/bin/env python3
"""PID-1 hard deadline and owned process-group cleanup; no private child output.

Import is inert. The executable accepts no command override or offline/test mode.
"""
import ctypes
import json
import os
import signal
import subprocess
import sys
import time


def seconds(env, name, default, low, high):
    value = env.get(name, str(default))
    if not value.isascii() or not value.isdigit() or str(int(value)) != value or not low <= int(value) <= high:
        raise ValueError('Worker deadline configuration is invalid')
    return int(value)


def reap():
    while True:
        try:
            if os.waitpid(-1, os.WNOHANG)[0] == 0:
                break
        except ChildProcessError:
            break


def subreaper():
    # Linux PR_SET_CHILD_SUBREAPER. Orphaned owned descendants remain reapable by
    # this supervisor. No process enumeration, broad pkill, or reused PID files.
    libc = ctypes.CDLL(None, use_errno=True)
    if libc.prctl(36, 1, 0, 0, 0) != 0:
        raise OSError('Cannot establish child reaping')


def supervise(command, *, env, hard_seconds, retention_seconds, grace_seconds=1.0, on_spawn=None):
    """Import-only injection is for offline tests; CLI has fixed argv and limits.

    Hard time includes startup and retention. Descendants must not daemonize or
    leave this process group; qualification must verify the fixed engine argv.
    """
    if not (0 < retention_seconds < hard_seconds and 0 <= grace_seconds <= hard_seconds):
        raise ValueError('Invalid deadline reserve')
    started_ns = time.monotonic_ns()
    started = started_ns / 1_000_000_000
    hard_deadline = started + hard_seconds
    soft_deadline = hard_deadline - retention_seconds
    stopping = False
    stop_deadline = hard_deadline
    timed_out = False
    interrupted = False
    child = None
    prior_handlers = {}

    def kill_owned(sig):
        if child is not None:
            try:
                os.killpg(child.pid, sig)
            except ProcessLookupError:
                pass

    def interrupted_signal(_sig, _frame):
        nonlocal stopping, stop_deadline, interrupted
        interrupted = True
        if not stopping:
            stopping = True
            stop_deadline = min(hard_deadline, time.monotonic() + retention_seconds)
            kill_owned(signal.SIGTERM)

    try:
        for sig in (signal.SIGTERM, signal.SIGINT):
            prior_handlers[sig] = signal.signal(sig, interrupted_signal)
        child_env = dict(env)
        # Replaced, never trusted from the job template or execution overrides.
        child_env['RENDERER_INTERNAL_BUDGET_MS'] = str(max(1, int((soft_deadline - time.monotonic()) * 1000)))
        child_env['RENDERER_INTERNAL_SOFT_DEADLINE_NS'] = str(started_ns + int((hard_seconds - retention_seconds) * 1_000_000_000))
        if interrupted:
            return 143
        child = subprocess.Popen(command, env=child_env, stdin=subprocess.DEVNULL,
                                 stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                                 start_new_session=True, close_fds=True)
        # A termination signal can race inside Popen before child is assigned.
        # Do not give that newly started process a full unsignalled grace window.
        if stopping:
            kill_owned(signal.SIGTERM)
        if on_spawn:
            on_spawn(child)
        while child.poll() is None:
            now = time.monotonic()
            if not stopping and now >= soft_deadline:
                stopping = True
                timed_out = True
                stop_deadline = hard_deadline
                kill_owned(signal.SIGTERM)
            if now >= min(stop_deadline, hard_deadline):
                timed_out = True
                kill_owned(signal.SIGKILL)
                break
            time.sleep(min(0.05, max(0.001, min(stop_deadline, hard_deadline) - now)))
        try:
            code = child.wait(timeout=max(0.01, hard_deadline - time.monotonic()))
        except subprocess.TimeoutExpired:
            kill_owned(signal.SIGKILL)
            code = 124
        if timed_out:
            return 124
        if interrupted:
            return 143
        return code if 0 <= code <= 125 else 1
    finally:
        if child is not None:
            # Run even when Node exits 0: owned engine descendants must not leak.
            kill_owned(signal.SIGTERM)
            remaining = min(grace_seconds, max(0, hard_deadline - time.monotonic()))
            if remaining:
                time.sleep(remaining)
            kill_owned(signal.SIGKILL)
            try:
                child.wait(timeout=0.2)
            except subprocess.TimeoutExpired:
                pass
            reap()
        for sig, old in prior_handlers.items():
            signal.signal(sig, old)


def main():
    os.umask(0o077)
    if len(sys.argv) != 1 or sys.platform != 'linux':
        return 1
    try:
        hard = seconds(os.environ, 'RENDERER_HARD_TIMEOUT_SECONDS', 1800, 1800, 1800)
        retention = seconds(os.environ, 'RENDERER_RETENTION_GRACE_SECONDS', 75, 75, 75)
        if hard <= retention + 1:
            raise ValueError('Invalid deadline reserve')
        subreaper()
        # Deliberately suppress all Node/Python/model stdout and stderr. Durable
        # evidence is in private Blob; only fixed stage/exit codes reach logs.
        print(json.dumps({'stage': 'private_renderer_started'}), flush=True)
        code = supervise(['/opt/node/bin/node', '/opt/service-road/infra/renderer/job-image/runtime.mjs', '--supervised'],
                         env=os.environ, hard_seconds=hard, retention_seconds=retention)
        print(json.dumps({'stage': 'private_renderer_exited', 'exitCode': code}), flush=True)
        return code
    except Exception:
        print(json.dumps({'stage': 'private_renderer_failed', 'exitCode': 1}), flush=True)
        return 1


if __name__ == '__main__':
    sys.exit(main())
