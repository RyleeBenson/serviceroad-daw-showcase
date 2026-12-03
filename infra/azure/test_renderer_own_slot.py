"""Offline: the renderer's own admission slot (separate renderer Job) blocks release like the transcription slot."""
import json
from pathlib import Path
import unittest
from unittest.mock import patch
from test_execution_boundary import fixture, module
from transcription_release import TRANSPORT

collector = module('read-transcription-release-state')
TARGET = {'CONTROL_STORAGE_ACCOUNT': '<storage-account>', 'CONTROL_STORAGE_CONTAINER': 'service-road-assets'}
A100 = '/subscriptions/<SUBSCRIPTION_ID>/resourceGroups/<resource-group>/providers/Microsoft.App/jobs/sr-yue2-a100'
SLOT = 'renderer-dispatch/admission.json'


class RendererOwnSlotReadTests(unittest.TestCase):
    def test_same_job_or_absent_renderer_has_no_separate_slot(self):
        self.assertIsNone(collector.renderer_admission_name({}))
        self.assertIsNone(collector.renderer_admission_name({'CONTROL_RENDERER_JOB_CONFIG_JSON': json.dumps({'jobResourceId': collector.SHARED_RENDERER_JOB})}))
        self.assertIsNone(collector.renderer_admission_name({'CONTROL_RENDERER_JOB_CONFIG_JSON': json.dumps({'enabled': True})}))
        self.assertEqual(collector.read_renderer_slot(TARGET, lambda *a, **k: self.fail('no read'), {}), {})

    def test_own_renderer_slot_is_read_exactly_and_reports_owner(self):
        env = {'CONTROL_RENDERER_JOB_CONFIG_JSON': json.dumps({'jobResourceId': A100})}
        self.assertEqual(collector.renderer_admission_name(env), SLOT)
        for owner, state in ((None, 'free'), ({'protocol': 'service-road-yue2-job-v1'}, 'owned')):
            def runner(args, **kwargs):
                self.assertNotIn('list', args)
                self.assertEqual(args[args.index('--name') + 1], SLOT)
                if args[2] == 'show':
                    return {'properties': {}}
                Path(args[args.index('--file') + 1]).write_text(json.dumps({'schemaVersion': 1, 'transport': TRANSPORT, 'owner': owner}))
            self.assertEqual(collector.read_renderer_slot(TARGET, runner, env), {SLOT: state})
        self.assertEqual(collector.read_renderer_slot(TARGET, lambda *a, **k: None, env), {SLOT: 'free'})

    def test_rollback_still_checks_the_slot_the_running_app_uses(self):
        """Desired config is back on the shared T4 (or removed), but the existing app or a
        retained revision still points at the A100 Job: its slot must still be read."""
        reads = []
        def runner(args, **kwargs):
            reads.append(args[args.index('--name') + 1])
            return None
        existing = {'properties': {'template': {'containers': [{'name': 'control-worker', 'env': [
            {'name': 'CONTROL_RENDERER_JOB_CONFIG_JSON', 'value': json.dumps({'jobResourceId': A100})}]}]}}}
        for desired in ({}, {'CONTROL_RENDERER_JOB_CONFIG_JSON': json.dumps({'jobResourceId': collector.SHARED_RENDERER_JOB})}):
            reads.clear()
            self.assertEqual(collector.read_renderer_slot(TARGET, runner, desired, documents=(existing, [], {})), {SLOT: 'free'})
            self.assertEqual(reads, [SLOT])
            reads.clear()
            self.assertEqual(collector.read_renderer_slot(TARGET, runner, desired, documents=(None, [existing], {})), {SLOT: 'free'}, 'retained revision')
        self.assertEqual(collector.read_renderer_slot(TARGET, lambda *a, **k: self.fail('no read'), {}, documents=({}, [], {})), {})

    def test_deploy_gate_refuses_when_either_slot_is_owned(self):
        app, revisions, wanted, _ = fixture()
        free = {'state': 'absent', 'readVerified': True}
        common = dict(read_executions={'complete': True, 'executions': []}, read_shared_gpu_slots={})
        def run(admission, renderer_slot):
            with patch.object(collector, 'read_admission', **admission), \
                 patch.object(collector, 'read_executions', return_value=common['read_executions']), \
                 patch.object(collector, 'read_shared_gpu_slots', return_value={}), \
                 patch.object(collector, 'read_renderer_slot', return_value=renderer_slot):
                return collector.collect(app, revisions, wanted)
        self.assertEqual(run({'return_value': free}, {SLOT: 'free'})['sharedGpuSlots'], {SLOT: 'free'})
        with self.assertRaises(ValueError):
            run({'return_value': free}, {SLOT: 'owned'})
        with self.assertRaises(ValueError):
            run({'side_effect': ValueError('Global transcription admission is owned')}, {SLOT: 'free'})


if __name__ == '__main__':
    unittest.main()
