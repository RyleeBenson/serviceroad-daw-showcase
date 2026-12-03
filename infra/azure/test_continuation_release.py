"""Narrow release-wiring assertions; no service, provider or Azure operations."""
import copy
import json
from pathlib import Path
import subprocess
import unittest

from continuation_release import FIELDS, configuration, wire, verify
from test_execution_boundary import ENV, app_renderer, fixture, readback, update_guard, clear_transcription_state


class ContinuationReleaseTests(unittest.TestCase):
    def test_reviewed_acceptance_uses_actual_startup_validator(self):
        fixture_path = (Path(__file__).resolve().parents[2] / 'services/control-plane/test/fixtures/continuation-runtime.mjs').as_uri()
        code = """
const { syntheticContinuationRuntime } = await import(process.argv[1]);
const r = syntheticContinuationRuntime();
r.qualified = false; r.artifactReviewed = true; r.executionMode = 'private_studio_acceptance';
r.qualification.stage = 'artifact_reviewed'; delete r.qualification.receiptSha256;
r.jobTemplate = { containers: [{ name: 'worker', image: 'example.azurecr.io/continuation@' + r.imageDigest, command: ['python3', '/opt/continuation/blob_worker.py'], resources: { cpu: 8, memory: '56Gi' }, env: [] }] };
process.stdout.write(JSON.stringify(r));
"""
        raw = subprocess.run(['node', '--input-type=module', '--eval', code, fixture_path], check=True, capture_output=True, text=True).stdout
        result = configuration({FIELDS[0]: 'true', FIELDS[1]: 'true', FIELDS[2]: raw,
                                'DEPLOY_MODE': 'update', 'CONTROL_CONTINUATION_GATES_VERIFIED': 'true'})
        self.assertEqual(result[FIELDS[2]], raw)
        self.assertFalse(json.loads(raw)['qualified'])

    def test_default_off_preserves_two_existing_commands_and_other_settings(self):
        wanted = app_renderer.render(ENV)
        self.assertFalse(verify(wanted['properties']['template']))
        self.assertEqual([c['command'] for c in wanted['properties']['template']['containers']], [['node', 'src/api.mjs'], ['node', 'src/worker.mjs']])
        readback.verify_containers(copy.deepcopy(wanted['properties']['template']['containers']), wanted['properties']['template']['containers'])

    def test_exact_enablement_gate_and_actual_runtime_validator_fail_closed(self):
        for env in ({FIELDS[0]: 'true'}, {FIELDS[1]: 'true'}, {FIELDS[0]: 'yes'},
                    {FIELDS[1]: 'true', 'DEPLOY_MODE': 'update', 'CONTROL_CONTINUATION_GATES_VERIFIED': 'true', FIELDS[2]: '{}'}):
            with self.assertRaises(ValueError): configuration(env)

    def test_worker_only_coordinator_and_readback_mismatch_rejection(self):
        template = {'containers': [{'name': 'control-api'}, {'name': 'control-worker'}]}
        wire(template, {FIELDS[0]: 'true', FIELDS[1]: 'true', FIELDS[2]: 'reviewed-runtime'})
        self.assertTrue(verify(template))
        self.assertEqual(next(e['value'] for e in template['containers'][0]['env'] if e['name'] == FIELDS[1]), 'false')
        template['containers'][0]['env'][0]['value'] = 'false'
        with self.assertRaises(ValueError): verify(template)

    def test_enabled_continuation_may_update_but_busy_shared_gpu_blocks(self):
        app, revisions, wanted, replicas = fixture()
        entries = revisions[0]['properties']['template']['containers'][1]['env']
        next(e for e in entries if e['name'] == FIELDS[1])['value'] = 'true'
        update_guard.verify(app, revisions, replicas, clear_transcription_state())
        busy = clear_transcription_state(); busy['sharedGpuSlots'] = {'gpu-job-slots/v1/x/admission.json': 'owned'}
        with self.assertRaisesRegex(ValueError, 'shared GPU slot'):
            update_guard.verify(app, revisions, replicas, busy)

    def test_workflow_forwards_all_settings_without_changing_waveform(self):
        text = (Path(__file__).resolve().parents[2] / '.github/workflows/deploy-azure.yml').read_text()
        for name in (*FIELDS[:2], 'CONTROL_CONTINUATION_GATES_VERIFIED'):
            self.assertIn(name + ": ${{ vars." + name + " || 'false' }}", text)
        self.assertIn(FIELDS[2] + ': ${{ vars.' + FIELDS[2] + ' }}', text)
        self.assertIn("CONTROL_WAVEFORM_ENABLED: ${{ vars.CONTROL_WAVEFORM_ENABLED || 'false' }}", text)


if __name__ == '__main__':
    unittest.main()
