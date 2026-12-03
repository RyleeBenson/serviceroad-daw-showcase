"""Render existing-identity listener settings only; never provisions or dispatches."""
from datetime import datetime, timezone
import json
import os
from pathlib import Path
import re
import subprocess

PREFIX = 'CONTROL_AUDIO_PERCEPTION_'
PINNED = {
    PREFIX + 'ENDPOINT': 'https://sr-serviceroad-perception-eus2.openai.azure.com/',
    PREFIX + 'DEPLOYMENT': 'serviceroad-audio-perception',
    PREFIX + 'MODEL_VERSION': '2026-02-23',
    PREFIX + 'PILOT_POLICY': 'g06-full-20261007-v1',
}
IDENTITY = 'c58a6559-4c79-44ae-8f28-604310c00b49'
FIELDS = (PREFIX + 'ENABLED', *PINNED, PREFIX + 'POLICY_MODE', PREFIX + 'GENERAL_POLICY')
GENERAL_FIELDS = {'schemaVersion', 'id', 'authorizationId', 'authorizationEvidenceSha256', 'expiresAt',
                  'maxWindowSeconds', 'maxWindowsPerAttempt', 'maximumRequests', 'ceilingNanoUsd',
                  'priorSettledNanoUsd', 'reservationNanoUsd'}
MAX_SAFE_INTEGER = 9007199254740991
MINIMUM_RESERVATION_NANO_USD = 4939200000


def task_bound_authorization(policy, env):
    """Expiry exception only; paid runtime admission still owns parent/slot proof."""
    from aggregate_stage_budget_release import _strict_json, MAX_POLICY_BYTES
    if not env or env.get('CONTROL_AGGREGATE_STAGE_BUDGET_REQUIRED') != 'true':
        return False
    raw = env.get('CONTROL_AGGREGATE_STAGE_BUDGET_POLICY_JSON', '')
    if not isinstance(raw, str) or len(raw.encode('utf-8')) > MAX_POLICY_BYTES:
        return False
    try:
        _strict_json(raw)
        # Reuse the exact runtime schema and expanded native-policy hash. No
        # separately interpreted policy, renewed timestamp or boolean bypass.
        script = """
import { readFileSync } from 'node:fs';
const root = process.argv[1];
const { hasTaskBoundNativeAuthorization } = await import(root + 'aggregate-stage-budget.mjs');
const { validateGeneralAudioPerceptionPolicy } = await import(root + 'audio-perception-general-policy.mjs');
const { audioPerceptionPilot } = await import(root + 'audio-perception-settings.mjs');
const { native, aggregate } = JSON.parse(readFileSync(0, 'utf8'));
const policy = validateGeneralAudioPerceptionPolicy(native, audioPerceptionPilot);
if (!hasTaskBoundNativeAuthorization(policy, { aggregateBudgetEnv: {
  CONTROL_AGGREGATE_STAGE_BUDGET_REQUIRED: 'true',
  CONTROL_AGGREGATE_STAGE_BUDGET_POLICY_JSON: aggregate
} })) throw new Error('Exact task-bound native authority is missing.');
"""
        root = (Path(__file__).resolve().parents[2] / 'services/control-plane/src').as_uri() + '/'
        result = subprocess.run(
            ['node', '--input-type=module', '--eval', script, root],
            input=json.dumps({'native': policy, 'aggregate': raw}),
            text=True, capture_output=True, timeout=15,
            env={'PATH': os.environ.get('PATH', '')})
        return result.returncode == 0
    except (ValueError, TypeError, OSError, subprocess.TimeoutExpired):
        return False


def general_policy(raw, *, enabled, aggregate_env=None):
    """Validate the runtime's bounded contract; retain exact policy/ledger identity.

    No policy, allowance, ID or expiry is created or renewed by a deployment.
    Expired policies may stay configured while disabled, for retained recovery,
    or under the exact required task-bound aggregate runtime authorization.
    """
    def unique_object(pairs):
        value = {}
        for key, item in pairs:
            if key in value:
                raise ValueError('Duplicate general listening policy field.')
            value[key] = item
        return value
    def reject_constant(_):
        raise ValueError('General listening policy numbers must be finite JSON values.')
    try:
        policy = json.loads(raw, object_pairs_hook=unique_object, parse_constant=reject_constant)
    except (TypeError, ValueError) as error:
        raise ValueError('General listening requires explicit bounded server policy JSON.') from error
    if not isinstance(policy, dict) or set(policy) != GENERAL_FIELDS:
        raise ValueError('General listening policy requires exactly its eleven runtime fields.')
    if type(policy['schemaVersion']) is not int or policy['schemaVersion'] != 1:
        raise ValueError('General listening policy schemaVersion must be 1.')
    for key, old in (('id', PINNED[PREFIX + 'PILOT_POLICY']), ('authorizationId', 'listener-20261007-usd5')):
        value = policy[key]
        if not isinstance(value, str) or not value.strip() or len(value.encode('utf-16-le', errors='surrogatepass')) // 2 > 160 or re.search(r'[\x00-\x1f]', value) or value == old:
            raise ValueError('General listening requires a distinct explicit ' + key + '.')
    if not isinstance(policy['authorizationEvidenceSha256'], str) or not re.fullmatch(r'[0-9a-f]{64}', policy['authorizationEvidenceSha256']):
        raise ValueError('General listening requires the retained authorization evidence hash.')
    expiry = policy['expiresAt']
    try:
        if not isinstance(expiry, str) or not re.fullmatch(r'\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})', expiry):
            raise ValueError('An explicit RFC3339 expiry is required.')
        expires_at = datetime.fromisoformat(expiry.replace('Z', '+00:00'))
        if expires_at.utcoffset() is None:
            raise ValueError('Explicit timezone required.')
    except (ValueError, TypeError, OverflowError) as error:
        raise ValueError('General listening requires an explicit finite expiry with timezone.') from error
    if enabled and expires_at <= datetime.now(timezone.utc) and not task_bound_authorization(policy, aggregate_env):
        raise ValueError('General listening authorization expired; deployment cannot renew or enable it.')
    for key, minimum, maximum in (('maxWindowSeconds', 1, 120), ('maxWindowsPerAttempt', 1, 1),
                                  ('maximumRequests', 1, 16), ('ceilingNanoUsd', 1, MAX_SAFE_INTEGER),
                                  ('priorSettledNanoUsd', 0, MAX_SAFE_INTEGER),
                                  ('reservationNanoUsd', MINIMUM_RESERVATION_NANO_USD, MAX_SAFE_INTEGER)):
        value = policy[key]
        if type(value) is not int or not minimum <= value <= maximum:
            raise ValueError('Invalid bounded general listening policy field: ' + key)
    if policy['priorSettledNanoUsd'] + policy['maximumRequests'] * policy['reservationNanoUsd'] > policy['ceilingNanoUsd']:
        raise ValueError('General listening requests exceed the explicit total allowance.')
    return policy


def configuration(env):
    enabled = env.get(PREFIX + 'ENABLED', 'false')
    if enabled not in ('false', 'true'):
        raise ValueError('CONTROL_AUDIO_PERCEPTION_ENABLED must be exactly true or false.')
    mode = env.get(PREFIX + 'POLICY_MODE', 'pilot')
    raw_policy = env.get(PREFIX + 'GENERAL_POLICY', '')
    if not isinstance(mode, str) or not isinstance(raw_policy, str):
        raise ValueError('Listener policy configuration must use literal strings.')
    mode, raw_policy = mode.strip(), raw_policy.strip()
    if mode not in ('pilot', 'general_sources_v1'):
        raise ValueError('Native listener policy mode must be pilot or general_sources_v1.')
    if mode == 'general_sources_v1':
        general_policy(raw_policy, enabled=enabled == 'true', aggregate_env=env)
    elif raw_policy:
        raise ValueError('A general listener policy requires explicit general_sources_v1 mode.')
    values = {PREFIX + 'ENABLED': enabled, PREFIX + 'POLICY_MODE': mode,
              PREFIX + 'GENERAL_POLICY': raw_policy}
    for field, expected in PINNED.items():
        value = env.get(field, '').strip()
        if field.endswith('ENDPOINT') and value:
            value = value.rstrip('/') + '/'
        if value and value != expected:
            raise ValueError(f'{field} differs from the reviewed listener policy.')
        required = field != PREFIX + 'PILOT_POLICY' or mode == 'pilot'
        if enabled == 'true' and required and not value:
            raise ValueError(f'{field} is required for the bounded native listener.')
        values[field] = value
    if enabled == 'true':
        if env.get('DEPLOY_MODE') == 'bootstrap':
            raise ValueError('Bootstrap must keep native listening disabled.')
        if env.get('CONTROL_AZURE_CLIENT_ID', '').lower() != IDENTITY:
            raise ValueError('Native listening requires the already-approved Studio identity.')
    return values


def enabled_for_container(values, name):
    mode = values.get(PREFIX + 'POLICY_MODE', 'pilot')
    if mode not in ('pilot', 'general_sources_v1'):
        raise ValueError('Unknown listener policy mode.')
    eligible = name == 'control-api' or (mode == 'general_sources_v1' and name == 'control-worker')
    return values[PREFIX + 'ENABLED'] if eligible else 'false'


def wire(template, values):
    for container in template['containers']:
        container['env'] = [entry for entry in container['env'] if entry['name'] not in FIELDS]
        container['env'].extend({'name': name, 'value': (enabled_for_container(values, container['name']) if name == PREFIX + 'ENABLED' else value)} for name, value in values.items())
