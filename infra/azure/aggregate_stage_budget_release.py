"""Offline aggregate financial-policy wiring for the two existing CPU containers.

The actual pure runtime parser is the policy authority. This helper never calls
Azure, a provider, a network service, or a credential tool.
"""
import json
import os
from pathlib import Path
import subprocess

REQUIRED = 'CONTROL_AGGREGATE_STAGE_BUDGET_REQUIRED'
POLICY = 'CONTROL_AGGREGATE_STAGE_BUDGET_POLICY_JSON'
FIELDS = (REQUIRED, POLICY)
ROOT = Path(__file__).resolve().parents[2]
MAX_POLICY_BYTES = 16384


def _strict_json(raw):
    def unique(pairs):
        value = {}
        for key, item in pairs:
            if key in value:
                raise ValueError('Duplicate aggregate stage budget policy JSON key.')
            value[key] = item
        return value

    def finite(_):
        raise ValueError('Non-finite aggregate stage budget policy JSON number.')

    try:
        value = json.loads(raw, object_pairs_hook=unique, parse_constant=finite)
    except (ValueError, TypeError, RecursionError) as exc:
        raise ValueError('Aggregate stage budget policy must be strict JSON.') from exc
    if not isinstance(value, dict):
        raise ValueError('Aggregate stage budget policy must be a JSON object.')
    return value


def validate_policy(raw):
    if not isinstance(raw, str) or len(raw.encode('utf-8')) > MAX_POLICY_BYTES:
        raise ValueError('Aggregate stage budget policy JSON must be text bounded to 16 KiB.')
    value = _strict_json(raw)
    # This parser is pure and validates the same contract used by paid admission.
    # Reuse it rather than maintaining a separately drifting financial schema.
    script = """
import { readFileSync } from 'node:fs';
const { aggregateStageBudgetConfiguration } = await import(process.argv[1]);
const config = aggregateStageBudgetConfiguration({
  CONTROL_AGGREGATE_STAGE_BUDGET_REQUIRED: 'true',
  CONTROL_AGGREGATE_STAGE_BUDGET_POLICY_JSON: readFileSync(0, 'utf8')
});
if (config.required !== true || !config.policy) throw new Error('A validated required policy is missing.');
// Legacy dated authority retains its release horizon; validated task-bound authority has no artificial deadline.
if (config.policy.schemaVersion === 1 && Date.parse(config.policy.expiresAt) <= Date.now()) throw new Error('Aggregate budget operating horizon has expired.');
"""
    module = (ROOT / 'services/control-plane/src/aggregate-stage-budget.mjs').as_uri()
    try:
        result = subprocess.run(
            ['node', '--input-type=module', '--eval', script, module],
            input=raw, text=True, capture_output=True, timeout=15,
            env={'PATH': os.environ.get('PATH', '')})
    except (OSError, subprocess.TimeoutExpired) as exc:
        raise ValueError('The offline aggregate stage budget policy validator could not run.') from exc
    if result.returncode:
        raise ValueError('Aggregate stage budget policy failed runtime validation or its release horizon expired.')
    return value


def configuration(env):
    # Empty workflow values count as absent only when neither setting is enabled.
    # No fields are emitted in this case: historical manifests retain exact bytes.
    if all(env.get(field, '') == '' for field in FIELDS):
        return {}
    required = env.get(REQUIRED, 'false')
    if required not in ('true', 'false'):
        raise ValueError(REQUIRED + ' must be exactly true or false.')
    raw = env.get(POLICY, '')
    if not isinstance(raw, str) or len(raw.encode('utf-8')) > MAX_POLICY_BYTES:
        raise ValueError('Aggregate stage budget policy JSON must be text bounded to 16 KiB.')
    if raw:
        policy = validate_policy(raw)
        if policy.get('renderer') is not None:
            from renderer_job_release import FIELD as RENDERER_CONFIG, validate_policy_binding
            validate_policy_binding(raw, env.get(RENDERER_CONFIG, ''))
        if policy.get('sourceDevelopment') is not None:
            from source_development_release import RUNTIME, validate_policy_binding
            validate_policy_binding(raw, env.get(RUNTIME, ''))
    elif required == 'true':
        raise ValueError('Required aggregate stage budget policy is missing.')
    return {REQUIRED: required, POLICY: raw}


def wire(template, values):
    if not values:
        return
    containers = template.get('containers', [])
    if len(containers) != 2 or {item.get('name') for item in containers} != {'control-api', 'control-worker'}:
        raise ValueError('Aggregate stage budget wiring requires only the existing API and worker.')
    for container in containers:
        entries = container.setdefault('env', [])
        if any(entry.get('name') in FIELDS for entry in entries):
            raise ValueError('Duplicate aggregate stage budget environment setting.')
        entries.extend({'name': field, 'value': values[field]} for field in FIELDS)


def verify(template):
    containers = template.get('containers', [])
    if not any(entry.get('name') in FIELDS for container in containers for entry in container.get('env', [])):
        return False
    values = {}
    for container in containers:
        name = container.get('name')
        selected = {field: [entry for entry in container.get('env', []) if entry.get('name') == field] for field in FIELDS}
        if name in values or any(len(entries) != 1 for entries in selected.values()):
            raise ValueError('Aggregate stage budget settings must be explicit and duplicate-free on both CPU containers.')
        if any(entry.get('secretRef') or not isinstance(entry.get('value'), str) for entries in selected.values() for entry in entries):
            raise ValueError('Aggregate stage budget settings must be nonsecret literal text.')
        values[name] = {field: entries[0]['value'] for field, entries in selected.items()}
    if set(values) != {'control-api', 'control-worker'}:
        raise ValueError('Aggregate stage budget configuration requires the existing API and worker.')
    api, worker = values['control-api'], values['control-worker']
    if api != worker:
        raise ValueError('Aggregate stage budget API/worker configuration must match exactly.')
    from renderer_job_release import FIELD as RENDERER_CONFIG
    api_container = next(container for container in containers if container.get('name') == 'control-api')
    renderer_entries = [entry.get('value') for entry in api_container.get('env', []) if entry.get('name') == RENDERER_CONFIG]
    if len(renderer_entries) > 1:
        raise ValueError('Duplicate renderer Job configuration environment setting.')
    env = {**api, **({RENDERER_CONFIG: renderer_entries[0]} if renderer_entries else {})}
    from source_development_release import RUNTIME
    source_entries = [entry.get('value') for entry in api_container.get('env', []) if entry.get('name') == RUNTIME]
    if len(source_entries) > 1:
        raise ValueError('Duplicate source-development runtime environment setting.')
    if source_entries:
        env[RUNTIME] = source_entries[0]
    if configuration(env) != api:
        raise ValueError('Aggregate stage budget settings cannot be blank placeholders.')
    return api[REQUIRED] == 'true'
