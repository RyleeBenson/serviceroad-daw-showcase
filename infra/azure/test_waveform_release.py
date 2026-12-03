import copy
import json
from pathlib import Path
import unittest
from waveform_release import configuration, wire


class WaveformReleaseTests(unittest.TestCase):
    def test_release_workflow_forwards_reviewed_runtime_and_default_off_flags(self):
        workflow = (Path(__file__).resolve().parents[2] / '.github/workflows/deploy-azure.yml').read_text()
        for name in ('CONTROL_WAVEFORM_ENABLED', 'CONTROL_WAVEFORM_COORDINATOR_ENABLED', 'CONTROL_WAVEFORM_GATES_VERIFIED'):
            self.assertIn(name + ": ${{ vars." + name + " || 'false' }}", workflow)
        self.assertIn('CONTROL_WAVEFORM_RUNTIME_JSON: ${{ vars.CONTROL_WAVEFORM_RUNTIME_JSON }}', workflow)
        self.assertIn('CONTROL_WAVEFORM_BUDGET_POLICY_JSON: ${{ vars.CONTROL_WAVEFORM_BUDGET_POLICY_JSON }}', workflow)

    def runtime(self):
        return {'qualified': True, 'imageDigest': 'sha256:' + 'a' * 64, 'engineSha256': 'b' * 64, 'runnerSha256': 'c' * 64,
                'jobResourceId': '/subscriptions/<SUBSCRIPTION_ID>/resourceGroups/private/providers/Microsoft.App/jobs/waveform', 'jobTemplate': {'containers': []}}

    def test_default_off_never_adds_containers_or_changes_commands(self):
        template = {'containers': [{'name': 'control-api', 'command': ['node', 'src/api.mjs']}, {'name': 'control-worker', 'command': ['node', 'src/worker.mjs']}]}
        original = copy.deepcopy(template)
        wire(template, configuration({}))
        self.assertEqual(len(template['containers']), 2)
        for current, prior in zip(template['containers'], original['containers']):
            self.assertEqual(current['command'], prior['command'])
            self.assertEqual(next(x['value'] for x in current['env'] if x['name'] == 'CONTROL_WAVEFORM_COORDINATOR_ENABLED'), 'false')
            self.assertEqual(next(x['value'] for x in current['env'] if x['name'] == 'CONTROL_WAVEFORM_BUDGET_POLICY_JSON'), '')

    def test_requires_coordinator_and_verified_qualified_runtime(self):
        for env in ({'CONTROL_WAVEFORM_ENABLED': 'true'}, {'CONTROL_WAVEFORM_COORDINATOR_ENABLED': 'true'}, {'CONTROL_WAVEFORM_COORDINATOR_ENABLED': 'true', 'CONTROL_WAVEFORM_GATES_VERIFIED': 'true', 'CONTROL_WAVEFORM_RUNTIME_JSON': '{}'}):
            with self.assertRaises(ValueError):
                configuration(env)

    def test_only_existing_control_worker_launches_coordinator(self):
        # A synthetic envelope tests byte-preserving wiring ONLY. It is not a
        # complete policy and the application's financial validator rejects it.
        budget = '{ "schemaVersion": "waveform-budget-policy-v1", "synthetic": true }'
        values = configuration({'CONTROL_WAVEFORM_ENABLED': 'true', 'CONTROL_WAVEFORM_COORDINATOR_ENABLED': 'true', 'CONTROL_WAVEFORM_GATES_VERIFIED': 'true', 'CONTROL_WAVEFORM_RUNTIME_JSON': json.dumps(self.runtime()), 'CONTROL_WAVEFORM_BUDGET_POLICY_JSON': budget})
        template = {'containers': [{'name': name} for name in ['control-api', 'control-worker', 'sampled-worker']]}
        wire(template, values)
        for container in template['containers']:
            flag = next(x['value'] for x in container['env'] if x['name'] == 'CONTROL_WAVEFORM_COORDINATOR_ENABLED')
            self.assertEqual(flag, 'true' if container['name'] == 'control-worker' else 'false')
            self.assertEqual(next(x['value'] for x in container['env'] if x['name'] == 'CONTROL_WAVEFORM_BUDGET_POLICY_JSON'), budget)

    def test_recovery_can_remain_running_with_new_admissions_disabled(self):
        values = configuration({'CONTROL_WAVEFORM_COORDINATOR_ENABLED': 'true', 'CONTROL_WAVEFORM_GATES_VERIFIED': 'true', 'CONTROL_WAVEFORM_RUNTIME_JSON': json.dumps(self.runtime())})
        self.assertEqual(values['CONTROL_WAVEFORM_ENABLED'], 'false')
        self.assertEqual(values['CONTROL_WAVEFORM_COORDINATOR_ENABLED'], 'true')
        self.assertEqual(values['CONTROL_WAVEFORM_BUDGET_POLICY_JSON'], '')

    def test_new_admission_does_not_require_manual_policy(self):
        env = {'CONTROL_WAVEFORM_ENABLED': 'true', 'CONTROL_WAVEFORM_COORDINATOR_ENABLED': 'true', 'CONTROL_WAVEFORM_GATES_VERIFIED': 'true', 'CONTROL_WAVEFORM_RUNTIME_JSON': json.dumps(self.runtime())}
        self.assertEqual(configuration(env)['CONTROL_WAVEFORM_BUDGET_POLICY_JSON'], '')
        env['CONTROL_WAVEFORM_ENABLED'] = 'false'
        self.assertEqual(configuration(env)['CONTROL_WAVEFORM_BUDGET_POLICY_JSON'], '')

    def test_malformed_oversized_or_duplicate_policy_wiring_is_rejected(self):
        for budget in (' ' * 65537,):
            with self.assertRaises(ValueError):
                configuration({'CONTROL_WAVEFORM_BUDGET_POLICY_JSON': budget})
        for budget in ('not-json', '[]', '{}'):
            self.assertEqual(configuration({'CONTROL_WAVEFORM_BUDGET_POLICY_JSON': budget})['CONTROL_WAVEFORM_BUDGET_POLICY_JSON'], budget)
        with self.assertRaisesRegex(ValueError, 'Duplicate'):
            wire({'containers': [{'name': 'control-api', 'env': [{'name': 'CONTROL_WAVEFORM_BUDGET_POLICY_JSON', 'value': ''}]}]}, configuration({}))


if __name__ == '__main__':
    unittest.main()

