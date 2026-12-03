"""Explicit CPU arrangement release settings; no provider or cloud operations."""
FIELD = 'CONTROL_ARRANGEMENT_RENDER_ENABLED'


def configuration(env):
    enabled = env.get(FIELD, 'false')
    if enabled not in ('false', 'true'):
        raise ValueError(FIELD + ' must be exactly true or false.')
    if enabled == 'true':
        if env.get('DEPLOY_MODE') != 'update':
            raise ValueError('Durable arrangement rendering requires an explicit update release; bootstrap remains disabled.')
        if env.get('CONTROL_ARRANGEMENT_RENDER_GATES_VERIFIED') != 'true':
            raise ValueError('Exact image, SQL/Blob access, idle queue, worker readiness and bounded private acceptance gates must be reviewed before enabling arrangement rendering.')
    return {FIELD: enabled}


def verify(template):
    containers = template.get('containers', [])
    values = {}
    for container in containers:
        name = container.get('name')
        entries = [entry.get('value') for entry in container.get('env', []) if entry.get('name') == FIELD]
        if name in values or entries not in (['false'], ['true']):
            raise ValueError('Arrangement admission must be explicit and duplicate-free on each CPU container.')
        values[name] = entries[0]
    if set(values) not in ({'control-api', 'control-worker'}, {'control-api', 'control-worker', 'sampled-worker'}):
        raise ValueError('Arrangement release requires the existing persistent CPU worker.')
    if values['control-api'] != values['control-worker']:
        raise ValueError('Arrangement API and persistent worker enablement must agree.')
    if values.get('sampled-worker', 'false') != 'false':
        raise ValueError('The sampled worker cannot own arrangement rendering.')
    return values['control-api'] == 'true'
