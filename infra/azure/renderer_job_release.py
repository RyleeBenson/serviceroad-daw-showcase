"""Optional offline bounded-renderer Job wiring; never starts a Job or calls Azure."""
import json
import os
from pathlib import Path
import subprocess

FIELD = 'CONTROL_RENDERER_JOB_CONFIG_JSON'
ROOT = Path(__file__).resolve().parents[2]
MAX_CONFIG_BYTES = 1024 * 1024


def validate_config(raw, policy_raw=None):
    if not isinstance(raw, str) or not raw or len(raw.encode('utf-8')) > MAX_CONFIG_BYTES:
        raise ValueError('Renderer Job configuration must be nonempty text bounded to 1 MiB.')

    def unique(pairs):
        value = {}
        for key, item in pairs:
            if key in value:
                raise ValueError('Duplicate renderer Job configuration JSON key.')
            value[key] = item
        return value

    def finite(_):
        raise ValueError('Non-finite renderer Job configuration JSON number.')

    try:
        value = json.loads(raw, object_pairs_hook=unique, parse_constant=finite)
    except (ValueError, TypeError, RecursionError) as exc:
        raise ValueError('Renderer Job configuration must be strict JSON.') from exc
    if not isinstance(value, dict):
        raise ValueError('Renderer Job configuration must be a JSON object.')
    script = """
import { readFileSync } from 'node:fs';
const { configuredRendererJob, assertConfiguredRendererJobRoute } = await import(process.argv[1]);
const input = JSON.parse(readFileSync(0, 'utf8'));
const config = configuredRendererJob({ CONTROL_RENDERER_JOB_CONFIG_JSON: input.config });
if (!config) throw new Error('Reviewed renderer Job configuration is missing.');
if (input.policy !== null) {
  const binding = assertConfiguredRendererJobRoute({ policy: JSON.parse(input.policy), config });
  if (binding?.qualified !== true) throw new Error('Renderer policy/configuration binding is unqualified.');
}
"""
    module = (ROOT / 'services/control-plane/src/renderer-job-config.mjs').as_uri()
    try:
        result = subprocess.run(
            ['node', '--input-type=module', '--eval', script, module],
            input=json.dumps({'config': raw, 'policy': policy_raw}), text=True,
            capture_output=True, timeout=15, env={'PATH': os.environ.get('PATH', '')})
    except (OSError, subprocess.TimeoutExpired) as exc:
        raise ValueError('The offline renderer Job configuration validator could not run.') from exc
    if result.returncode:
        raise ValueError('Renderer Job configuration or its aggregate policy binding failed the actual runtime validator.')
    return value


def configuration(env):
    raw = env.get(FIELD, '')
    if raw == '':
        return {}
    validate_config(raw)
    return {FIELD: raw}


def validate_policy_binding(policy_raw, config_raw):
    """Use the exact runtime route validator; do not duplicate or invent pins."""
    validate_config(config_raw, policy_raw)


def wire(template, values):
    if not values:
        return
    containers = template.get('containers', [])
    if len(containers) != 2 or {item.get('name') for item in containers} != {'control-api', 'control-worker'}:
        raise ValueError('Renderer Job configuration requires only the existing API and worker.')
    for container in containers:
        entries = container.setdefault('env', [])
        if any(entry.get('name') == FIELD for entry in entries):
            raise ValueError('Duplicate renderer Job configuration environment setting.')
        entries.append({'name': FIELD, 'value': values[FIELD]})


def verify(template):
    containers = template.get('containers', [])
    if not any(entry.get('name') == FIELD for container in containers for entry in container.get('env', [])):
        return False
    values = {}
    for container in containers:
        name = container.get('name')
        selected = [entry for entry in container.get('env', []) if entry.get('name') == FIELD]
        if name in values or len(selected) != 1 or selected[0].get('secretRef') or not isinstance(selected[0].get('value'), str):
            raise ValueError('Renderer Job configuration must be explicit nonsecret text, once on each CPU container.')
        values[name] = selected[0]['value']
    if set(values) != {'control-api', 'control-worker'} or values['control-api'] != values['control-worker']:
        raise ValueError('Renderer Job API/worker configuration must match exactly.')
    validate_config(values['control-api'])
    return True
