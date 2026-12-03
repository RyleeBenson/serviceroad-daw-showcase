"""Synthetic/offline release guards. Nothing here attests a live job or deployment."""
import copy
from datetime import datetime, timedelta, timezone
import hashlib
import json
from pathlib import Path
import subprocess
import unittest
from unittest.mock import patch
from test_execution_boundary import fixture, module, TARGET, ENV, clear_transcription_state
from transcription_release import canonical, configuration, validate_template, normalize_template, normalize_execution_template, FIELDS, DEFAULTS, PREFIX, TRANSPORT, MODEL_REVISION, MODEL_SHA, jobs_for, verify_state, receipt_config

renderer = module('render-control-app')
guard = module('verify-control-update')
collector = module('read-transcription-release-state')
writer = module('write-runtime-receipt')
JOB = '/subscriptions/<SUBSCRIPTION_ID>/resourceGroups/fixture-only/providers/Microsoft.App/jobs/fixture-transcription'
TEMPLATE = {'containers': [{'name': 'transcription', 'image': 'fixture.invalid/author@sha256:' + 'a' * 64,
                           'command': ['python', '/app/entrypoint.py'], 'resources': {'cpu': 4, 'memory': '8Gi'},
                           'env': [{'name': 'MODEL_OFFLINE', 'value': 'true'}, {'name': 'TRANSCRIPTION_MAX_SELECTED_SECONDS', 'value': DEFAULTS[PREFIX + 'MAX_SELECTED_SECONDS']}]}]}
PINS = {**DEFAULTS, PREFIX + 'TRANSPORT': TRANSPORT,
        PREFIX + 'PROTOCOL': 'service-road-sheetsage2-author-v1', PREFIX + 'URL': 'http://127.0.0.1:8033',
        PREFIX + 'MODEL_ID': 'm-a-p/SheetSage2', PREFIX + 'RUNTIME_COMMIT': 'b' * 40, PREFIX + 'DEPLOYMENT_DIGEST': 'sha256:' + 'a' * 64,
        PREFIX + 'MODEL_REPOSITORY': 'm-a-p/SheetSage2', PREFIX + 'MODEL_REVISION': MODEL_REVISION, PREFIX + 'MODEL_SHA256': MODEL_SHA,
        PREFIX + 'INLINE_WAV_QUALIFIED': 'true', PREFIX + 'LICENSE_STATUS': 'cleared-for-intended-use',
        PREFIX + 'JOB_RESOURCE_ID': JOB, PREFIX + 'JOB_CONTAINER_NAME': 'transcription', PREFIX + 'JOB_TEMPLATE_JSON': json.dumps(TEMPLATE)}
REVIEWED = {'schemaVersion': 1, 'configuration': {k: v for k, v in PINS.items() if k != PREFIX + 'DISPATCH_ENABLED'}}


def with_pins(app, pins=PINS):
    result = copy.deepcopy(app)
    for container in result['properties']['template']['containers']:
        for entry in container['env']:
            if entry['name'] in pins:
                entry['value'] = pins[entry['name']]
    return result


class TranscriptionConfigTests(unittest.TestCase):
    def test_defaults_explicitly_disabled_and_independent(self):
        value = configuration({})
        self.assertEqual(value[PREFIX + 'DISPATCH_ENABLED'], 'false')
        app = renderer.render(ENV)
        for container in app['properties']['template']['containers']:
            values = {entry['name']: entry['value'] for entry in container['env']}
            self.assertEqual({key: values[key] for key in FIELDS}, value)
            self.assertEqual(values['CONTROL_PROVIDER_DISPATCH_ENABLED'], 'false')
        self.assertNotIn('${', json.dumps(app))

    def test_explicit_unprovisioned_target_never_enables_or_retargets(self):
        unprovisioned = {'schemaVersion': 1, 'configuration': None}
        for flag in ('false', 'true'):
            with self.assertRaisesRegex(ValueError, 'not provisioned'):
                configuration({**PINS, PREFIX + 'DISPATCH_ENABLED': flag, 'DEPLOY_MODE': 'update', 'CONTROL_TRANSCRIPTION_GATES_VERIFIED': 'true'}, unprovisioned)

    def test_committed_target_matches_its_actual_configuration_state(self):
        # Source configuration is a reviewed allowlist, not a live-readiness
        # attestation. Keep this test valid when a later qualified release binds
        # the target, without dropping the explicit unprovisioned regression.
        reviewed = json.loads(Path(__file__).with_name('transcription-target.v1.json').read_text())
        self.assertIs(type(reviewed.get('schemaVersion')), int)
        self.assertEqual(reviewed.get('schemaVersion'), 1)
        self.assertIn('configuration', reviewed)
        if reviewed.get('configuration') is None:
            self.assertEqual(configuration({})[PREFIX + 'DISPATCH_ENABLED'], 'false')
            with self.assertRaisesRegex(ValueError, 'not provisioned'):
                configuration(PINS)
            return
        self.assertIsInstance(reviewed['configuration'], dict)
        self.assertNotIn(PREFIX + 'DISPATCH_ENABLED', reviewed['configuration'])
        self.assertNotIn(PREFIX + 'GATES_VERIFIED', reviewed['configuration'])
        values = configuration({**reviewed['configuration'], PREFIX + 'DISPATCH_ENABLED': 'false'})
        self.assertEqual(values[PREFIX + 'TRANSPORT'], TRANSPORT)
        self.assertEqual(values[PREFIX + 'DISPATCH_ENABLED'], 'false')
        with self.assertRaisesRegex(ValueError, 'gates must be verified'):
            configuration({**reviewed['configuration'], PREFIX + 'DISPATCH_ENABLED': 'true', 'DEPLOY_MODE': 'update'})

    def test_committed_target_check_accepts_configured_fixture_without_live_gates(self):
        # Exercise the future configured branch without editing the target or
        # making any assertion about the real worker's qualification status.
        with patch.object(Path, 'read_text', return_value=json.dumps(REVIEWED)):
            self.test_committed_target_matches_its_actual_configuration_state()

    def test_dispatch_exact_boolean_and_no_http_activation(self):
        for value in ('', 'TRUE', '1', 'yes', ' false ', True, None):
            with self.subTest(value=value), self.assertRaises(ValueError):
                configuration({PREFIX + 'DISPATCH_ENABLED': value})
        with self.assertRaises(ValueError):
            configuration({PREFIX + 'DISPATCH_ENABLED': 'true'})
        with self.assertRaises(ValueError):
            configuration({PREFIX + 'JOB_RESOURCE_ID': JOB})

    def test_bounds_are_canonical_and_match_runtime_caps(self):
        for key, bad_values in [('MAX_SELECTED_SECONDS', ('0', '301', '30.0', '030', '-1')), ('JOB_TIMEOUT_SECONDS', ('59', '1801', '600.0')), ('ARM_TIMEOUT_MS', ('999', '60001', '30000 '))]:
            for value in bad_values:
                with self.subTest(key=key, value=value), self.assertRaises(ValueError):
                    configuration({PREFIX + key: value})

    def test_worker_duration_cap_must_match_api_even_when_disabled(self):
        for value in (None, '0', '301', '30.0', '030', '31'):
            template = copy.deepcopy(TEMPLATE)
            template['containers'][0]['env'] = [e for e in template['containers'][0]['env'] if e['name'] != 'TRANSCRIPTION_MAX_SELECTED_SECONDS']
            if value is not None:
                template['containers'][0]['env'].append({'name': 'TRANSCRIPTION_MAX_SELECTED_SECONDS', 'value': value})
            with self.subTest(value=value), self.assertRaisesRegex(ValueError, 'duration bounds must agree'):
                configuration({**PINS, PREFIX + 'JOB_TEMPLATE_JSON': json.dumps(template)}, REVIEWED)

    def test_disabled_job_preserves_exact_recovery_pins(self):
        value = configuration(PINS, REVIEWED)
        self.assertEqual(json.loads(value[PREFIX + 'JOB_TEMPLATE_JSON']), TEMPLATE)
        self.assertEqual(value[PREFIX + 'JOB_RESOURCE_ID'], JOB)
        self.assertEqual(value[PREFIX + 'DISPATCH_ENABLED'], 'false')

    def test_enabled_job_requires_update_and_separate_explicit_gate(self):
        enabled = {**PINS, PREFIX + 'DISPATCH_ENABLED': 'true'}
        for env in ({}, {'DEPLOY_MODE': 'bootstrap', 'CONTROL_TRANSCRIPTION_GATES_VERIFIED': 'true'}, {'DEPLOY_MODE': 'update'}):
            with self.subTest(env=env), self.assertRaises(ValueError):
                configuration({**enabled, **env}, REVIEWED)
        self.assertEqual(configuration({**enabled, 'DEPLOY_MODE': 'update', 'CONTROL_TRANSCRIPTION_GATES_VERIFIED': 'true'}, REVIEWED)[PREFIX + 'DISPATCH_ENABLED'], 'true')

    def test_each_approved_pin_cannot_drift(self):
        mutations = {'JOB_RESOURCE_ID': JOB + '-other', 'URL': 'http://127.0.0.1:8034', 'RUNTIME_COMMIT': 'c' * 40, 'DEPLOYMENT_DIGEST': 'sha256:' + 'b' * 64,
                     'MODEL_REVISION': 'c' * 40, 'MODEL_SHA256': 'd' * 64, 'JOB_CONTAINER_NAME': 'other', 'MAX_SELECTED_SECONDS': '31', 'JOB_TIMEOUT_SECONDS': '601', 'ARM_TIMEOUT_MS': '30001',
                     'PROTOCOL': 'audio-cpp-sheetsage2-task-run-v1', 'INLINE_WAV_QUALIFIED': 'false', 'LICENSE_STATUS': 'unknown'}
        for key, value in mutations.items():
            with self.subTest(key=key), self.assertRaises(ValueError):
                configuration({**PINS, PREFIX + key: value}, REVIEWED)

    def test_loopback_origin_no_path_credentials_or_query(self):
        for value in ('https://127.0.0.1:8033', 'http://127.0.0.1:8033/', 'http://remote.invalid:8033', 'http://localhost', 'http://u:p@127.0.0.1:8033', 'http://127.0.0.1:8033?token=x'):
            with self.subTest(value=value), self.assertRaises(ValueError):
                configuration({**PINS, PREFIX + 'URL': value}, REVIEWED)

    def test_template_rejects_secrets_mutable_images_reserved_overrides_and_unknown_fields(self):
        mutations = [lambda t: t['containers'][0].update(image='fixture.invalid/author:latest'),
                     lambda t: t.update(volumes=[{}]), lambda t: t['containers'][0].update(volumeMounts=[{}]),
                     lambda t: t['containers'][0].update(command=[]), lambda t: t['containers'][0]['resources'].update(cpu=True),
                     lambda t: t['containers'][0].update(env=[{'name': 'TOKEN', 'value': 'sensitive'}]),
                     lambda t: t['containers'][0].update(env=[{'name': 'MODEL', 'secretRef': 'sensitive'}]),
                     lambda t: t['containers'][0].update(env=[{'name': 'MODEL', 'value': 'https://x?sig=secret'}]),
                     lambda t: t['containers'][0].update(env=[{'name': 'TRANSCRIPTION_MANIFEST_NAME', 'value': 'override'}]),
                     lambda t: t['containers'][0]['env'].append(t['containers'][0]['env'][0])]
        for mutate in mutations:
            value = copy.deepcopy(TEMPLATE); mutate(value)
            with self.assertRaises(ValueError):
                validate_template(json.dumps(value), 'transcription', 'sha256:' + 'a' * 64)
        for raw in ('{"containers":[],"containers":[]}', ' ' * 65537, 'NaN'):
            with self.assertRaises(ValueError): validate_template(raw, 'transcription', 'sha256:' + 'a' * 64)

    def test_reviewed_arm_empty_defaults_are_semantic_not_raw_equality(self):
        desired = copy.deepcopy(TEMPLATE); desired['containers'][0]['args'] = []
        actual = copy.deepcopy(TEMPLATE); actual['initContainers'] = None; actual['volumes'] = None
        actual['containers'][0]['resources']['ephemeralStorage'] = ''
        untouched = copy.deepcopy(actual)
        self.assertNotEqual(actual, desired)
        self.assertEqual(normalize_template(actual), normalize_template(desired))
        self.assertEqual(actual, untouched)
        for empty in (None, []):
            varied = copy.deepcopy(actual); varied['initContainers'] = empty; varied['volumes'] = empty
            self.assertEqual(validate_template(json.dumps(varied), 'transcription', 'sha256:' + 'a' * 64), TEMPLATE)
        values = {**PINS, PREFIX + 'JOB_TEMPLATE_JSON': json.dumps(actual)}
        self.assertEqual(configuration(values, REVIEWED)[PREFIX + 'JOB_TEMPLATE_JSON'], configuration(PINS, REVIEWED)[PREFIX + 'JOB_TEMPLATE_JSON'])
        self.assertEqual(receipt_config(values), receipt_config(PINS))

    def test_normalization_rejects_unknown_or_nonempty_defaults(self):
        mutations = [lambda t: t.update(unknown=None), lambda t: t.update(volumes=[{}]), lambda t: t.update(volumes={}),
                     lambda t: t['containers'][0]['resources'].update(ephemeralStorage='1Gi'),
                     lambda t: t['containers'][0]['resources'].update(ephemeralStorage=None),
                     lambda t: t['containers'][0]['resources'].update(unknown=''),
                     lambda t: t['containers'][0].update(args=None), lambda t: t['containers'][0].update(probes=[])]
        for mutation in mutations:
            value = copy.deepcopy(TEMPLATE); mutation(value)
            with self.subTest(value=value), self.assertRaises(ValueError): normalize_template(value)
        meaningful = copy.deepcopy(TEMPLATE); meaningful['containers'][0]['args'] = ['--fixed']
        self.assertEqual(normalize_template(meaningful), meaningful)
        init = copy.deepcopy(TEMPLATE); init['initContainers'] = [dict(copy.deepcopy(TEMPLATE['containers'][0]), name='init')]
        self.assertEqual(normalize_template(init), init)

    def test_python_and_node_normalization_agree(self):
        variants = []
        for volumes in (None, [], [{}], {}, 'bad'):
            for init in (None, []):
                value = copy.deepcopy(TEMPLATE); value.update(volumes=volumes, initContainers=init)
                value['containers'][0]['args'] = []; value['containers'][0]['resources']['ephemeralStorage'] = ''
                variants.append(value)
        for ephemeral in (None, '1Gi', 0, [], ''):
            value = copy.deepcopy(TEMPLATE); value['containers'][0]['resources']['ephemeralStorage'] = ephemeral; variants.append(value)
        for scalar in (True, 1, 'invalid', [], None):
            value = copy.deepcopy(TEMPLATE); value['containers'][0]['resources'] = scalar; variants.append(value)
            value = copy.deepcopy(TEMPLATE); value['containers'][0] = scalar; variants.append(value)
        variants.extend((True, 1, 'invalid', [], None))
        repo = Path(__file__).resolve().parents[2]
        module_url = (repo / 'services/control-plane/src/audio-transcription-job-transport.mjs').as_uri()
        code = 'import {normalizeTranscriptionJobTemplate as n} from ' + json.dumps(module_url) + ';let s="";for await(const c of process.stdin)s+=c;console.log(JSON.stringify(JSON.parse(s).map(x=>{try{return {ok:true,value:n(x)}}catch{return {ok:false}}})));'
        result = subprocess.run(['node', '--input-type=module', '-e', code], input=json.dumps(variants), capture_output=True, text=True, check=True, timeout=10)
        expected = []
        for value in variants:
            try: expected.append({'ok': True, 'value': normalize_template(value)})
            except ValueError: expected.append({'ok': False})
        self.assertEqual(json.loads(result.stdout), expected)

    def test_execution_only_extension_preserves_raw_submitted_and_normalized_hashes(self):
        # Sanitized ds5 shape reproduction, not the exact retained ARM bytes or
        # live execution attestation. Hash original wire bytes before parsing.
        submitted = copy.deepcopy(TEMPLATE); submitted['containers'][0]['resources']['cpu'] = 8
        actual = copy.deepcopy(submitted); actual['initContainers'] = []
        actual['containers'][0].update(imageType='ContainerImage')
        actual['containers'][0]['resources'].update(cpu=8.0, ephemeralStorage='')
        untouched = copy.deepcopy(actual)
        raw = json.dumps({'properties': {'template': actual}}).encode()
        digest = lambda value: hashlib.sha256(value).hexdigest()
        raw_hash = digest(raw); submitted_hash = digest(canonical(submitted).encode())
        normalized = normalize_execution_template(json.loads(raw)['properties']['template'])
        self.assertEqual(digest(canonical(normalized).encode()), submitted_hash)
        self.assertNotEqual(raw_hash, submitted_hash)
        self.assertNotEqual(digest(canonical(actual).encode()), submitted_hash)
        self.assertEqual(actual, untouched)
        self.assertIs(type(actual['containers'][0]['resources']['cpu']), float)
        self.assertIs(type(normalized['containers'][0]['resources']['cpu']), int)
        self.assertEqual(digest(raw), raw_hash)
        self.assertEqual(normalize_execution_template(normalized), normalized)

    def test_execution_image_type_never_relaxes_submitted_or_saved_template_validation(self):
        for location in ('containers', 'initContainers'):
            template = copy.deepcopy(TEMPLATE)
            if location == 'initContainers':
                template[location] = [dict(copy.deepcopy(TEMPLATE['containers'][0]), name='init')]
            template[location][0]['imageType'] = 'ContainerImage'
            self.assertNotIn('imageType', normalize_execution_template(template)[location][0])
            with self.assertRaises(ValueError): normalize_template(template)
            with self.assertRaises(ValueError): validate_template(json.dumps(template), 'transcription', 'sha256:' + 'a' * 64)
            values = {**PINS, PREFIX + 'JOB_TEMPLATE_JSON': json.dumps(template)}
            reviewed = {'schemaVersion': 1, 'configuration': {k: v for k, v in values.items() if k != PREFIX + 'DISPATCH_ENABLED'}}
            with self.assertRaises(ValueError): configuration(values, REVIEWED)
            with self.assertRaises(ValueError): configuration(PINS, reviewed)
            with self.assertRaises(ValueError): receipt_config(values)

    def test_execution_image_type_exact_value_and_location_only(self):
        for location in ('containers', 'initContainers'):
            for value in ('', 'containerimage', 'ContainerImage ', 'ContainerImage\n', 'Image', 'Artifact', None, False, True, 0, 1, [], {}, ['ContainerImage']):
                template = copy.deepcopy(TEMPLATE)
                if location == 'initContainers': template[location] = [dict(copy.deepcopy(TEMPLATE['containers'][0]), name='init')]
                template[location][0]['imageType'] = value
                with self.subTest(location=location, value=value), self.assertRaises(ValueError): normalize_execution_template(template)
        for mutate in (lambda t: t.update(imageType='ContainerImage'),
                       lambda t: t['containers'][0]['resources'].update(imageType='ContainerImage'),
                       lambda t: t['containers'][0].update(imageType='ContainerImage', unknown=None)):
            template = copy.deepcopy(TEMPLATE); mutate(template)
            with self.assertRaises(ValueError): normalize_execution_template(template)

    def test_cpu_numeric_equivalence_without_boolean_string_or_fractional_rounding(self):
        for normalize in (normalize_template, normalize_execution_template):
            for value in (True, False, '8', '8.0', None, [], {}, float('nan'), float('inf'), float('-inf'), 10 ** 400, -(10 ** 400)):
                template = copy.deepcopy(TEMPLATE); template['containers'][0]['resources']['cpu'] = value
                with self.subTest(normalize=normalize.__name__, value=value), self.assertRaises(ValueError): normalize(template)
            for value in (0.5, 8, 8.0, 8.125, 8.000000000000002):
                template = copy.deepcopy(TEMPLATE); template['containers'][0]['resources']['cpu'] = value
                self.assertEqual(normalize(template)['containers'][0]['resources']['cpu'], value)
            integer = copy.deepcopy(TEMPLATE); integer['containers'][0]['resources']['cpu'] = 8
            fraction = copy.deepcopy(TEMPLATE); fraction['containers'][0]['resources']['cpu'] = 8.000000000000002
            self.assertNotEqual(canonical(normalize(integer)), canonical(normalize(fraction)))
        integral = copy.deepcopy(TEMPLATE); integral['containers'][0]['resources']['cpu'] = 4.0
        values = {**PINS, PREFIX + 'JOB_TEMPLATE_JSON': json.dumps(integral)}
        self.assertEqual(configuration(values, REVIEWED), configuration(PINS, REVIEWED))
        self.assertEqual(receipt_config(values), receipt_config(PINS))
        integral['containers'][0]['resources']['cpu'] = 4.000000000000001
        with self.assertRaises(ValueError): configuration({**PINS, PREFIX + 'JOB_TEMPLATE_JSON': json.dumps(integral)}, REVIEWED)

    def test_python_and_node_execution_normalization_and_binding_agree(self):
        submitted = copy.deepcopy(TEMPLATE); submitted['containers'][0]['resources']['cpu'] = 8
        variants = [copy.deepcopy(submitted)]
        for volumes in (None, [], [{}], {}, 'bad'):
            for init in (None, []):
                value = copy.deepcopy(submitted); value.update(volumes=volumes, initContainers=init)
                value['containers'][0].update(imageType='ContainerImage', args=[])
                value['containers'][0]['resources'].update(cpu=8.0, ephemeralStorage=''); variants.append(value)
        for location in ('containers', 'initContainers'):
            for image_type in ('ContainerImage', '', 'containerimage', 'ContainerImage ', 'ContainerImage\n', 'Artifact', None, True, False, 8, [], {}, ['ContainerImage']):
                value = copy.deepcopy(submitted)
                if location == 'initContainers': value[location] = [dict(copy.deepcopy(submitted['containers'][0]), name='init')]
                value[location][0]['imageType'] = image_type; variants.append(value)
        for cpu in (8, 8.0, 0.5, 8.125, 8.000000000000002, True, False, '8', '8.0', None, [], {}, 10 ** 400, -(10 ** 400)):
            value = copy.deepcopy(submitted); value['containers'][0]['resources']['cpu'] = cpu; variants.append(value)
        for mutate in (lambda t: t.update(imageType='ContainerImage'), lambda t: t.update(unknown=None),
                       lambda t: t['containers'][0].update(imageType='ContainerImage', unknown=None),
                       lambda t: t['containers'][0]['resources'].update(imageType='ContainerImage'),
                       lambda t: t['containers'][0]['resources'].update(ephemeralStorage='1Gi'),
                       lambda t: t['containers'][0]['resources'].update(memory='16Gi'),
                       lambda t: t['containers'][0].update(command=['/other']),
                       lambda t: t['containers'][0].update(args=['--other']),
                       lambda t: t['containers'][0].update(image='fixture.invalid/author@sha256:' + 'b' * 64),
                       lambda t: t['containers'][0].update(name='other'),
                       lambda t: t['containers'][0]['env'][0].update(value='false'),
                       lambda t: t['containers'][0]['env'].append({'name': 'OTHER', 'value': 'one'}),
                       lambda t: t['containers'][0]['resources'].pop('cpu')):
            value = copy.deepcopy(submitted); mutate(value); variants.append(value)
        variants.extend((True, 1, 'invalid', [], None))
        repo = Path(__file__).resolve().parents[2]
        module_url = (repo / 'services/control-plane/src/audio-transcription-job-transport.mjs').as_uri()
        domain_url = (repo / 'services/control-plane/src/domain.mjs').as_uri()
        code = 'import {normalizeTranscriptionJobTemplate as job,normalizeTranscriptionExecutionTemplate as execution} from ' + json.dumps(module_url) + ';'
        code += 'import {stableJson,sha256Hex} from ' + json.dumps(domain_url) + ';'
        code += 'let s="";for await(const c of process.stdin)s+=c;const {submitted,variants}=JSON.parse(s);'
        code += 'console.log(JSON.stringify(variants.map(value=>[job,execution].map(n=>{try{const normalized=n(value),canonical=stableJson(normalized);return {ok:true,canonical,sha256:sha256Hex(canonical),matches:canonical===stableJson(job(submitted))}}catch{return {ok:false}}}))));'
        result = subprocess.run(['node', '--input-type=module', '-e', code], input=json.dumps({'submitted': submitted, 'variants': variants}), capture_output=True, text=True, check=True, timeout=10)
        expected = []
        for value in variants:
            row = []
            for normalize in (normalize_template, normalize_execution_template):
                try:
                    normalized = canonical(normalize(value))
                    row.append({'ok': True, 'canonical': normalized, 'sha256': hashlib.sha256(normalized.encode()).hexdigest(), 'matches': normalized == canonical(normalize_template(submitted))})
                except ValueError: row.append({'ok': False})
            expected.append(row)
        self.assertEqual(json.loads(result.stdout), expected)

    def test_manifest_roundtrips_json_with_existing_supervised_performer(self):
        env = {**ENV, **PINS, 'DEPLOY_MODE': 'update', 'CONTROL_TRANSCRIPTION_GATES_VERIFIED': 'true', PREFIX + 'DISPATCH_ENABLED': 'true',
               'CONTROL_PERFORMANCE_DISPATCH_ENABLED': 'true', 'CONTROL_PERFORMANCE_GATES_VERIFIED': 'true'}
        with patch.object(renderer, 'transcription_configuration', lambda e: configuration(e, REVIEWED)):
            app = renderer.render(env)
        self.assertEqual([c['name'] for c in app['properties']['template']['containers']], ['control-api', 'control-worker'])
        for container in app['properties']['template']['containers']:
            values = {e['name']: e['value'] for e in container['env']}
            self.assertEqual(values['CONTROL_PERFORMANCE_WORKER_MODE'], 'supervised_single_flight_v1')
            self.assertEqual(values[PREFIX + 'DISPATCH_ENABLED'], 'true')
            self.assertEqual(json.loads(values[PREFIX + 'JOB_TEMPLATE_JSON']), TEMPLATE)
            self.assertEqual(values[PREFIX + 'MODEL_SHA256'], MODEL_SHA)
            self.assertNotIn('CONTROL_TRANSCRIPTION_GATES_VERIFIED', values)

    def test_receipt_is_hashes_and_noncredential_pins_never_readiness(self):
        result = receipt_config(configuration(PINS, REVIEWED))
        self.assertEqual(result['jobResourceId'], JOB)
        self.assertEqual(len(result['jobTemplateSha256']), 64)
        text = json.dumps(result)
        for omitted in ('entrypoint.py', 'MODEL_OFFLINE', 'liveReady', 'readiness', 'token', 'managedIdentity'):
            self.assertNotIn(omitted, text)
        formatted = {**PINS, PREFIX + 'JOB_TEMPLATE_JSON': json.dumps(TEMPLATE, indent=4)}
        self.assertEqual(result, receipt_config(formatted))


class TranscriptionStateTests(unittest.TestCase):
    def setUp(self):
        self.app, self.revisions, self.wanted, self.replicas = fixture()
        self.state = clear_transcription_state()

    def verify(self):
        return guard.verify(self.app, self.revisions, self.replicas, self.state, self.wanted)

    def test_idle_absent_or_released_allows_disabled_release(self):
        self.verify()
        self.state['admission']['state'] = 'released'
        self.verify()

    def test_missing_owned_unknown_stale_or_wrong_store_blocks_all_releases(self):
        mutations = [lambda: setattr(self, 'state', None), lambda: self.state['admission'].update(state='owned'),
                     lambda: self.state['admission'].update(state='unknown'), lambda: self.state['admission'].pop('readVerified'),
                     lambda: self.state.update(storageAccount='other'), lambda: self.state.update(jobs=None),
                     lambda: self.state.update(observedAt=(datetime.now(timezone.utc)-timedelta(minutes=3)).isoformat()),
                     lambda: self.state.update(observedAt=(datetime.now(timezone.utc)+timedelta(minutes=3)).isoformat())]
        for mutate in mutations:
            self.setUp(); mutate()
            with self.assertRaises(ValueError): self.verify()

    def test_transcription_flag_no_longer_blocks_but_owned_admission_does(self):
        self.setUp()
        next(e for e in self.revisions[0]['properties']['template']['containers'][0]['env'] if e['name'] == PREFIX + 'DISPATCH_ENABLED')['value'] = 'true'
        self.verify()
        self.state['admission'] = {'state': 'owned', 'readVerified': True}
        with self.assertRaises(ValueError): self.verify()

    def test_stopped_cpu_cannot_hide_owned_detached_job(self):
        self.app['properties']['runningStatus'] = 'Stopped'
        self.replicas[self.revisions[0]['name']] = []
        self.state['admission']['state'] = 'owned'
        with self.assertRaises(ValueError): self.verify()

    def test_old_inactive_job_and_desired_job_both_need_history(self):
        old = with_pins(self.revisions[0]); old['name'] += '-old'; old['properties']['active'] = False
        self.revisions.append(old); self.replicas[old['name']] = []
        self.wanted = with_pins(self.wanted, {**PINS, PREFIX + 'JOB_RESOURCE_ID': JOB + '-new'})
        self.assertEqual(jobs_for(self.app, self.revisions, self.wanted), [JOB, JOB + '-new'])
        with self.assertRaises(ValueError): self.verify()
        self.state['jobs'] = {job: {'complete': True, 'executions': []} for job in (JOB, JOB + '-new')}
        self.verify()

    def test_nonterminal_unknown_malformed_or_truncated_execution_blocks_pin_change(self):
        self.app = with_pins(self.app)
        for status in ('Running', 'Pending', 'Processing', 'Unknown', None, ''):
            self.state['jobs'] = {JOB: {'complete': True, 'executions': [{'id': JOB + '/executions/unit', 'name': 'unit', 'status': status}]}}
            with self.subTest(status=status), self.assertRaises(ValueError): self.verify()
        self.state['jobs'][JOB] = {'complete': False, 'executions': []}
        with self.assertRaises(ValueError): self.verify()
        for status in ('Succeeded', 'Failed', 'Stopped'):
            self.state['jobs'][JOB] = {'complete': True, 'executions': [{'id': JOB + '/executions/unit', 'name': 'unit', 'status': status}]}
            self.verify()
        self.state['jobs'][JOB]['executions'][0]['id'] = JOB + '-other/executions/unit'
        with self.assertRaises(ValueError): self.verify()


class TranscriptionCollectorTests(unittest.TestCase):
    def test_collector_absence_twice_no_job_calls_or_mutations(self):
        app, revisions, wanted, _ = fixture()
        calls = []
        def runner(args, **kwargs):
            calls.append(args)
            self.assertEqual(args[:3], ['storage', 'blob', 'show']); self.assertTrue(kwargs['absent_blob']); return None
        result = collector.collect(app, revisions, wanted, runner)
        self.assertEqual(len(calls), 2)
        self.assertEqual(result['sharedGpuSlots'], {})
        self.assertEqual(result['admission']['state'], 'absent')
        self.assertTrue(all('login' in args and '--auth-mode' in args for args in calls))

    def test_collector_released_blob_is_etag_bound_and_owner_blocks(self):
        owner = None
        def runner(args, **kwargs):
            data = json.dumps({'schemaVersion': 1, 'transport': TRANSPORT, 'owner': owner}).encode()
            if args[2] == 'show': return {'properties': {'contentLength': len(data), 'etag': 'unit-etag'}}
            self.assertEqual(args[2], 'download'); self.assertIn('--if-match', args)
            Path(args[args.index('--file') + 1]).write_bytes(data)
        self.assertEqual(collector.read_admission(TARGET, runner)['state'], 'released')
        owner = {'requestId': 'unresolved'}
        with self.assertRaises(ValueError): collector.read_admission(TARGET, runner)

    def test_collector_denied_read_never_means_absent(self):
        for stderr in (b'AuthorizationFailed', b'network timeout', b'ContainerNotFound', b'BlobNotFound without service code', b'ERROR: (AuthorizationFailed) detail mentions (BlobNotFound)'):
            with patch.object(subprocess, 'run', return_value=subprocess.CompletedProcess([], 1, b'', stderr)):
                with self.assertRaises(ValueError): collector.az(['storage', 'blob', 'show'], absent_blob=True)
        for stderr in (b'ERROR: (BlobNotFound) absent', b'ERROR: The specified blob does not exist.\nRequestId:unit\nErrorCode:BlobNotFound\n'):
            with patch.object(subprocess, 'run', return_value=subprocess.CompletedProcess([], 3, b'', stderr)):
                self.assertIsNone(collector.az(['storage', 'blob', 'show'], absent_blob=True))

    def test_paging_is_complete_exact_scope_and_terminal_only(self):
        calls = []
        def runner(args):
            calls.append(args)
            return {'value': [{'name': 'unit' + str(len(calls)), 'id': JOB + '/executions/unit' + str(len(calls)), 'properties': {'status': 'Succeeded'}}],
                    'nextLink': ('https://management.azure.com' + JOB + '/executions?api-version=2025-07-01&$skiptoken=next') if len(calls) == 1 else None}
        result = collector.read_executions(JOB, runner)
        self.assertTrue(result['complete']); self.assertEqual(len(result['executions']), 2)
        for link in ('https://attacker.invalid' + JOB + '/executions?api-version=2025-07-01', 'https://management.azure.com' + JOB + '-other/executions?api-version=2025-07-01'):
            with self.assertRaises(ValueError): collector.read_executions(JOB, lambda _: {'value': [], 'nextLink': link})
        with self.assertRaises(ValueError):
            collector.read_executions(JOB, lambda _: {'value': [{'name': 'unit', 'id': JOB + '/executions/unit', 'properties': {'status': 'Running'}}]})

    def test_admission_change_between_reads_blocks(self):
        app, revisions, wanted, _ = fixture()
        with patch.object(collector, 'read_admission', side_effect=[{'state': 'absent', 'readVerified': True}, {'state': 'released', 'readVerified': True, 'etag': 'new'}]):
            with self.assertRaises(ValueError): collector.collect(app, revisions, wanted)


if __name__ == '__main__': unittest.main()


class SharedGpuSlotReadTests(unittest.TestCase):
    def test_reads_only_the_exact_reconstruction_lock_and_reports_owner(self):
        import json as _json
        resource = '/subscriptions/<SUBSCRIPTION_ID>/resourceGroups/<resource-group>/providers/Microsoft.App/jobs/sr-waveform-probe-t4'
        env = {'CONTROL_WAVEFORM_RUNTIME_JSON': _json.dumps({'jobResourceId': resource})}
        target = {'CONTROL_STORAGE_ACCOUNT': '<storage-account>', 'CONTROL_STORAGE_CONTAINER': 'service-road-assets'}
        expected = 'gpu-job-slots/v1/2ae826914fbfec29d0d44ffed732ad0178fabe8ef462d364f881755ebe798e9f/admission.json'
        for owner, state in ((None, 'free'), ({'lane': 'waveform'}, 'owned')):
            calls = []
            def runner(args, **kwargs):
                calls.append(args)
                self.assertNotIn('list', args)
                self.assertEqual(args[args.index('--name') + 1], expected)
                if args[2] == 'show': return {'properties': {}}
                Path(args[args.index('--file') + 1]).write_text(_json.dumps({'schemaVersion': 1, 'owner': owner}))
            self.assertEqual(collector.read_shared_gpu_slots(target, runner, env), {expected: state})
        self.assertEqual(collector.read_shared_gpu_slots(target, lambda *a, **k: None, env), {expected: 'free'})
