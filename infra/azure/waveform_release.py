"""Default-off waveform coordinator wiring for the existing CPU containers."""
import json
import re


def configuration(env):
    def flag(name):
        value = env.get(name, 'false')
        if value not in ('true', 'false'):
            raise ValueError(name + ' must be exactly true or false.')
        return value
    enabled = flag('CONTROL_WAVEFORM_ENABLED')
    coordinator = flag('CONTROL_WAVEFORM_COORDINATOR_ENABLED')
    raw = env.get('CONTROL_WAVEFORM_RUNTIME_JSON', '')
    budget = env.get('CONTROL_WAVEFORM_BUDGET_POLICY_JSON', '')
    if len(raw.encode('utf-8')) > 65536:
        raise ValueError('Waveform runtime JSON exceeds 64 KiB.')
    if not isinstance(budget, str) or len(budget.encode('utf-8')) > 65536:
        raise ValueError('Waveform budget policy exceeds its 64 KiB inline bound.')
    # Optional legacy rate/accounting metadata, never an admission policy.
    # Preserve bytes for historical accounting; application monitoring tolerates
    # absent or malformed metadata without preventing ordinary reconstruction.
    if enabled == 'true' and coordinator != 'true':
        raise ValueError('Waveform admission requires its supervised coordinator.')
    if coordinator == 'true':
        if env.get('DEPLOY_MODE') == 'bootstrap' or env.get('CONTROL_WAVEFORM_GATES_VERIFIED') != 'true':
            raise ValueError('Waveform activation requires verified private CUDA, runtime, access and recovery gates after bootstrap.')
        try:
            runtime = json.loads(raw)
        except (ValueError, TypeError) as exc:
            raise ValueError('Reviewed inline waveform runtime JSON is required.') from exc
        if not isinstance(runtime, dict) or runtime.get('qualified') is not True:
            raise ValueError('Unqualified waveform runtime cannot launch.')
        for key in ('engineSha256', 'runnerSha256'):
            if not re.fullmatch(r'[a-f0-9]{64}', runtime.get(key, '')):
                raise ValueError('Missing pinned waveform ' + key)
        if not re.fullmatch(r'sha256:[a-f0-9]{64}', runtime.get('imageDigest', '')):
            raise ValueError('Missing immutable waveform image digest.')
        if not re.fullmatch(r'/subscriptions/[a-f0-9-]{36}/resourceGroups/[A-Za-z0-9_.()-]+/providers/Microsoft.App/jobs/[A-Za-z0-9-]+', runtime.get('jobResourceId', ''), re.I) or not isinstance(runtime.get('jobTemplate'), dict):
            raise ValueError('The existing waveform job and fixed template are required.')
    return {'CONTROL_WAVEFORM_ENABLED': enabled, 'CONTROL_WAVEFORM_COORDINATOR_ENABLED': coordinator,
            'CONTROL_WAVEFORM_RUNTIME_JSON': raw, 'CONTROL_WAVEFORM_BUDGET_POLICY_JSON': budget}


def wire(template, values):
    """Do not add a container or change any existing command/resource/identity."""
    for container in template['containers']:
        entries = container.setdefault('env', [])
        for name, value in values.items():
            if name == 'CONTROL_WAVEFORM_COORDINATOR_ENABLED' and container['name'] != 'control-worker':
                value = 'false'
            if any(entry.get('name') == name for entry in entries):
                raise ValueError('Duplicate waveform environment setting.')
            entries.append({'name': name, 'value': value})

