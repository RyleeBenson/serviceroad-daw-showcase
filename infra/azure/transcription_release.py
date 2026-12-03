"""Nonsecret, offline private transcription release contract. No cloud operations."""
import hashlib
import json
import math
import os
import subprocess
from pathlib import Path
import re
from urllib.parse import urlsplit

TRANSPORT = 'azure-containerapps-job-blob-v1'
PREFIX = 'CONTROL_TRANSCRIPTION_'
MULTI_FIELD = PREFIX + 'MULTIWINDOW_CONFIG_JSON'
RETAINED_FIELD = PREFIX + 'RETAINED_PROFILES_JSON'
OPTIONAL_FIELDS = (MULTI_FIELD, RETAINED_FIELD)
MULTI_PROTOCOL = 'service-road-sheetsage2-author-multiwindow-v1'
MULTI_MAX_SECONDS = (32 * 1024 ** 2 - 44) // (24000 * 2)
DEFAULTS = {
    PREFIX + 'DISPATCH_ENABLED': 'false', PREFIX + 'TRANSPORT': 'http',
    PREFIX + 'MAX_SELECTED_SECONDS': '30', PREFIX + 'JOB_TIMEOUT_SECONDS': '600',
    PREFIX + 'ARM_TIMEOUT_MS': '30000', MULTI_FIELD: '', RETAINED_FIELD: '',
}
PIN_SUFFIXES = ('PROTOCOL', 'URL', 'MODEL_ID', 'RUNTIME_COMMIT', 'DEPLOYMENT_DIGEST',
                'MODEL_REPOSITORY', 'MODEL_REVISION', 'MODEL_SHA256', 'INLINE_WAV_QUALIFIED',
                'LICENSE_STATUS', 'JOB_RESOURCE_ID', 'JOB_CONTAINER_NAME', 'JOB_TEMPLATE_JSON')
PIN_FIELDS = tuple(PREFIX + key for key in PIN_SUFFIXES)
FIELDS = (*DEFAULTS, *PIN_FIELDS)
MODEL_REVISION = '398b22834dac7dd05e09b9c4e40a39fc479ec502'
MODEL_SHA = 'b235f68091a5f5b644000f2b5acb57d1e70432aca2b34ab1b9cf27236e1f4274'
JOB_ID = r'/subscriptions/[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}/resourceGroups/[A-Za-z0-9_.()-]{1,90}/providers/Microsoft\.App/jobs/[A-Za-z0-9][A-Za-z0-9_-]{0,59}'
TERMINAL = ('Succeeded', 'Failed', 'Stopped')


def require(condition, message):
    if not condition:
        raise ValueError(message)


def canonical(value):
    return json.dumps(value, sort_keys=True, separators=(',', ':'), ensure_ascii=False, allow_nan=False)


def strict_json(value):
    def pairs(items):
        result = {}
        for key, item in items:
            require(key not in result, 'Duplicate transcription JSON keys are forbidden.')
            result[key] = item
        return result
    return json.loads(value, object_pairs_hook=pairs, parse_constant=lambda _: (_ for _ in ()).throw(ValueError('Nonfinite JSON is forbidden.')))


def job_id(value):
    require(isinstance(value, str) and re.fullmatch(JOB_ID, value) is not None
            and not any(part in ('.', '..') for part in value.split('/')), 'An exact canonical transcription job resource ID is required.')
    return value


def normalize_template(template):
    """Only reviewed ARM empty/default representations; never drop unknown fields.

    Keep the original readback separately. This is semantic normalization, not
    evidence that the ARM JSON exactly matched the submitted representation.
    """
    return _normalize_template(template, execution_readback=False)


def normalize_execution_template(template):
    """Normalize execution readback only, retaining the original separately.

    imageType is an observed Azure extension, absent from the published ARM
    2025-07-01 JobExecutionContainer schema. Only exact ContainerImage is reviewed;
    submitted templates and saved-job readbacks must use normalize_template.
    """
    return _normalize_template(template, execution_readback=True)


def shared_admission_template(values):
    """Derive only saved-Job infrastructure using the actual pure runtime helper.

    Legacy/whole-source execution templates and provider identity stay unchanged.
    """
    raw = values.get('CONTROL_RENDERER_JOB_CONFIG_JSON', '')
    multi_raw = values.get(MULTI_FIELD, '')
    require(bool(multi_raw), 'Shared renderer infrastructure requires the reviewed whole-source profile.')
    multi = strict_json(multi_raw)
    template = normalize_template(multi['jobTemplate'])
    if not raw:
        return template
    require(isinstance(raw, str) and len(raw.encode()) <= 1024 * 1024, 'Renderer configuration exceeds its bounded envelope.')
    strict_json(raw)  # Reject duplicate keys and non-finite values before Node.
    script = """
import { readFileSync } from 'node:fs';
const { createSharedTranscriptionJobAdmission } = await import(process.argv[1]);
const input = JSON.parse(readFileSync(0, 'utf8'));
const value = createSharedTranscriptionJobAdmission(input.base, {CONTROL_RENDERER_JOB_CONFIG_JSON:input.renderer});
process.stdout.write(JSON.stringify(value.jobTemplate));
"""
    module = (Path(__file__).resolve().parents[2] / 'services/control-plane/src/audio-transcription-job-transport.mjs').as_uri()
    try:
        result = subprocess.run(['node', '--input-type=module', '--eval', script, module],
                                input=json.dumps({'base': {'jobTemplate': template, 'maxExecutionSeconds': multi['jobTimeoutSeconds']}, 'renderer': raw}),
                                text=True, capture_output=True, timeout=15, env={'PATH': os.environ.get('PATH', '')})
    except (OSError, subprocess.TimeoutExpired) as exc:
        raise ValueError('The offline shared infrastructure validator could not run.') from exc
    require(result.returncode == 0, 'Renderer infrastructure differs from the exact shared Job or frozen transcription application template.')
    return strict_json(result.stdout)


def _normalize_template(template, *, execution_readback):
    require(isinstance(template, dict) and set(template) <= {'containers', 'initContainers', 'volumes'}, 'Unexpected transcription template fields.')
    result = strict_json(canonical(template))
    if 'volumes' in result:
        require(result['volumes'] is None or result['volumes'] == [], 'Transcription volumes are not approved.')
        del result['volumes']
    if 'initContainers' in result and (result['initContainers'] is None or result['initContainers'] == []):
        del result['initContainers']
    require(isinstance(result.get('containers'), list) and result['containers'], 'Transcription containers are required.')
    require(isinstance(result.get('initContainers', []), list), 'Transcription init containers must be explicit.')
    for container in result['containers'] + result.get('initContainers', []):
        allowed = {'name', 'image', 'command', 'args', 'env', 'resources'} | ({'imageType'} if execution_readback else set())
        require(isinstance(container, dict) and set(container) <= allowed, 'Unreviewed transcription container fields are forbidden.')
        if execution_readback and 'imageType' in container:
            require(type(container['imageType']) is str and container['imageType'] == 'ContainerImage', 'Unreviewed execution image type.')
            del container['imageType']
        if 'args' in container:
            require(isinstance(container['args'], list), 'Transcription args must be an explicit list when supplied.')
            if not container['args']:
                del container['args']
        resources = container.get('resources')
        require(isinstance(resources, dict) and set(resources) <= {'cpu', 'memory', 'ephemeralStorage'}, 'Unreviewed transcription resources are forbidden.')
        cpu = resources.get('cpu')
        try:
            finite_cpu = type(cpu) in (int, float) and math.isfinite(cpu)
        except OverflowError:
            finite_cpu = False
        require(finite_cpu, 'Transcription CPU must be a finite JSON number.')
        # ARM defines CPU as a double. Match JavaScript's 8.0 == 8 JSON-number
        # semantics without coercing booleans/strings or rounding fractional CPUs.
        if type(cpu) is float and cpu.is_integer():
            resources['cpu'] = int(cpu)
        if 'ephemeralStorage' in resources:
            require(resources['ephemeralStorage'] == '', 'Explicit transcription ephemeral storage is not approved.')
            del resources['ephemeralStorage']
    return result


def validate_template(raw, container_name, image_digest):
    require(isinstance(raw, str) and 0 < len(raw.encode()) <= 65536, 'The exact nonsecret transcription execution template is required (64 KiB maximum).')
    template = normalize_template(strict_json(raw))
    require(isinstance(template, dict) and set(template) <= {'containers', 'initContainers'}, 'Unexpected transcription template fields.')
    require(isinstance(template.get('containers'), list) and template['containers'], 'Transcription containers are required.')
    require(isinstance(template.get('initContainers', []), list), 'Transcription init containers must be explicit.')
    containers = template['containers'] + template.get('initContainers', [])
    names = set()
    for container in containers:
        require(isinstance(container, dict) and set(container) <= {'name', 'image', 'command', 'args', 'env', 'resources'}, 'Unreviewed transcription container fields are forbidden.')
        name = container.get('name')
        require(isinstance(name, str) and re.fullmatch(r'[a-z0-9][a-z0-9-]{0,62}', name) and name not in names, 'Transcription container names must be unique.')
        names.add(name)
        require(isinstance(container.get('image'), str) and re.fullmatch(r'[^\s@]+@sha256:[a-f0-9]{64}', container['image']), 'Every transcription image must use a fixed digest.')
        for key in ('command', 'args'):
            value = container.get(key, [])
            require(isinstance(value, list) and (key != 'command' or value) and all(isinstance(x, str) and x and '\x00' not in x for x in value), 'Transcription commands and arguments must be fixed nonsecret strings.')
        resources = container.get('resources', {})
        require(isinstance(resources, dict) and set(resources) <= {'cpu', 'memory'} and type(resources.get('cpu')) in (int, float)
                and 0 < resources['cpu'] <= 32 and isinstance(resources.get('memory'), str)
                and re.fullmatch(r'[1-9][0-9]*(?:\.[0-9]+)?Gi', resources['memory']), 'Transcription resources must be fixed and bounded.')
        entries = container.get('env', [])
        require(isinstance(entries, list), 'Transcription template environment must be a list.')
        env_names = set()
        for entry in entries:
            require(isinstance(entry, dict) and set(entry) == {'name', 'value'} and isinstance(entry['name'], str)
                    and re.fullmatch(r'[A-Z][A-Z0-9_]*', entry['name']) and isinstance(entry['value'], str), 'Only literal nonsecret transcription environment entries are allowed; no secretRef.')
            key = entry['name']
            require(key not in env_names and key not in ('TRANSCRIPTION_MANIFEST_NAME', 'TRANSCRIPTION_MANIFEST_SHA256'), 'Duplicate/reserved transcription environment names are forbidden.')
            # Configuration is public provenance. Reject obvious credential carriers;
            # source review is still required for command arguments and literal values.
            require(not re.search(r'(?:PASSWORD|SECRET|TOKEN|API_KEY|CONNECTION_STRING|SAS)', key), 'Credentials must never be embedded in transcription templates.')
            require(not re.search(r'[?&](?:sig|token|key)=', entry['value'], re.I), 'Signed URLs are forbidden in transcription templates.')
            env_names.add(key)
    workers = [c for c in template['containers'] if c['name'] == container_name]
    require(len(workers) == 1 and workers[0]['image'].endswith('@' + image_digest), 'Transcription worker image must match its approved digest.')
    return template


def configuration(env, reviewed=None):
    values = {key: env.get(key, default) for key, default in DEFAULTS.items()}
    values.update({key: env.get(key, '') for key in PIN_FIELDS})
    require(all(isinstance(value, str) for value in values.values()), 'Transcription configuration values must be strings.')
    require(values[PREFIX + 'DISPATCH_ENABLED'] in ('true', 'false'), 'CONTROL_TRANSCRIPTION_DISPATCH_ENABLED must be exactly true or false.')
    mode = values[PREFIX + 'TRANSPORT']
    require(mode in ('http', TRANSPORT), 'Unsupported transcription release transport.')
    for suffix, low, high in [('MAX_SELECTED_SECONDS', 1, 300), ('JOB_TIMEOUT_SECONDS', 60, 1800), ('ARM_TIMEOUT_MS', 1000, 60000)]:
        value = values[PREFIX + suffix]
        require(re.fullmatch(r'[1-9][0-9]*', value) and low <= int(value) <= high, 'Transcription runtime bound must be a canonical bounded integer.')
    if mode == 'http':
        require(not any(values[field] for field in OPTIONAL_FIELDS) and values[PREFIX + 'DISPATCH_ENABLED'] == 'false' and not any(values[key] for key in PIN_FIELDS), 'Private Studio release HTTP mode is disabled/unconfigured only; use the reviewed dedicated job for dispatch.')
        return values
    require(values[PREFIX + 'PROTOCOL'] == 'service-road-sheetsage2-author-v1', 'The reviewed original-author transcription protocol is required.')
    for suffix, expected in [('MODEL_ID', 'm-a-p/SheetSage2'), ('MODEL_REPOSITORY', 'm-a-p/SheetSage2'), ('MODEL_REVISION', MODEL_REVISION), ('MODEL_SHA256', MODEL_SHA), ('INLINE_WAV_QUALIFIED', 'true'), ('LICENSE_STATUS', 'cleared-for-intended-use')]:
        require(values[PREFIX + suffix] == expected, 'Original-author transcription model/qualification pins do not match.')
    require(re.fullmatch(r'[a-f0-9]{40}', values[PREFIX + 'RUNTIME_COMMIT']) and re.fullmatch(r'sha256:[a-f0-9]{64}', values[PREFIX + 'DEPLOYMENT_DIGEST']), 'Transcription runtime/image must be immutable pins.')
    endpoint = urlsplit(values[PREFIX + 'URL'])
    require(endpoint.scheme == 'http' and endpoint.hostname in ('127.0.0.1', 'localhost', '::1') and not endpoint.username and not endpoint.password
            and not endpoint.query and not endpoint.fragment and endpoint.path == '' and endpoint.port is not None, 'Transcription endpoint must be an exact explicit loopback HTTP origin and port.')
    job_id(values[PREFIX + 'JOB_RESOURCE_ID'])
    validated_template = validate_template(values[PREFIX + 'JOB_TEMPLATE_JSON'], values[PREFIX + 'JOB_CONTAINER_NAME'], values[PREFIX + 'DEPLOYMENT_DIGEST'])
    worker = next(item for item in validated_template['containers'] if item['name'] == values[PREFIX + 'JOB_CONTAINER_NAME'])
    caps = [item for item in worker.get('env', []) if item.get('name') == 'TRANSCRIPTION_MAX_SELECTED_SECONDS']
    require(len(caps) == 1 and caps[0].get('value') == values[PREFIX + 'MAX_SELECTED_SECONDS'],
            'API and reviewed transcription worker duration bounds must agree exactly.')
    if reviewed is None:
        reviewed = strict_json(Path(__file__).with_name('transcription-target.v1.json').read_text())
    require(isinstance(reviewed, dict) and type(reviewed.get('schemaVersion')) is int and reviewed.get('schemaVersion') == 1 and isinstance(reviewed.get('configuration'), dict), 'Dedicated transcription target is not provisioned/reviewed. Do not reuse the qualification job.')
    expected = {key: values[key] for key in FIELDS if key not in (PREFIX + 'DISPATCH_ENABLED', *OPTIONAL_FIELDS)}
    approved = dict(reviewed['configuration'])
    # Formatting changes do not change the reviewed JSON execution template.
    if PREFIX + 'JOB_TEMPLATE_JSON' in approved:
        approved[PREFIX + 'JOB_TEMPLATE_JSON'] = canonical(normalize_template(strict_json(approved[PREFIX + 'JOB_TEMPLATE_JSON'])))
    expected[PREFIX + 'JOB_TEMPLATE_JSON'] = canonical(validated_template)
    require(expected == approved, 'Transcription configuration must exactly match the committed approved dedicated target; environment variables cannot retarget it.')
    values[PREFIX + 'JOB_TEMPLATE_JSON'] = expected[PREFIX + 'JOB_TEMPLATE_JSON']
    if values[MULTI_FIELD]:
        values[MULTI_FIELD] = canonical(validate_multiwindow_configuration(values[MULTI_FIELD], values, reviewed.get('multiwindowConfiguration'), env))
    if values[RETAINED_FIELD]:
        values[RETAINED_FIELD] = canonical(validate_retained_profiles(values[RETAINED_FIELD], values, reviewed.get('retainedProfilesConfiguration')))
    if env.get('CONTROL_RENDERER_JOB_CONFIG_JSON'):
        shared_admission_template({**values, 'CONTROL_RENDERER_JOB_CONFIG_JSON': env['CONTROL_RENDERER_JOB_CONFIG_JSON']})
    if values[PREFIX + 'DISPATCH_ENABLED'] == 'true':
        require(env.get('DEPLOY_MODE') == 'update', 'Transcription dispatch is forbidden during bootstrap.')
        require(env.get('CONTROL_TRANSCRIPTION_GATES_VERIFIED') == 'true', 'Dedicated image, identity/RBAC, private storage, hard deadline, pending execution review, bounded cost and acceptance gates must be verified before dispatch.')
    return values



def validate_multiwindow_configuration(raw, legacy, approved, env):
    """New capability is separately frozen, never inferred from legacy dispatch."""
    require(isinstance(raw, str) and 0 < len(raw.encode()) <= 65536, 'Bounded whole-source configuration is required.')
    value = strict_json(raw)
    keys = {'schemaVersion', 'enabled', 'protocol', 'runtimeCommit', 'deploymentDigest', 'jobTemplate', 'maxSelectedSeconds', 'jobTimeoutSeconds'}
    require(isinstance(value, dict) and set(value) == keys and type(value['schemaVersion']) is int and value['schemaVersion'] == 1
            and type(value['enabled']) is bool and value['protocol'] == MULTI_PROTOCOL, 'Invalid explicit whole-source capability contract.')
    require(type(value['maxSelectedSeconds']) is int and 1 <= value['maxSelectedSeconds'] <= MULTI_MAX_SECONDS
            and type(value['jobTimeoutSeconds']) is int and 60 <= value['jobTimeoutSeconds'] <= 1800, 'Whole-source transport/deadline bound is invalid; do not shorten the recording.')
    require(isinstance(value['runtimeCommit'], str) and re.fullmatch(r'[a-f0-9]{40}', value['runtimeCommit'])
            and isinstance(value['deploymentDigest'], str) and re.fullmatch(r'sha256:[a-f0-9]{64}', value['deploymentDigest']), 'Whole-source runtime and image must be immutable pins.')
    template = validate_template(canonical(value['jobTemplate']), legacy[PREFIX + 'JOB_CONTAINER_NAME'], value['deploymentDigest'])
    worker = next(item for item in template['containers'] if item['name'] == legacy[PREFIX + 'JOB_CONTAINER_NAME'])
    required = {'TRANSCRIPTION_PROTOCOL': MULTI_PROTOCOL, 'TRANSCRIPTION_MAX_SELECTED_SECONDS': str(value['maxSelectedSeconds']),
                'TRANSCRIPTION_HARD_TIMEOUT_SECONDS': str(value['jobTimeoutSeconds']), 'TRANSCRIPTION_IMAGE_DIGEST': value['deploymentDigest'],
                'TRANSCRIPTION_RUNTIME_COMMIT': value['runtimeCommit']}
    entries = {item['name']: item['value'] for item in worker.get('env', [])}
    require(all(entries.get(key) == expected for key, expected in required.items()), 'Whole-source worker protocol/cap/deadline/artifact pins must agree exactly.')
    # This exact template/deadline is the shared saved job's admission profile.
    # Legacy Start retains its old image/template and its own supervisor bound;
    # the platform/cost envelope for either profile is the shared outer bound.
    legacy_template = validate_template(legacy[PREFIX + 'JOB_TEMPLATE_JSON'], legacy[PREFIX + 'JOB_CONTAINER_NAME'], legacy[PREFIX + 'DEPLOYMENT_DIGEST'])
    legacy_worker = next(item for item in legacy_template['containers'] if item['name'] == legacy[PREFIX + 'JOB_CONTAINER_NAME'])
    legacy_entries = {item['name']: item['value'] for item in legacy_worker.get('env', [])}
    require(legacy_entries.get('TRANSCRIPTION_HARD_TIMEOUT_SECONDS') == legacy[PREFIX + 'JOB_TIMEOUT_SECONDS']
            and int(legacy[PREFIX + 'JOB_TIMEOUT_SECONDS']) <= value['jobTimeoutSeconds'],
            'Shared job admission must preserve the exact legacy supervisor deadline within its platform bound.')
    value['jobTemplate'] = template
    require(isinstance(approved, dict), 'Whole-source capability has no separately committed reviewed configuration.')
    expected = {key: item for key, item in value.items() if key != 'enabled'}
    frozen = strict_json(canonical(approved))
    if 'jobTemplate' in frozen:
        frozen['jobTemplate'] = normalize_template(frozen['jobTemplate'])
    require(expected == frozen, 'Whole-source configuration differs from its committed review; environment variables cannot retarget it.')
    if value['enabled']:
        require(env.get('DEPLOY_MODE') == 'update' and env.get('CONTROL_TRANSCRIPTION_GATES_VERIFIED') == 'true',
                'Whole-source dispatch requires verified image, full-source cost/deadline, private storage and pending-execution gates.')
    return value


def provider_identity(values):
    """The existing provider identity shape, for cross-language release binding."""
    fields = {'endpointBaseUrl': 'URL', 'modelId': 'MODEL_ID', 'runtimeCommit': 'RUNTIME_COMMIT',
              'deploymentDigest': 'DEPLOYMENT_DIGEST', 'modelRepository': 'MODEL_REPOSITORY',
              'modelRevision': 'MODEL_REVISION', 'modelSha256': 'MODEL_SHA256', 'licenseStatus': 'LICENSE_STATUS'}
    configured = {key: values[PREFIX + suffix] for key, suffix in fields.items()}
    configured['inlineWavQualified'] = values[PREFIX + 'INLINE_WAV_QUALIFIED'] == 'true'
    return {'kind': 'sheetsage2_original_author', 'protocol': values[PREFIX + 'PROTOCOL'], 'configured': configured,
            'claims': {'runtimeIdentityIndependentlyVerified': False, 'modelIdentityIndependentlyVerified': False, 'liveMusicalQualification': False}}


def identity_hash(values):
    return hashlib.sha256(canonical(provider_identity(values)).encode()).hexdigest()


def validate_retained_profiles(raw, active, approved):
    require(isinstance(raw, str) and 0 < len(raw.encode()) <= 131072, 'Retained transcription profiles exceed their bound.')
    value = strict_json(raw)
    require(isinstance(value, dict) and set(value) == {'schemaVersion', 'profiles'} and type(value['schemaVersion']) is int and value['schemaVersion'] == 1
            and isinstance(value['profiles'], list) and 1 <= len(value['profiles']) <= 2, 'Invalid retained transcription profile allowlist.')
    require(isinstance(approved, dict) and value == approved, 'Retained identities must exactly match their committed review.')
    keys = set(FIELDS) - {PREFIX + 'DISPATCH_ENABLED', *OPTIONAL_FIELDS}
    seen = {identity_hash(active)}
    active_images = {active[PREFIX + 'DEPLOYMENT_DIGEST']}
    if active.get(MULTI_FIELD):
        multi = strict_json(active[MULTI_FIELD])
        whole = {**active, PREFIX + 'PROTOCOL': multi['protocol'], PREFIX + 'RUNTIME_COMMIT': multi['runtimeCommit'], PREFIX + 'DEPLOYMENT_DIGEST': multi['deploymentDigest']}
        seen.add(identity_hash(whole)); active_images.add(multi['deploymentDigest'])
    for profile in value['profiles']:
        require(isinstance(profile, dict) and set(profile) == {'configuration', 'providerConfigSha256'} and isinstance(profile['configuration'], dict)
                and set(profile['configuration']) == keys and all(isinstance(x, str) for x in profile['configuration'].values()), 'Retained profile requires its complete nonsecret configuration, with no enablement field.')
        old = profile['configuration']
        require(old[PREFIX + 'TRANSPORT'] == TRANSPORT and old[PREFIX + 'JOB_RESOURCE_ID'] == active[PREFIX + 'JOB_RESOURCE_ID'], 'Retained profiles may only read the existing reviewed job.')
        # Reuse exact legacy validation with dispatch forced off and no nested profiles.
        configuration({**old, PREFIX + 'DISPATCH_ENABLED': 'false'}, {'schemaVersion': 1, 'configuration': old})
        key = identity_hash(old)
        require(profile['providerConfigSha256'] == key and key not in seen and old[PREFIX + 'DEPLOYMENT_DIGEST'] not in active_images,
                'Retained identity is incorrect, duplicated, or still configured for active inference.')
        seen.add(key)
    return value


def wire(template, values):
    """Wire only the separately reviewed optional capability into both owners.

    Absence preserves the historical template and its hash exactly. The complete
    environment-map comparison in verify-control-app.py checks the app and the
    active revision; this optional field is not exempted from that readback.
    """
    fields = [(field, values.get(field, '')) for field in OPTIONAL_FIELDS if values.get(field)]
    if not fields:
        return
    containers = template.get('containers', [])
    require(len(containers) == 2 and {item.get('name') for item in containers} == {'control-api', 'control-worker'},
            'Optional transcription configuration requires both reviewed CPU containers.')
    for container in containers:
        require(not any(item.get('name') in dict(fields) for item in container.get('env', [])),
                'Optional transcription configuration must not be duplicated in the template.')
    for container in containers:
        container.setdefault('env', []).extend({'name': field, 'value': value} for field, value in fields)


def container_values(container):
    pairs = container.get('env', [])
    require(isinstance(pairs, list), 'Container environment readback is required.')
    values = {}
    for entry in pairs:
        require(isinstance(entry, dict) and isinstance(entry.get('name'), str) and entry['name'] not in values, 'Container environment is malformed or duplicated.')
        require(entry.get('secretRef') in (None, ''), 'Release readbacks must not carry secret references.')
        values[entry['name']] = entry.get('value')
    return values


def jobs_for(app, revisions, wanted=None):
    jobs = set()
    templates = [state['properties']['template'] for state in [app, wanted] if state is not None]
    templates += [revision['properties']['template'] for revision in revisions]
    for template in templates:
        for container in template['containers']:
            values = container_values(container)
            resource = values.get(PREFIX + 'JOB_RESOURCE_ID')
            if resource:
                jobs.add(job_id(resource))
            if values.get(PREFIX + 'TRANSPORT') == TRANSPORT:
                require(bool(resource), 'A retained job-mode revision is missing its exact job identity.')
    return sorted(jobs)


def verify_state(state, app, revisions, wanted=None):
    from datetime import datetime, timezone
    from target_config import deployment_values
    target = deployment_values()
    require(isinstance(state, dict) and type(state.get('schemaVersion')) is int and state.get('schemaVersion') == 1, 'Fresh transcription release state is required; absent evidence is not idle.')
    require(state.get('storageAccount') == target['CONTROL_STORAGE_ACCOUNT'] and state.get('storageContainer') == target['CONTROL_STORAGE_CONTAINER'], 'Transcription admission readback targets the wrong private storage.')
    try:
        observed = datetime.fromisoformat(state['observedAt'].replace('Z', '+00:00'))
        age = (datetime.now(timezone.utc) - observed).total_seconds()
    except (KeyError, ValueError, TypeError):
        raise ValueError('Fresh UTC transcription state observation is required.')
    require(0 <= age <= 120, 'Transcription state must be freshly read before release; stale evidence is forbidden.')
    admission = state.get('admission')
    require(isinstance(admission, dict) and admission.get('state') in ('absent', 'released') and admission.get('readVerified') is True, 'Global transcription admission is owned, unknown or unreadable; reconcile it before release or changing pins.')
    shared = state.get('sharedGpuSlots', {})
    require(isinstance(shared, dict) and all(value == 'free' for value in shared.values()), 'A shared GPU slot (reconstruction/continuation/source development) is in use; wait for it to finish before release.')
    jobs = state.get('jobs')
    require(isinstance(jobs, dict) and sorted(jobs) == jobs_for(app, revisions, wanted), 'Every retained/desired transcription job requires complete execution readback.')
    for resource, inventory in jobs.items():
        require(isinstance(inventory, dict) and inventory.get('complete') is True and isinstance(inventory.get('executions'), list), 'Truncated or unverified transcription execution history blocks release.')
        seen = set()
        for execution in inventory['executions']:
            require(isinstance(execution, dict) and isinstance(execution.get('name'), str) and re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9_.()-]{0,199}', execution['name']) and execution['name'] not in seen, 'Execution identities must be complete and distinct.')
            require(execution.get('id') == resource + '/executions/' + execution['name'] and execution.get('status') in TERMINAL, 'An old transcription execution is active/unknown; reconcile before release or changing job/template/image pins.')
            seen.add(execution['name'])


def receipt_config(values):
    pins = {key: values.get(key, DEFAULTS.get(key, '')) for key in FIELDS if key not in (PREFIX + 'DISPATCH_ENABLED', *OPTIONAL_FIELDS)}
    template = pins[PREFIX + 'JOB_TEMPLATE_JSON']
    if template:
        pins[PREFIX + 'JOB_TEMPLATE_JSON'] = canonical(normalize_template(strict_json(template)))
    optional = {}
    if values.get(MULTI_FIELD):
        multi = strict_json(values[MULTI_FIELD])
        optional['multiwindow'] = {'protocol': multi['protocol'], 'enabled': multi['enabled'], 'runtimeCommit': multi['runtimeCommit'],
            'deploymentDigest': multi['deploymentDigest'], 'maxSelectedSeconds': multi['maxSelectedSeconds'],
            'jobTimeoutSeconds': multi['jobTimeoutSeconds'], 'configurationSha256': hashlib.sha256(canonical(multi).encode()).hexdigest()}
        optional['sharedJobAdmission'] = {'jobTemplateSha256': hashlib.sha256(canonical(shared_admission_template(values)).encode()).hexdigest(),
            'platformTimeoutSeconds': multi['jobTimeoutSeconds'], 'legacyWorkerHardTimeoutSeconds': int(pins[PREFIX + 'JOB_TIMEOUT_SECONDS']),
            'wholeSourceWorkerHardTimeoutSeconds': multi['jobTimeoutSeconds'],
            'costEnvelope': 'Shared platform timeout, not the shorter legacy worker supervisor deadline.'}
    if values.get(RETAINED_FIELD):
        retained = strict_json(values[RETAINED_FIELD])
        optional['retainedProfiles'] = {'configurationSha256': hashlib.sha256(canonical(retained).encode()).hexdigest(),
            'dispatchEnabled': False, 'profiles': [{'providerConfigSha256': item['providerConfigSha256'],
                'deploymentDigest': item['configuration'][PREFIX + 'DEPLOYMENT_DIGEST']} for item in retained['profiles']]}
    return {**optional, 'transport': pins[PREFIX + 'TRANSPORT'], 'jobResourceId': pins[PREFIX + 'JOB_RESOURCE_ID'] or None,
            'jobContainerName': pins[PREFIX + 'JOB_CONTAINER_NAME'] or None,
            'deploymentDigest': pins[PREFIX + 'DEPLOYMENT_DIGEST'] or None,
            'configurationSha256': hashlib.sha256(canonical(pins).encode()).hexdigest(),
            'jobTemplateSha256': hashlib.sha256(pins[PREFIX + 'JOB_TEMPLATE_JSON'].encode()).hexdigest() if template else None,
            'maxSelectedSeconds': int(pins[PREFIX + 'MAX_SELECTED_SECONDS']),
            'jobTimeoutSeconds': int(pins[PREFIX + 'JOB_TIMEOUT_SECONDS']), 'armTimeoutMs': int(pins[PREFIX + 'ARM_TIMEOUT_MS'])}
