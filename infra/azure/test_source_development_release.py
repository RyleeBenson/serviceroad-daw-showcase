"""Synthetic offline source-audition release checks. Never proof of live audio."""
import copy
import hashlib
import json
from pathlib import Path
import unittest

from source_development_release import ENABLED, RUNTIME, RUNTIME_FILE, GATES, FIELDS, POLICY, REQUIRED, configuration, wire, verify, validate_runtime
from aggregate_stage_budget_release import configuration as budget_configuration, verify as verify_budget
from test_execution_boundary import ENV, app_renderer, patch_renderer, fixture, readback, update_guard, clear_transcription_state


def sha(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True, separators=(',', ':')).encode()).hexdigest()


def synthetic():
    """Fictional pins exercise the real pure parsers; not deployable evidence."""
    digest, other = 'a' * 64, 'b' * 64
    uuid = '11111111-1111-4111-8111-111111111111'
    resource = '/subscriptions/' + uuid + '/resourceGroups/synthetic/providers/Microsoft.App/jobs/sr-waveform-probe-t4'
    old_image = 'srdawcpua4211249wus3.azurecr.io/service-road-waveform-yue2@sha256:81a9d571cc0de34366f9d7c2afc247d8b3d6fcbab765c69edbfe89c2d9f1c2a3'
    image = 'srdawcpua4211249wus3.azurecr.io/source-development@sha256:' + digest
    base = {'containers': [{'name': 'waveform', 'image': old_image, 'command': ['python3', '/opt/waveform/runner.py'], 'resources': {'cpu': 4, 'memory': '28Gi'}, 'env': []}]}
    execution = copy.deepcopy(base)
    container = execution['containers'][0]
    container.update(image=image, command=['python3', '/opt/source-development/transport/new_operation_host.py'])
    env = {'WAVEFORM_IMAGE_DIGEST': image, 'WAVEFORM_RUN_TIMEOUT': '2400', 'WAVEFORM_MODELS': '/opt/waveform/models', 'WAVEFORM_ACCEPTED_RUNNER': '/opt/waveform/runner.py', 'WAVEFORM_WORK_ROOT': '/tmp/synthetic-source', 'WAVEFORM_CLIENT_ID': uuid, 'WAVEFORM_STORAGE_ACCOUNT': 'syntheticstorage', 'WAVEFORM_CONTAINER': 'synthetic-container'}
    container['env'] = [{'name': key, 'value': env[key]} for key in sorted(env)]
    binding = {'imageDigest': image, 'engineSha256': digest, 'semanticEngineSha256': other, 'templateSha256': sha(execution), 'hostManifestSha256': other, 'nativeSourceCommit': '5e37b55d69b05ea6bb6518f31f22e2f2b61d6b8f', 'deadlineSeconds': 2400, 'threads': 6, 'device': 'cuda', 'attention': 'eager', 'narSteps': 32}
    review = {'stage': 'artifact_reviewed', 'operation': 'source_developed_recording', 'runtimeBinding': copy.deepcopy(binding), 'runtimeQualified': False, 'ownerAccepted': False}
    job = {'id': resource, 'identity': {'type': 'UserAssigned', 'userAssignedIdentities': {uuid: {'clientId': uuid}}}, 'configuration': {'triggerType': 'Manual', 'replicaRetryLimit': 0, 'replicaTimeout': 2700, 'manualTriggerConfig': {'parallelism': 1, 'replicaCompletionCount': 1}}, 'template': copy.deepcopy(base)}
    runtime = {'protocol': 'service-road-yue2-source-developed-v1', 'executionMode': 'private_audition_candidate', 'artifactReviewed': True, 'qualified': False, 'qualification': {'stage': 'artifact_reviewed', 'operation': 'source_developed_recording'}, 'runtimeBinding': binding, 'jobResourceId': resource, 'workRoot': '/tmp/synthetic-source', 'ffmpegPath': '/usr/bin/ffmpeg', 'hardJobTimeoutSeconds': 2700, 'baseJobTemplate': base, 'jobTemplate': execution, 'artifactReview': review, 'artifactReviewSha256': sha(review), 'reviewedJob': job, 'sharedJobReadbackSha256': sha(job), 'baseJobTemplateSha256': sha(base)}
    route = {key: copy.deepcopy(runtime[key]) for key in ('protocol', 'jobResourceId', 'runtimeBinding', 'baseJobTemplateSha256', 'sharedJobReadbackSha256', 'hardJobTimeoutSeconds', 'artifactReviewSha256')}
    route.update(operation='source_developed_recording', admissionMode='private_audition_candidate', sourceIdentitiesSha256=digest, retentionSeconds=300, allocationTailAllowanceSeconds=900, allocationTailAccepted=True, rawNanoUsdPerReplicaSecond=433000, headroomBasisPoints=2000, reservationNanoUsd=1870560000, rateEvidenceSha256=digest)
    slot = 4939200000
    policy = {'schemaVersion': 3, 'taskId': uuid, 'authorizationEvidenceSha256': digest, 'ceilingNanoUsd': 100000000000, 'expiresAt': None, 'authorizationMode': 'task_completion', 'requestBinding': {'songId': uuid, 'requestSha256': digest, 'ownerSubjectSha256': other}, 'fixedCarry': {'nanoUsd': 1000000000, 'evidenceSha256': digest, 'coveredThrough': '2026-10-25T05:00:00Z'}, 'sourceListener': {'policySha256': digest, 'ceilingNanoUsd': 3 * slot, 'sourceSlots': 1, 'outputSlots': 2, 'reservationNanoUsd': slot, 'priorSettledNanoUsd': 0}, 'primaryTranscription': {'sourceIdentitySha256': digest, 'evidenceSha256': digest, 'includedInFixedCarry': True}, 'composerRateCard': None, 'renderer': None, 'sourceDevelopment': route, 'standingCostAccrual': {'from': '2026-10-25T05:00:00Z', 'upperNanoUsdPerSecond': 1, 'inFlightAllowanceSeconds': 3600, 'evidenceSha256': digest}}
    return runtime, policy


def release_env(runtime=None, policy=None):
    if runtime is None or policy is None:
        runtime, policy = synthetic()
    return {**ENV, 'DEPLOY_MODE': 'update', ENABLED: 'true', GATES: 'true', RUNTIME: json.dumps(runtime), REQUIRED: 'true', POLICY: json.dumps(policy)}


class SourceDevelopmentReleaseTests(unittest.TestCase):
    def test_default_off_retains_commands_resources_and_all_existing_runtime_lanes(self):
        wanted = app_renderer.render(ENV)
        containers = wanted['properties']['template']['containers']
        self.assertFalse(verify(wanted['properties']['template']))
        self.assertEqual([c['command'] for c in containers], [['node', 'src/api.mjs'], ['node', 'src/worker.mjs']])
        for container in containers:
            env = {e['name']: e['value'] for e in container['env']}
            self.assertEqual(env[ENABLED], 'false')
            self.assertEqual(env[RUNTIME], '')
            self.assertEqual(env['CONTROL_WAVEFORM_ENABLED'], 'false')
            self.assertEqual(env['CONTROL_CONTINUATION_ENABLED'], 'false')
            self.assertEqual(container['resources'], {'cpu': 1, 'memory': '2Gi'})
        readback.verify_containers(copy.deepcopy(containers), containers)

    def test_enabled_render_and_patch_preserve_exact_runtime_and_budget_bytes(self):
        env = release_env()
        wanted = app_renderer.render(env)
        app, revisions, _, replicas = fixture()
        patch = patch_renderer.render(app, wanted)
        self.assertEqual(patch['properties']['template'], wanted['properties']['template'])
        template = patch['properties']['template']
        self.assertTrue(verify(template))
        self.assertTrue(verify_budget(template))
        for container in template['containers']:
            actual = {entry['name']: entry['value'] for entry in container['env']}
            self.assertEqual(actual[RUNTIME], env[RUNTIME])
            self.assertEqual(actual[POLICY], env[POLICY])
            self.assertFalse(json.loads(actual[RUNTIME])['qualified'])
            self.assertFalse(json.loads(actual[RUNTIME])['artifactReview']['ownerAccepted'])
            self.assertEqual(json.loads(actual[POLICY])['ceilingNanoUsd'], 100000000000)
        readback.verify_containers(copy.deepcopy(template['containers']), template['containers'])
        app['properties']['template'] = copy.deepcopy(template)
        revisions[0]['properties']['template'] = copy.deepcopy(template)
        self.assertEqual(readback.verify(app, revisions, wanted, replicas), revisions[0]['name'])

    def test_enablement_requires_update_review_gates_runtime_and_required_budget(self):
        for key, value in ((ENABLED, 'yes'), ('DEPLOY_MODE', 'bootstrap'), (GATES, 'false'), (RUNTIME, ''), (REQUIRED, 'false'), (POLICY, '')):
            env = release_env(); env[key] = value
            with self.subTest(key=key), self.assertRaises(ValueError):
                configuration(env)

    def test_no_file_or_ambiguous_inline_file_configuration(self):
        for env in ({RUNTIME_FILE: '/tmp/unmounted.json'}, {**release_env(), RUNTIME_FILE: '/tmp/unmounted.json'}):
            with self.assertRaises(ValueError): configuration(env)

    def test_actual_startup_validator_rejects_false_qualification_and_changed_pins(self):
        for mutate in (lambda r: r.update(qualified=True), lambda r: r.update(executionMode='qualified'), lambda r: r['artifactReview'].update(ownerAccepted=True), lambda r: r['runtimeBinding'].update(engineSha256='c' * 64), lambda r: r['jobTemplate']['containers'][0]['resources'].update(cpu=8)):
            runtime, policy = synthetic(); mutate(runtime)
            with self.assertRaises(ValueError): configuration(release_env(runtime, policy))

    def test_runtime_policy_route_mismatch_is_rejected_by_both_release_helpers(self):
        for key, value in (('jobResourceId', '/subscriptions/<SUBSCRIPTION_ID>/resourceGroups/other/providers/Microsoft.App/jobs/sr-waveform-probe-t4'), ('baseJobTemplateSha256', 'c' * 64), ('sharedJobReadbackSha256', 'c' * 64), ('artifactReviewSha256', 'c' * 64)):
            runtime, policy = synthetic(); policy['sourceDevelopment'][key] = value
            env = release_env(runtime, policy)
            with self.subTest(key=key):
                with self.assertRaises(ValueError): configuration(env)
                with self.assertRaises(ValueError): budget_configuration(env)

    def test_v2_not_inherited_and_v3_requires_runtime_even_when_admission_is_off(self):
        runtime, policy = synthetic(); policy['schemaVersion'] = 2; del policy['sourceDevelopment']
        with self.assertRaises(ValueError): configuration(release_env(runtime, policy))
        env = release_env(); env[ENABLED] = 'false'; env[RUNTIME] = ''
        with self.assertRaises(ValueError): budget_configuration(env)

    def test_runtime_json_is_strict_bounded_and_not_a_secret_reference(self):
        for raw in ('[]', '{"qualified":false,"qualified":true}', '{"n":NaN}', ' ' * (256 * 1024 + 1)):
            with self.assertRaises(ValueError): validate_runtime(raw)
        template = app_renderer.render(ENV)['properties']['template']
        next(e for e in template['containers'][0]['env'] if e['name'] == RUNTIME)['secretRef'] = 'unexpected'
        with self.assertRaises(ValueError): verify(template)

    def test_readback_rejects_mismatch_duplicates_absent_fields_and_file_settings(self):
        template = app_renderer.render(release_env())['properties']['template']
        for mutate in (lambda t: t['containers'][0]['env'].append({'name': ENABLED, 'value': 'true'}), lambda t: next(e for e in t['containers'][0]['env'] if e['name'] == ENABLED).update(value='false'), lambda t: t['containers'][0]['env'].remove(next(e for e in t['containers'][0]['env'] if e['name'] == RUNTIME)), lambda t: t['containers'][0]['env'].append({'name': RUNTIME_FILE, 'value': '/tmp/runtime.json'}), lambda t: next(e for e in t['containers'][1]['env'] if e['name'] == REQUIRED).update(value='false')):
            changed = copy.deepcopy(template); mutate(changed)
            with self.assertRaises(ValueError): verify(changed)

    def test_enabled_source_development_may_update_when_gpu_is_idle(self):
        app, revisions, _, replicas = fixture()
        next(e for e in revisions[0]['properties']['template']['containers'][0]['env'] if e['name'] == ENABLED)['value'] = 'true'
        update_guard.verify(app, revisions, replicas, clear_transcription_state())

    def test_wire_and_history_do_not_create_another_worker(self):
        self.assertFalse(verify({'containers': [{'name': 'control-api'}, {'name': 'control-worker'}]}))
        for containers in ([{'name': 'control-api'}], [{'name': 'control-api'}, {'name': 'control-worker'}, {'name': 'source-worker'}]):
            with self.assertRaises(ValueError): wire({'containers': containers}, configuration({}))

    def test_workflow_forwards_exact_default_off_reviewed_inline_settings(self):
        text = (Path(__file__).resolve().parents[2] / '.github/workflows/deploy-azure.yml').read_text()
        for field in (ENABLED, GATES):
            self.assertIn(field + ": ${{ vars." + field + " || 'false' }}", text)
        self.assertIn(RUNTIME + ': ${{ vars.' + RUNTIME + ' }}', text)
        self.assertNotIn(RUNTIME_FILE + ':', text)


if __name__ == '__main__':
    unittest.main()
