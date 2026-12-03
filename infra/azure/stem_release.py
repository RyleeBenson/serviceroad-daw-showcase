"""Explicit six-stem activation in the reviewed CPU release, never a model claim."""

import json
from pathlib import Path

SIX_RUNTIME_PATH = '/opt/service-road-stems/runtime-six.json'
# BS-RoFormer SW on the sr-stems-t4 GPU job: pinned job, image digest and static env.
REMOTE_RUNTIME = json.dumps(json.loads((Path(__file__).resolve().parents[1] / 'stems' / 'control-runtime.json').read_text()), separators=(',', ':'), sort_keys=True)


def configuration(env):
    # Normal releases of this dual-runtime image expose the installed variant.
    # Bootstrap stays off; an explicit false is the release rollback switch.
    enabled = env.get('CONTROL_STEM_SIX_ENABLED', 'false' if env.get('DEPLOY_MODE') == 'bootstrap' else 'true')
    if enabled not in ('true', 'false'):
        raise ValueError('CONTROL_STEM_SIX_ENABLED must be exactly true or false.')
    if env.get('DEPLOY_MODE') == 'bootstrap' and enabled != 'false':
        raise ValueError('Initial CPU bootstrap must keep six-stem admission disabled.')
    values = {'CONTROL_STEM_SIX_ENABLED': enabled, 'CONTROL_STEM_SIX_RUNTIME_PATH': SIX_RUNTIME_PATH}
    if env.get('DEPLOY_MODE') != 'bootstrap':
        values['CONTROL_STEM_REMOTE_JSON'] = REMOTE_RUNTIME
    return values


def wire(template, values):
    """Same flags in API and worker; no new process, capacity or dispatch bypass."""
    containers = template['containers']
    if sorted(container['name'] for container in containers) != ['control-api', 'control-worker']:
        raise ValueError('Six-stem release requires the existing API plus worker pair.')
    for container in containers:
        entries = container.setdefault('env', [])
        for name, value in values.items():
            if any(entry.get('name') == name for entry in entries):
                raise ValueError('Duplicate six-stem environment setting.')
            entries.append({'name': name, 'value': value})
