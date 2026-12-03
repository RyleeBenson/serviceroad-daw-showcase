"""Reject unreviewed executable/configuration paths in the pinned CPU deployment.

Fields are from the Microsoft.App 2025-07-01 Template, Container and Configuration
schemas. Omitted/null/empty collections mean no entries; no platform default for an
enabled feature is inferred. This module performs no cloud operations.
"""


def require(condition, message):
    if not condition:
        raise ValueError(message)


def require_empty_collection(value, field):
    require(value is None or (isinstance(value, list) and not value),
            f'Unexpected {field}; only the reviewed API and worker execution paths are allowed.')


def verify_template_execution(template):
    require(isinstance(template, dict), 'CPU template readback must be an object.')
    for field in ('initContainers', 'volumes', 'serviceBinds'):
        require_empty_collection(template.get(field), field)
    containers = template.get('containers', [])
    require(isinstance(containers, list), 'CPU containers must be a list.')
    for container in containers:
        require(isinstance(container, dict), 'CPU container must be an object.')
        require_empty_collection(container.get('volumeMounts'), 'container volumeMounts')
        for entry in container.get('env', []):
            require(entry.get('secretRef') in (None, ''), 'Unreviewed container secret references are forbidden.')


def verify_execution_configuration(configuration):
    require(isinstance(configuration, dict), 'CPU configuration readback must be an object.')
    require_empty_collection(configuration.get('secrets'), 'app secrets')
    dapr = configuration.get('dapr')
    require(dapr is None or (isinstance(dapr, dict) and dapr.get('enabled') is False),
            'Unreviewed Dapr sidecar; Dapr must be absent or explicitly disabled.')
    runtime = configuration.get('runtime')
    require(runtime is None or (isinstance(runtime, dict) and all(value is None for value in runtime.values())),
            'Unreviewed runtime configuration requires operator review.')
    require(configuration.get('service') is None,
            'Unreviewed development-service configuration requires operator review.')
