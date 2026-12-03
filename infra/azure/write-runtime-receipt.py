#!/usr/bin/env python3
"""Emit only noncredential provenance after rechecking complete ARM qualification."""
import importlib.util
import json
import os
from pathlib import Path
import re
import sys
from urllib.parse import urlsplit
from target_config import deployment_values
from audio_perception_release import FIELDS as LISTENER_FIELDS, configuration as listener_configuration, enabled_for_container
from transcription_release import FIELDS, container_values, receipt_config

spec = importlib.util.spec_from_file_location('control_readback', Path(__file__).with_name('verify-control-app.py'))
verifier = importlib.util.module_from_spec(spec)
spec.loader.exec_module(verifier)


def require(condition, message):
    if not condition:
        raise ValueError(message)


def https_origin(value):
    require(isinstance(value, str), 'Qualified origin must be a string.')
    parsed = urlsplit(value)
    require(parsed.scheme == 'https' and parsed.hostname and parsed.path == '' and not parsed.query and not parsed.fragment and not parsed.username and not parsed.password and parsed.port in (None, 443), 'Qualified origin must be an exact HTTPS origin without path or credentials.')
    return value


def receipt(app, revisions, wanted, replicas, env):
    revision = verifier.verify(app, revisions, wanted, replicas)
    target = deployment_values()
    expected_id = f"/subscriptions/{target['CONTROL_SUBSCRIPTION_ID']}/resourceGroups/{target['CONTROL_RESOURCE_GROUP']}/providers/Microsoft.App/containerApps/{target['CONTROL_APP_NAME']}"
    require(app.get('id', '').casefold() == expected_id.casefold(), 'Receipt requires the exact reviewed CPU resource ID.')
    fqdn = app['properties']['configuration']['ingress'].get('fqdn')
    require(isinstance(fqdn, str) and re.fullmatch(r'[a-z0-9-]+(?:\.[a-z0-9-]+)+', fqdn), 'Actual ARM ingress FQDN is missing or malformed.')
    require(fqdn.startswith(target['CONTROL_APP_NAME'] + '.') and fqdn.endswith('.' + target['CONTROL_LOCATION'] + '.azurecontainerapps.io'), 'Actual ARM FQDN does not identify the reviewed CPU app and region.')
    require(env.get('GITHUB_REPOSITORY') == 'SelfMadeSE/ServiceRoadDAW' and env.get('GITHUB_REF') == 'refs/heads/main', 'Receipt requires the trusted repository/main run.')
    require(env.get('GITHUB_EVENT_NAME') == 'workflow_dispatch' and env.get('GITHUB_WORKFLOW_REF') == 'SelfMadeSE/ServiceRoadDAW/.github/workflows/deploy-azure.yml@refs/heads/main', 'Receipt requires the exact owner-dispatched Azure workflow.')
    require(env.get('DEPLOY_MODE') in ('bootstrap', 'update'), 'Claims-only mode cannot emit an app runtime receipt.')
    commit = env.get('RELEASE_COMMIT', '')
    require(re.fullmatch(r'[0-9a-f]{40}', commit) and commit == env.get('GITHUB_SHA'), 'Receipt commit must equal the reviewed workflow commit.')
    require(env.get('GITHUB_ACTOR') == 'SelfMadeSE' and env.get('GITHUB_ACTOR_ID') == '273175456' and env.get('GITHUB_TRIGGERING_ACTOR') == 'SelfMadeSE', 'Receipt requires owner dispatch.')
    require(re.fullmatch(r'[1-9][0-9]*', env.get('GITHUB_RUN_ID', '')) and re.fullmatch(r'[1-9][0-9]*', env.get('GITHUB_RUN_ATTEMPT', '')), 'Exact workflow run and attempt are required.')
    shared_fields = ('CONTROL_PUBLIC_ORIGIN', 'CONTROL_ACCESS_ISSUER', 'CONTROL_ACCESS_AUDIENCE', 'CONTROL_PERFORMANCE_DISPATCH_ENABLED')
    actual_env = {c['name']: container_values(c) for c in app['properties']['template']['containers']}
    values = {}
    for field in shared_fields:
        entries = [c.get(field, 'false' if field == 'CONTROL_PERFORMANCE_DISPATCH_ENABLED' else None) for c in actual_env.values()]
        require(len(set(entries)) == 1 and isinstance(entries[0], str) and entries[0], 'Shared CPU receipt fields must agree.')
        values[field] = entries[0]
    for field in ('CONTROL_PROVIDER_DISPATCH_ENABLED', 'CONTROL_COMPOSER_DISPATCH_ENABLED', 'CONTROL_ARRANGEMENT_RENDER_ENABLED'):
        entries = [actual_env[name][field] for name in ('control-api', 'control-worker')]
        require(len(set(entries)) == 1 and entries[0] in ('true', 'false'), 'API/worker dispatch receipt fields must agree.')
        values[field] = entries[0]
    require(values['CONTROL_PERFORMANCE_DISPATCH_ENABLED'] in ('true', 'false'), 'Sampled receipt value is invalid.')
    require(set(actual_env) == {'control-api', 'control-worker'}, 'Source performance uses exactly the existing API and worker containers.')
    expected_mode = 'supervised_single_flight_v1' if values['CONTROL_PERFORMANCE_DISPATCH_ENABLED'] == 'true' else 'disabled'
    require(all(item.get('CONTROL_PERFORMANCE_WORKER_MODE', 'disabled') == expected_mode for item in actual_env.values()), 'Source performer supervision mode differs from its reviewed deployment.')
    listener = listener_configuration({**actual_env['control-api'], 'DEPLOY_MODE': env['DEPLOY_MODE']})
    for name, container_env in actual_env.items():
        expected_listener = {**listener, 'CONTROL_AUDIO_PERCEPTION_ENABLED': enabled_for_container(listener, name)}
        require(all(container_env.get(field, '') == expected_listener[field] for field in LISTENER_FIELDS),
                'Listener mode, exact policy and container admission differ from the reviewed configuration.')
    transcription = actual_env['control-api']
    require(all(field in transcription for field in FIELDS), 'Transcription receipt configuration must be explicit.')
    require(transcription['CONTROL_TRANSCRIPTION_DISPATCH_ENABLED'] in ('true', 'false'), 'Invalid transcription dispatch readback.')
    require(all(actual_env['control-worker'].get(field) == transcription[field] for field in FIELDS), 'API/worker transcription configuration must agree.')
    if 'sampled-worker' in actual_env:
        require(actual_env['sampled-worker'].get('CONTROL_TRANSCRIPTION_DISPATCH_ENABLED') == 'false', 'Sampled worker cannot dispatch transcription.')
    require(values['CONTROL_COMPOSER_DISPATCH_ENABLED'] in ('true', 'false'), 'Composer receipt value is invalid.')
    require(values['CONTROL_PROVIDER_DISPATCH_ENABLED'] in ('true', 'false'), 'Dispatch receipt value is invalid.')
    require(len(values['CONTROL_ACCESS_AUDIENCE']) <= 4096 and not re.search(r'[\x00-\x1f\x7f]', values['CONTROL_ACCESS_AUDIENCE']), 'Audience receipt value is invalid.')
    return {
        'schemaVersion': 1, 'armQualified': True, 'repository': env['GITHUB_REPOSITORY'], 'sourceCommit': commit,
        'githubRunId': int(env['GITHUB_RUN_ID']), 'githubRunAttempt': int(env['GITHUB_RUN_ATTEMPT']),
        'appResourceId': expected_id, 'readyRevision': revision, 'azureOrigin': 'https://' + fqdn,
        'publicOrigin': https_origin(values['CONTROL_PUBLIC_ORIGIN']),
        'accessIssuer': https_origin(values['CONTROL_ACCESS_ISSUER']),
        'accessAudience': values['CONTROL_ACCESS_AUDIENCE'],
        'composerDispatchEnabled': values['CONTROL_COMPOSER_DISPATCH_ENABLED'] == 'true',
        'providerDispatchEnabled': values['CONTROL_PROVIDER_DISPATCH_ENABLED'] == 'true',
        'transcriptionDispatchEnabled': transcription['CONTROL_TRANSCRIPTION_DISPATCH_ENABLED'] == 'true',
        'transcriptionConfiguration': receipt_config(transcription),
        'audioPerceptionEnabled': listener['CONTROL_AUDIO_PERCEPTION_ENABLED'] == 'true',
        'audioPerceptionWorkerEnabled': actual_env['control-worker']['CONTROL_AUDIO_PERCEPTION_ENABLED'] == 'true',
        'audioPerceptionPolicyMode': listener['CONTROL_AUDIO_PERCEPTION_POLICY_MODE'],
        'audioPerceptionConfiguration': listener,
        'arrangementRenderEnabled': values['CONTROL_ARRANGEMENT_RENDER_ENABLED'] == 'true',
        'performanceDispatchEnabled': values['CONTROL_PERFORMANCE_DISPATCH_ENABLED'] == 'true',
        'performanceWorkerConfiguration': {'mode': expected_mode, 'container': 'control-worker', 'additionalContainers': 0, 'globalSingleFlightLease': 'service-road-sampled-performer', 'applicationReadiness': 'requires_authenticated_live_readback', 'sourceQualification': 'requires_actual_source_audition_receipt'},
    }


if __name__ == '__main__':
    try:
        if len(sys.argv) != 6:
            raise ValueError('Expected app, revisions, wanted manifest, replicas and output JSON paths.')
        result = receipt(*[json.load(open(path)) for path in sys.argv[1:5]], os.environ)
        Path(sys.argv[5]).write_text(json.dumps(result, indent=2) + '\n')
        print('Noncredential ARM-qualified CPU runtime receipt written; authenticated application acceptance remains separate.')
    except (ValueError, KeyError, TypeError, OSError) as error:
        sys.exit(str(error))
