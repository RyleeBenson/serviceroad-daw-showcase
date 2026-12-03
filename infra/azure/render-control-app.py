#!/usr/bin/env python3
"""Render a reviewed CPU-only manifest locally. Never performs Azure operations."""
import json
import os
from pathlib import Path
import re
import sys
from target_config import deployment_values
from transcription_release import configuration as transcription_configuration, wire as wire_transcription, PIN_FIELDS
from execution_boundary import verify_template_execution, verify_execution_configuration
from audio_perception_release import configuration as listener_configuration, wire as wire_listener
from waveform_release import configuration as waveform_configuration, wire as wire_waveform
from stem_release import configuration as stem_configuration, wire as wire_stems
from continuation_release import configuration as continuation_configuration, wire as wire_continuation, verify as verify_continuation
from arrangement_release import configuration as arrangement_configuration, verify as verify_arrangement
from aggregate_stage_budget_release import configuration as aggregate_budget_configuration, wire as wire_aggregate_budget
from renderer_job_release import configuration as renderer_job_configuration, wire as wire_renderer_job
from source_development_release import configuration as source_development_configuration, wire as wire_source_development, verify as verify_source_development


def render(env):
    env = dict(env)
    target = deployment_values()
    for key, value in target.items():
        if key in env and env[key].casefold() != value.casefold():
            raise ValueError(f'{key} must match the reviewed target.v1.json; environment overrides cannot retarget a release.')
        env[key] = value
    if not re.fullmatch(r'[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}', env.get('CONTROL_AZURE_CLIENT_ID', '')):
        raise ValueError('CONTROL_AZURE_CLIENT_ID must be the verified new runtime identity client UUID.')
    if env.get('CONTROL_CPU_COST_APPROVED') != 'true':
        raise ValueError('CONTROL_CPU_COST_APPROVED=true requires approval for min-one CPU and usage-dependent SQL costs.')
    if env.get('CONTROL_CPU_BOOTSTRAP_GATES_VERIFIED') != 'true':
        raise ValueError('CPU bootstrap Access, identity, SQL/Blob network and data gates must be verified before deployment.')
    dispatch = env.get('CONTROL_PROVIDER_DISPATCH_ENABLED', 'false')
    if dispatch not in ('true', 'false'):
        raise ValueError('CONTROL_PROVIDER_DISPATCH_ENABLED must be exactly true or false.')
    if dispatch == 'true':
        if env.get('DEPLOY_MODE') == 'bootstrap':
            raise ValueError('Initial CPU bootstrap must keep provider dispatch disabled.')
        if env.get('CONTROL_PROVIDER_GATES_VERIFIED') != 'true':
            raise ValueError('Provider identity, network, queue review and bounded spend gates must be verified before enabling dispatch.')
    env['CONTROL_PROVIDER_DISPATCH_ENABLED'] = dispatch
    composer = env.get('CONTROL_COMPOSER_DISPATCH_ENABLED', 'false')
    if composer not in ('true', 'false'):
        raise ValueError('CONTROL_COMPOSER_DISPATCH_ENABLED must be exactly true or false.')
    if composer == 'true':
        if env.get('DEPLOY_MODE') == 'bootstrap':
            raise ValueError('Initial CPU bootstrap must keep composer inference disabled.')
        if env.get('CONTROL_COMPOSER_GATES_VERIFIED') != 'true':
            raise ValueError('Composer identity, model target and bounded spend gates must be verified before enabling inference.')
    env['CONTROL_COMPOSER_DISPATCH_ENABLED'] = composer
    model_version = env.get('CONTROL_COPRODUCER_MODEL_VERSION', '')
    if model_version and not re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9._-]{0,95}', model_version):
        raise ValueError('CONTROL_COPRODUCER_MODEL_VERSION must be the exact reviewed deployment version, not a URL or inferred model default.')
    # An absent pin leaves new producer admission blocked; it never enables inference.
    env['CONTROL_COPRODUCER_MODEL_VERSION'] = model_version
    performance = env.get('CONTROL_PERFORMANCE_DISPATCH_ENABLED', 'false')
    if performance not in ('true', 'false'):
        raise ValueError('CONTROL_PERFORMANCE_DISPATCH_ENABLED must be exactly true or false.')
    if performance == 'true':
        if env.get('DEPLOY_MODE') == 'bootstrap':
            raise ValueError('Initial bootstrap must keep sampled performers disabled.')
        if env.get('CONTROL_PERFORMANCE_GATES_VERIFIED') != 'true':
            raise ValueError('Pinned sampled image, SQL015/grants, existing Blob access, pending-job review and bounded acceptance authorization are required before enabling performers.')
    env['CONTROL_PERFORMANCE_DISPATCH_ENABLED'] = performance

    env.update(arrangement_configuration(env))
    transcription_values = transcription_configuration(env)
    env.update(transcription_values)
    waveform_values = waveform_configuration(env)
    stem_values = stem_configuration(env)
    continuation_values = continuation_configuration(env)
    listener_values = listener_configuration(env)
    renderer_job_values = renderer_job_configuration(env)
    aggregate_budget_values = aggregate_budget_configuration(env)
    source_development_values = source_development_configuration(env)

    template = json.loads(Path(__file__).with_name('control-api-containerapp.yaml').read_text())
    def substitute(value):
        if isinstance(value, dict):
            return {substitute(k): substitute(v) for k, v in value.items()}
        if isinstance(value, list):
            return [substitute(v) for v in value]
        if isinstance(value, str) and re.fullmatch(r'\$\{[A-Z_][A-Z0-9_]*\}', value):
            name = value[2:-1]
            result = env.get(name, '').strip()
            if (not result and name not in (*PIN_FIELDS, 'CONTROL_COPRODUCER_MODEL_VERSION')) or 'REQUIRED' in result or 'REPLACE_ME' in result:
                raise ValueError(f'{name} is required; no deployment defaults are inferred.')
            return result
        return value
    result = substitute(template)
    # One supervised source performer shares the existing worker allocation.
    # The durable sampled lease remains single-flight; no third CPU container.
    for container in result['properties']['template']['containers']:
        container['env'].append({'name': 'CONTROL_PERFORMANCE_WORKER_MODE', 'value': 'supervised_single_flight_v1' if performance == 'true' else 'disabled'})

    wire_transcription(result['properties']['template'], transcription_values)
    wire_waveform(result['properties']['template'], waveform_values)
    wire_stems(result['properties']['template'], stem_values)
    wire_continuation(result['properties']['template'], continuation_values)
    wire_listener(result['properties']['template'], listener_values)
    wire_renderer_job(result['properties']['template'], renderer_job_values)
    wire_aggregate_budget(result['properties']['template'], aggregate_budget_values)
    wire_source_development(result['properties']['template'], source_development_values)
    verify_source_development(result['properties']['template'])
    verify_arrangement(result['properties']['template'])
    verify_continuation(result['properties']['template'])
    verify_template_execution(result['properties']['template'])
    verify_execution_configuration(result['properties']['configuration'])
    if not re.fullmatch(re.escape(target['CONTROL_REGISTRY_SERVER'] + '/' + target['CONTROL_IMAGE_REPOSITORY']) + r'@sha256:[0-9a-f]{64}', env['CONTROL_IMAGE']):
        raise ValueError('CONTROL_IMAGE must be the tested CPU image digest; mutable tags are forbidden.')
    resource = env['CONTROL_AZURE_IDENTITY_RESOURCE_ID']
    if not re.fullmatch(r'/subscriptions/[0-9a-f-]+/resourceGroups/[A-Za-z0-9_.()-]+/providers/Microsoft.ManagedIdentity/userAssignedIdentities/[A-Za-z0-9_-]+', resource, flags=re.IGNORECASE):
        raise ValueError('CONTROL_AZURE_IDENTITY_RESOURCE_ID must be the approved user-assigned application identity.')
    if resource.casefold().endswith('/id-serviceroad-music-pull'):
        raise ValueError('Do not silently repurpose the registry-pull identity for application data access.')
    if resource.casefold().endswith('/id-serviceroad-yue2-cpu-wus3'):
        raise ValueError('Do not silently repurpose the existing renderer identity for CPU application access.')
    identities = result['properties']['configuration']['identitySettings']
    if len({entry['identity'].casefold() for entry in identities}) != len(identities):
        raise ValueError('Registry-pull and runtime identities must be distinct Azure resources, ignoring case.')
    return result

if __name__ == '__main__':
    try:
        print(json.dumps(render(os.environ), indent=2))
    except (ValueError, KeyError) as error:
        sys.exit(str(error))
