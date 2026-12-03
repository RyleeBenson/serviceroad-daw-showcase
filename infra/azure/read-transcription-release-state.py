#!/usr/bin/env python3
"""Read-only pre-release evidence collector. Never starts/stops jobs or releases slots.

All CLI authentication is inherited from the authorized release session. No account
keys, SAS, role grants, credentials, raw audio or provider responses are requested.
A failed read is a blocker, never an empty/terminal result.
"""
from datetime import datetime, timezone
import json
import os
import re
from pathlib import Path
import subprocess
import sys
import tempfile
from urllib.parse import urlsplit, parse_qs
from target_config import deployment_values
from transcription_release import TRANSPORT, TERMINAL, jobs_for, require, strict_json, verify_state

ADMISSION = 'transcription-dispatch/admission.json'
API_VERSION = '2025-07-01'


def az(args, absent_blob=False):
    env = dict(os.environ)
    for key in ('AZURE_STORAGE_KEY', 'AZURE_STORAGE_SAS_TOKEN', 'AZURE_STORAGE_CONNECTION_STRING'):
        env.pop(key, None)
    result = subprocess.run(['az', *args, '--only-show-errors', '--output', 'json'], env=env,
                            capture_output=True, timeout=60)
    if result.returncode:
        if absent_blob and re.search(rb'(?m)^(?:ERROR: \(BlobNotFound\)(?: |$)|ErrorCode:BlobNotFound\r?$)', result.stderr):
            return None
        raise ValueError('Required read-only transcription release observation failed; check existing authorization/connectivity. No idle state is inferred.')
    require(len(result.stdout) <= 8 * 1024 * 1024, 'Transcription release readback exceeds its bound.')
    return strict_json(result.stdout.decode()) if result.stdout.strip() else None


def read_admission(target, runner=az):
    args = ['--account-name', target['CONTROL_STORAGE_ACCOUNT'], '--container-name', target['CONTROL_STORAGE_CONTAINER'],
            '--name', ADMISSION, '--auth-mode', 'login']
    meta = runner(['storage', 'blob', 'show', *args], absent_blob=True)
    if meta is None:
        return {'state': 'absent', 'readVerified': True}
    props = meta.get('properties', {})
    size, etag = props.get('contentLength'), props.get('etag')
    require(type(size) is int and 0 < size <= 1024 * 1024 and isinstance(etag, str) and etag, 'Admission Blob metadata must be complete and bounded.')
    with tempfile.TemporaryDirectory(prefix='transcription-release-') as directory:
        file = Path(directory) / 'admission.json'
        runner(['storage', 'blob', 'download', *args, '--file', str(file), '--if-match', etag, '--max-connections', '1', '--no-progress'])
        raw = file.read_bytes()
        require(len(raw) == size, 'Admission Blob changed or was truncated during release observation.')
        value = strict_json(raw.decode())
    require(isinstance(value, dict) and type(value.get('schemaVersion')) is int and value.get('schemaVersion') == 1 and value.get('transport') == TRANSPORT
            and 'owner' in value, 'Global transcription admission is malformed; operator reconciliation is required.')
    require(value['owner'] is None, 'Global transcription admission is owned; reconcile exact old execution before release or changing pins.')
    return {'state': 'released', 'readVerified': True, 'etag': etag}


SHARED_GPU_PREFIX = 'gpu-job-slots/v1/'


def shared_gpu_slot_path(job_resource_id):
    """Same path the workers use (shared-gpu-execution-slot.mjs sharedGpuSlotPath)."""
    import hashlib
    return SHARED_GPU_PREFIX + hashlib.sha256(job_resource_id.lower().encode()).hexdigest() + '/admission.json'


def read_shared_gpu_slots(target, runner=az, env=None):
    """Read the exact shared GPU lock for the configured reconstruction job. No listing:
    the deploy identity may read only exact, reviewed lock paths."""
    env = os.environ if env is None else env
    raw = env.get('CONTROL_WAVEFORM_RUNTIME_JSON', '')
    if not raw:
        return {}
    resource = strict_json(raw).get('jobResourceId')
    require(isinstance(resource, str) and resource.startswith('/subscriptions/'), 'Configured reconstruction job resource is missing.')
    name = shared_gpu_slot_path(resource)
    base = ['--account-name', target['CONTROL_STORAGE_ACCOUNT'], '--container-name', target['CONTROL_STORAGE_CONTAINER'], '--name', name, '--auth-mode', 'login']
    if runner(['storage', 'blob', 'show', *base], absent_blob=True) is None:
        return {name: 'free'}
    with tempfile.TemporaryDirectory(prefix='shared-gpu-release-') as directory:
        file = Path(directory) / 'admission.json'
        runner(['storage', 'blob', 'download', *base, '--file', str(file), '--max-connections', '1', '--no-progress'])
        value = strict_json(file.read_bytes().decode())
    require(isinstance(value, dict) and 'owner' in value, 'Shared GPU slot is malformed; operator reconciliation is required.')
    return {name: 'free' if value['owner'] is None else 'owned'}

SHARED_RENDERER_JOB = '/subscriptions/<SUBSCRIPTION_ID>/resourceGroups/<resource-group>/providers/Microsoft.App/jobs/sr-transcription-t4'
RENDERER_ADMISSION = 'renderer-dispatch/admission.json'


def renderer_admission_name(env=None):
    """The renderer's own slot, only when it runs on a Job other than the shared transcription Job
    (same rule as renderer-job-transport.mjs rendererAdmissionName). None = it shares ADMISSION."""
    env = os.environ if env is None else env
    raw = env.get('CONTROL_RENDERER_JOB_CONFIG_JSON', '')
    if not raw:
        return None
    resource = strict_json(raw).get('jobResourceId', SHARED_RENDERER_JOB)
    require(isinstance(resource, str) and resource.startswith('/subscriptions/'), 'Configured renderer job resource is malformed.')
    return None if resource == SHARED_RENDERER_JOB else RENDERER_ADMISSION


def renderer_configs_in(*documents):
    """Every CONTROL_RENDERER_JOB_CONFIG_JSON value in the existing app, its revisions and the
    desired manifest. A rollback or removal must still see a slot the running app may own."""
    found = []
    def walk(value):
        if isinstance(value, dict):
            if value.get('name') == 'CONTROL_RENDERER_JOB_CONFIG_JSON' and isinstance(value.get('value'), str):
                found.append(value['value'])
            for item in value.values():
                walk(item)
        elif isinstance(value, list):
            for item in value:
                walk(item)
    for document in documents:
        walk(document)
    return found


def read_renderer_slot(target, runner=az, env=None, documents=()):
    """Exact read of the renderer's own admission slot (no listing). Owned blocks release.
    Checked when the desired environment OR any existing/retained/desired configuration uses it."""
    names = {renderer_admission_name(env)} | {renderer_admission_name({'CONTROL_RENDERER_JOB_CONFIG_JSON': raw}) for raw in renderer_configs_in(*documents)}
    name = RENDERER_ADMISSION if RENDERER_ADMISSION in names else None
    if name is None:
        return {}
    base = ['--account-name', target['CONTROL_STORAGE_ACCOUNT'], '--container-name', target['CONTROL_STORAGE_CONTAINER'], '--name', name, '--auth-mode', 'login']
    if runner(['storage', 'blob', 'show', *base], absent_blob=True) is None:
        return {name: 'free'}
    with tempfile.TemporaryDirectory(prefix='renderer-release-') as directory:
        file = Path(directory) / 'admission.json'
        runner(['storage', 'blob', 'download', *base, '--file', str(file), '--max-connections', '1', '--no-progress'])
        value = strict_json(file.read_bytes().decode())
    require(isinstance(value, dict) and value.get('schemaVersion') == 1 and value.get('transport') == TRANSPORT and 'owner' in value,
            'Renderer admission is malformed; operator reconciliation is required.')
    return {name: 'free' if value['owner'] is None else 'owned'}


def read_executions(resource, runner=az):
    path = resource + '/executions'
    url = 'https://management.azure.com' + path + '?api-version=' + API_VERSION
    seen_urls, seen_names, executions = set(), set(), []
    for _ in range(100):
        require(url not in seen_urls, 'Execution pagination repeated; incomplete history blocks release.')
        parsed = urlsplit(url)
        require(parsed.scheme == 'https' and parsed.netloc == 'management.azure.com' and parsed.path == path
                and not parsed.fragment and parse_qs(parsed.query).get('api-version') == [API_VERSION], 'Execution pagination left the exact reviewed ARM resource/API.')
        seen_urls.add(url)
        page = runner(['rest', '--method', 'get', '--url', url])
        require(isinstance(page, dict) and isinstance(page.get('value'), list), 'Execution history is missing or incomplete.')
        for row in page['value']:
            require(isinstance(row, dict), 'Execution readback must be an object.')
            name, resource_id, status = row.get('name'), row.get('id'), row.get('properties', {}).get('status')
            require(isinstance(name, str) and name not in seen_names and resource_id == resource + '/executions/' + name, 'Execution history has a duplicate or out-of-scope identity.')
            require(status in TERMINAL, 'An old transcription execution is active or unresolved; do not release or change its pins.')
            seen_names.add(name)
            executions.append({'name': name, 'id': resource_id, 'status': status})
            require(len(executions) <= 10000, 'Execution inventory exceeds its release bound.')
        next_link = page.get('nextLink')
        if next_link in (None, ''):
            return {'complete': True, 'executions': executions}
        require(isinstance(next_link, str), 'Execution continuation is invalid.')
        url = next_link
    raise ValueError('Execution pagination bound reached; incomplete history blocks release.')


def collect(app, revisions, wanted, runner=az):
    target = deployment_values()
    before = read_admission(target, runner)
    jobs = {resource: read_executions(resource, runner) for resource in jobs_for(app, revisions, wanted)}
    after = read_admission(target, runner)
    require(before == after, 'Global transcription admission changed during observation; do not deploy.')
    shared = read_shared_gpu_slots(target, runner)
    # The renderer's own Job slot (when not shared with transcription) blocks release too.
    shared.update(read_renderer_slot(target, runner, documents=(app, revisions, wanted)))
    state = {'schemaVersion': 1, 'observedAt': datetime.now(timezone.utc).isoformat(),
             'storageAccount': target['CONTROL_STORAGE_ACCOUNT'], 'storageContainer': target['CONTROL_STORAGE_CONTAINER'],
             'admission': after, 'jobs': jobs, 'sharedGpuSlots': shared}
    verify_state(state, app, revisions, wanted)
    return state


if __name__ == '__main__':
    try:
        require(len(sys.argv) == 4, 'Expected existing app (JSON null for bootstrap), all revisions, and desired manifest paths.')
        values = [json.loads(Path(path).read_text()) for path in sys.argv[1:]]
        print(json.dumps(collect(*values), indent=2))
    except (ValueError, KeyError, TypeError, OSError, subprocess.TimeoutExpired) as error:
        sys.exit(str(error))
