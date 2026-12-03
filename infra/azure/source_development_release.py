"""Offline release binding for the artifact-reviewed private source audition.

No Azure calls, Job launches, credential access or qualification promotion occur.
The application runtime and financial parsers remain the contract authorities.
"""
import json
import os
from pathlib import Path
import subprocess

ENABLED = 'CONTROL_SOURCE_DEVELOPMENT_ENABLED'
RUNTIME = 'CONTROL_SOURCE_DEVELOPMENT_RUNTIME_JSON'
RUNTIME_FILE = 'CONTROL_SOURCE_DEVELOPMENT_RUNTIME_FILE'
GATES = 'CONTROL_SOURCE_DEVELOPMENT_GATES_VERIFIED'
FIELDS = (ENABLED, RUNTIME)
POLICY = 'CONTROL_AGGREGATE_STAGE_BUDGET_POLICY_JSON'
REQUIRED = 'CONTROL_AGGREGATE_STAGE_BUDGET_REQUIRED'
ROOT = Path(__file__).resolve().parents[2]
MAX_RUNTIME_BYTES = 256 * 1024


def validate_runtime(raw, policy_raw=None):
    if not isinstance(raw, str) or not raw or len(raw.encode('utf-8')) > MAX_RUNTIME_BYTES:
        raise ValueError('Source-development runtime must be nonempty JSON bounded to 256 KiB.')

    def unique(pairs):
        value = {}
        for key, item in pairs:
            if key in value:
                raise ValueError('Duplicate source-development runtime JSON key.')
            value[key] = item
        return value

    def finite(_):
        raise ValueError('Non-finite source-development runtime JSON number.')

    try:
        value = json.loads(raw, object_pairs_hook=unique, parse_constant=finite)
    except (ValueError, TypeError, RecursionError) as exc:
        raise ValueError('Source-development runtime must be strict JSON.') from exc
    if not isinstance(value, dict):
        raise ValueError('Source-development runtime must be a JSON object.')
    script = """
import { readFileSync } from 'node:fs';
globalThis.fetch = () => { throw new Error('Release validation is offline only.'); };
const { loadSourceDevelopmentRuntime, sdEqual } = await import(process.argv[1]);
const { validateAggregateStageBudgetPolicy } = await import(process.argv[2]);
const input = JSON.parse(readFileSync(0, 'utf8'));
const config = await loadSourceDevelopmentRuntime({ CONTROL_SOURCE_DEVELOPMENT_RUNTIME_JSON: input.runtime });
if (input.policy !== null) {
  const policy = validateAggregateStageBudgetPolicy(JSON.parse(input.policy));
  if (policy.schemaVersion !== 3 || !policy.sourceDevelopment) throw new Error('Separate V3 source-development allocation required.');
  const route = policy.sourceDevelopment;
  for (const field of ['jobResourceId', 'runtimeBinding', 'baseJobTemplateSha256', 'sharedJobReadbackSha256', 'artifactReviewSha256', 'hardJobTimeoutSeconds']) {
    if (!sdEqual(route[field], config[field])) throw new Error('Source-development runtime and aggregate route differ: ' + field);
  }
}
"""
    modules = [(ROOT / 'services/control-plane/src' / name).as_uri() for name in
               ('source-development-runtime.mjs', 'aggregate-stage-budget.mjs')]
    try:
        result = subprocess.run(
            ['node', '--input-type=module', '--eval', script, *modules],
            input=json.dumps({'runtime': raw, 'policy': policy_raw}), text=True,
            capture_output=True, timeout=15, env={'PATH': os.environ.get('PATH', '')})
    except (OSError, subprocess.TimeoutExpired) as exc:
        raise ValueError('The offline source-development runtime validator could not run.') from exc
    if result.returncode:
        raise ValueError('Source-development runtime or aggregate route failed the actual runtime validator.')
    return value


def validate_policy_binding(policy_raw, runtime_raw):
    validate_runtime(runtime_raw, policy_raw)


def configuration(env):
    enabled = env.get(ENABLED, 'false')
    if enabled not in ('true', 'false'):
        raise ValueError('Source-development enablement must be exactly true or false.')
    # This release has no mounted configuration file. Never silently ignore a
    # FILE setting or turn a runner-local path into a container-local promise.
    if env.get(RUNTIME_FILE, ''):
        raise ValueError('Azure source-development releases require reviewed inline JSON, not a runtime file.')
    raw = env.get(RUNTIME, '')
    if not isinstance(raw, str) or len(raw.encode('utf-8')) > MAX_RUNTIME_BYTES:
        raise ValueError('Source-development runtime JSON exceeds 256 KiB.')
    if enabled == 'true':
        if env.get('DEPLOY_MODE') != 'update' or env.get(GATES) != 'true':
            raise ValueError('Source development requires an update release with reviewed artifact, existing Job/access and idle/recovery gates.')
        if env.get(REQUIRED) != 'true':
            raise ValueError('Source development requires the existing aggregate financial ceiling and a separate reviewed V3 allocation.')
        from aggregate_stage_budget_release import validate_policy
        validate_policy(env.get(POLICY, ''))
        validate_policy_binding(env.get(POLICY, ''), raw)
    elif raw:
        validate_runtime(raw)
    return {ENABLED: enabled, RUNTIME: raw}


def wire(template, values):
    containers = template.get('containers', [])
    if len(containers) != 2 or {item.get('name') for item in containers} != {'control-api', 'control-worker'}:
        raise ValueError('Source development must use only the existing API and worker.')
    for container in containers:
        entries = container.setdefault('env', [])
        if any(entry.get('name') in (*FIELDS, RUNTIME_FILE) for entry in entries):
            raise ValueError('Duplicate or file-based source-development environment setting.')
        entries.extend({'name': field, 'value': values[field]} for field in FIELDS)


def verify(template):
    containers = template.get('containers', [])
    if not any(entry.get('name') in (*FIELDS, RUNTIME_FILE) for container in containers for entry in container.get('env', [])):
        return False  # Historical manifests are not silently enabled.
    values = {}
    for container in containers:
        name = container.get('name')
        entries = container.get('env', [])
        if any(entry.get('name') == RUNTIME_FILE for entry in entries):
            raise ValueError('Unreviewed source-development runtime file in CPU readback.')
        selected = {field: [entry for entry in entries if entry.get('name') == field] for field in FIELDS}
        if name in values or any(len(items) != 1 for items in selected.values()):
            raise ValueError('Source-development settings must be explicit and duplicate-free on both CPU containers.')
        if any(entry.get('secretRef') or not isinstance(entry.get('value'), str) for items in selected.values() for entry in items):
            raise ValueError('Source-development settings must be nonsecret literal text.')
        values[name] = {field: items[0]['value'] for field, items in selected.items()}
    if set(values) != {'control-api', 'control-worker'} or values['control-api'] != values['control-worker']:
        raise ValueError('Source-development API/worker configuration must match exactly.')
    actual = values['control-api']
    if actual[ENABLED] not in ('true', 'false'):
        raise ValueError('Invalid source-development runtime enablement.')
    if actual[ENABLED] == 'true':
        policies = []
        for container in containers:
            chosen = {field: [entry for entry in container.get('env', []) if entry.get('name') == field] for field in (REQUIRED, POLICY)}
            if any(len(items) != 1 or items[0].get('secretRef') or not isinstance(items[0].get('value'), str) for items in chosen.values()):
                raise ValueError('Source development requires explicit literal aggregate financial settings.')
            if chosen[REQUIRED][0]['value'] != 'true':
                raise ValueError('Source-development aggregate budget enforcement cannot be disabled.')
            policies.append(chosen[POLICY][0]['value'])
        if policies[0] != policies[1]:
            raise ValueError('Source-development aggregate policies differ between CPU containers.')
        from aggregate_stage_budget_release import validate_policy
        validate_policy(policies[0])
        validate_policy_binding(policies[0], actual[RUNTIME])
    elif actual[RUNTIME]:
        validate_runtime(actual[RUNTIME])
    return actual[ENABLED] == 'true'
