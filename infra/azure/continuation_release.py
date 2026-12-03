"""Default-off continuation wiring; validation never contacts Azure or models."""
import json
import os
from pathlib import Path
import subprocess

FIELDS = ('CONTROL_CONTINUATION_ENABLED', 'CONTROL_CONTINUATION_COORDINATOR_ENABLED',
          'CONTROL_CONTINUATION_RUNTIME_JSON')
ROOT = Path(__file__).resolve().parents[2]


def validate_runtime(raw):
    if not isinstance(raw, str) or len(raw.encode('utf-8')) > 65536:
        raise ValueError('Continuation runtime JSON must be bounded text.')
    try:
        runtime = json.loads(raw)
    except (ValueError, TypeError) as exc:
        raise ValueError('Reviewed inline continuation runtime JSON is required.') from exc
    # Reuse the actual pure runtime loader/transport constructor, including the
    # current engine pin. Neither calls Azure at construction. Do not maintain
    # an independently drifting copy of the native qualification contract.
    script = """
import { readFileSync } from 'node:fs';
const { loadContinuationWorkerConfig } = await import(process.argv[1]);
const { createContinuationJobTransport } = await import(process.argv[2]);
const config = await loadContinuationWorkerConfig({ CONTROL_CONTINUATION_RUNTIME_JSON: readFileSync(0, 'utf8') });
createContinuationJobTransport(config, {});
"""
    modules = [(ROOT / 'services/control-plane/src' / name).as_uri() for name in
               ('continuation-worker-config.mjs', 'continuation-job-transport.mjs')]
    try:
        result = subprocess.run(['node', '--input-type=module', '--eval', script, *modules],
                                input=raw, text=True, capture_output=True, timeout=15,
                                env={'PATH': os.environ.get('PATH', '')})
    except (OSError, subprocess.TimeoutExpired) as exc:
        raise ValueError('The offline continuation runtime validator could not run.') from exc
    if result.returncode:
        raise ValueError('Continuation runtime or execution template failed the actual startup validator.')
    return runtime


def configuration(env):
    values = {name: env.get(name, 'false') for name in FIELDS[:2]}
    if any(value not in ('true', 'false') for value in values.values()):
        raise ValueError('Continuation enablement flags must be exactly true or false.')
    raw = env.get(FIELDS[2], '')
    if not isinstance(raw, str) or len(raw.encode('utf-8')) > 65536:
        raise ValueError('Continuation runtime JSON exceeds 64 KiB.')
    if values[FIELDS[0]] == 'true' and values[FIELDS[1]] != 'true':
        raise ValueError('Continuation admission requires its existing supervised coordinator.')
    if values[FIELDS[1]] == 'true':
        if env.get('DEPLOY_MODE') != 'update' or env.get('CONTROL_CONTINUATION_GATES_VERIFIED') != 'true':
            raise ValueError('Continuation requires an update release with reviewed artifact, existing job/access and idle/recovery gates.')
        validate_runtime(raw)
    return {**values, FIELDS[2]: raw}


def wire(template, values):
    for container in template['containers']:
        entries = container.setdefault('env', [])
        for name, value in values.items():
            if name == FIELDS[1] and container['name'] != 'control-worker':
                value = 'false'
            if any(entry.get('name') == name for entry in entries):
                raise ValueError('Duplicate continuation environment setting.')
            entries.append({'name': name, 'value': value})


def verify(template):
    values = {}
    for container in template.get('containers', []):
        name = container.get('name')
        entries = container.get('env', [])
        selected = {field: [entry.get('value') for entry in entries if entry.get('name') == field] for field in FIELDS}
        if name in values or any(len(items) != 1 for items in selected.values()):
            raise ValueError('Continuation configuration must be explicit and duplicate-free on both CPU containers.')
        values[name] = {field: items[0] for field, items in selected.items()}
        if any(values[name][field] not in ('true', 'false') for field in FIELDS[:2]):
            raise ValueError('Invalid continuation runtime enablement.')
    if set(values) != {'control-api', 'control-worker'}:
        raise ValueError('Continuation must use only the existing API and persistent worker.')
    api, worker = values['control-api'], values['control-worker']
    if api[FIELDS[1]] != 'false' or api[FIELDS[0]] != worker[FIELDS[0]] or api[FIELDS[2]] != worker[FIELDS[2]]:
        raise ValueError('Continuation API/worker configuration differs or launches an API coordinator.')
    if api[FIELDS[0]] == 'true' and worker[FIELDS[1]] != 'true':
        raise ValueError('Continuation admission requires its supervised worker.')
    return worker[FIELDS[1]] == 'true'
