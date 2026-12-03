"""Offline deployment gates only. These tests never qualify a live worker."""
import copy
from pathlib import Path
import unittest

from arrangement_release import FIELD, configuration, verify
from test_execution_boundary import ENV, app_renderer, fixture, readback, update_guard, clear_transcription_state


def enabled_env():
    return dict(ENV, DEPLOY_MODE='update', CONTROL_ARRANGEMENT_RENDER_ENABLED='true', CONTROL_ARRANGEMENT_RENDER_GATES_VERIFIED='true')


def put(template, name, value):
    container = next(c for c in template['containers'] if c['name'] == name)
    next(e for e in container['env'] if e['name'] == FIELD)['value'] = value


class ArrangementReleaseTests(unittest.TestCase):
    def test_default_disabled_is_explicit_in_both_existing_containers(self):
        manifest = app_renderer.render(ENV)
        self.assertFalse(verify(manifest['properties']['template']))
        self.assertEqual(configuration({}), {FIELD: 'false'})

    def test_exact_boolean_update_and_deliberate_gate_required(self):
        for value in ('', 'TRUE', '1', ' true', 'true ', True, None):
            with self.subTest(value=value), self.assertRaises(ValueError):
                app_renderer.render(dict(enabled_env(), CONTROL_ARRANGEMENT_RENDER_ENABLED=value))
        for mode in ('bootstrap', 'qualify-oidc', '', None):
            with self.subTest(mode=mode), self.assertRaises(ValueError):
                app_renderer.render(dict(enabled_env(), DEPLOY_MODE=mode))
        for gate in ('false', '', 'TRUE', '1', True, None):
            with self.subTest(gate=gate), self.assertRaises(ValueError):
                app_renderer.render(dict(enabled_env(), CONTROL_ARRANGEMENT_RENDER_GATES_VERIFIED=gate))

    def test_enabled_cpu_profile_does_not_enable_any_provider_family(self):
        template = app_renderer.render(enabled_env())['properties']['template']
        self.assertTrue(verify(template))
        self.assertEqual(len(template['containers']), 2)
        for container in template['containers']:
            values = {e['name']: e['value'] for e in container['env']}
            self.assertEqual(values[FIELD], 'true')
            for field in ('CONTROL_PROVIDER_DISPATCH_ENABLED', 'CONTROL_COMPOSER_DISPATCH_ENABLED', 'CONTROL_PERFORMANCE_DISPATCH_ENABLED', 'CONTROL_TRANSCRIPTION_DISPATCH_ENABLED', 'CONTROL_AUDIO_PERCEPTION_ENABLED', 'CONTROL_WAVEFORM_ENABLED'):
                self.assertEqual(values[field], 'false', field)
            self.assertNotIn('CONTROL_ARRANGEMENT_RENDER_GATES_VERIFIED', values)

    def test_sampled_worker_cannot_dispatch_arrangement_jobs(self):
        env = dict(enabled_env(), CONTROL_PERFORMANCE_DISPATCH_ENABLED='true', CONTROL_PERFORMANCE_GATES_VERIFIED='true')
        template = app_renderer.render(env)['properties']['template']
        self.assertTrue(verify(template))
        sampled = next(c for c in template['containers'] if c['name'] == 'sampled-worker')
        self.assertEqual(next(e['value'] for e in sampled['env'] if e['name'] == FIELD), 'false')
        put(template, 'sampled-worker', 'true')
        with self.assertRaisesRegex(ValueError, 'sampled worker'): verify(template)

    def test_missing_duplicate_disagreeing_or_workerless_profiles_fail_readback(self):
        original = app_renderer.render(enabled_env())['properties']['template']
        for case in ('api-off', 'worker-off', 'missing', 'duplicate', 'no-worker'):
            with self.subTest(case=case):
                template = copy.deepcopy(original)
                if case == 'api-off': put(template, 'control-api', 'false')
                elif case == 'worker-off': put(template, 'control-worker', 'false')
                elif case == 'missing': template['containers'][1]['env'] = [e for e in template['containers'][1]['env'] if e['name'] != FIELD]
                elif case == 'duplicate': template['containers'][1]['env'].append({'name': FIELD, 'value': 'true'})
                else: template['containers'].pop()
                with self.assertRaises(ValueError): verify(template)
                with self.assertRaises(ValueError): readback.verify_containers(template['containers'], original['containers'])

    def test_exact_config_readback_rejects_both_flags_disabled(self):
        expected = app_renderer.render(enabled_env())['properties']['template']['containers']
        actual = copy.deepcopy(expected)
        for container in actual:
            next(e for e in container['env'] if e['name'] == FIELD)['value'] = 'false'
        with self.assertRaisesRegex(ValueError, 'configuration'): readback.verify_containers(actual, expected)

    def test_active_enabled_old_revision_can_be_replaced_when_gpu_is_idle(self):
        for name in ('control-api', 'control-worker'):
            app, revisions, wanted, replicas = fixture()
            put(revisions[0]['properties']['template'], name, 'true')
            update_guard.verify(app, revisions, replicas, clear_transcription_state())

    def test_stopped_app_requires_zero_replicas_before_enabled_old_code_can_update(self):
        app, revisions, wanted, replicas = fixture()
        app['properties']['runningStatus'] = 'Stopped'
        put(revisions[0]['properties']['template'], 'control-worker', 'true')
        with self.assertRaisesRegex(ValueError, 'remaining revision replicas'):
            update_guard.verify(app, revisions, replicas, clear_transcription_state())
        replicas = {name: [] for name in replicas}
        update_guard.verify(app, revisions, replicas, clear_transcription_state())

    def test_dispatch_inputs_are_explicit_per_run_and_default_disabled(self):
        workflow = (Path(__file__).parents[2] / '.github/workflows/deploy-azure.yml').read_text()
        for field in ('arrangement_render_enabled', 'arrangement_render_gates_verified'):
            self.assertRegex(workflow, field + r':\n        description: [^\n]+\n        type: boolean\n        default: false')
        self.assertIn("CONTROL_ARRANGEMENT_RENDER_ENABLED: ${{ inputs.arrangement_render_enabled && 'true' || 'false' }}", workflow)
        self.assertIn("CONTROL_ARRANGEMENT_RENDER_GATES_VERIFIED: ${{ inputs.arrangement_render_gates_verified && 'true' || 'false' }}", workflow)
        self.assertNotIn('vars.CONTROL_ARRANGEMENT_RENDER', workflow)


if __name__ == '__main__':
    unittest.main()
