"""Offline metadata fixtures for the cross-run gate; no GitHub/Azure requests."""
import copy
from datetime import datetime, timezone
import importlib.util
import io
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location('tested_cpu_release', Path(__file__).with_name('qualify-tested-release.py'))
release = importlib.util.module_from_spec(spec)
spec.loader.exec_module(release)
sys.path.insert(0, str(release.ROOT / 'scripts/release'))
from test_cpu_artifact import manifest


class SelectionTests(unittest.TestCase):
    def setUp(self):
        self.value = manifest()
        sha = self.value['source']['commit']
        self.event = {'repository': {'full_name': release.cpu.REPO},
                      'sender': {'login': 'SelfMadeSE', 'id': 273175456},
                      'inputs': {'commit': sha, 'mode': 'update', 'ci_run_id': '7', 'ci_run_attempt': '2'}}
        self.env = {'GITHUB_EVENT_NAME': 'workflow_dispatch', 'GITHUB_REPOSITORY': release.cpu.REPO,
                    'GITHUB_REPOSITORY_ID': '12', 'GITHUB_ACTOR': 'SelfMadeSE', 'GITHUB_ACTOR_ID': '273175456',
                    'GITHUB_TRIGGERING_ACTOR': 'SelfMadeSE', 'GITHUB_SHA': sha, 'GITHUB_REF': 'refs/heads/main'}
        run = {'id': 7, 'run_attempt': 2, 'status': 'completed', 'conclusion': 'success',
               'repository': {'full_name': release.cpu.REPO, 'id': 12},
               'head_repository': {'full_name': release.cpu.REPO, 'id': 12}, 'event': 'push',
               'head_branch': 'main', 'head_sha': sha, 'path': release.cpu.WORKFLOW,
               'workflow_id': 20, 'name': 'CI Test & Build'}
        jobs = [{'name': name, 'run_id': 7, 'run_attempt': 2, 'head_sha': sha,
                 'status': 'completed', 'conclusion': 'success',
                 'steps': [{'status': 'completed', 'conclusion': 'success'}]} for name in release.REQUIRED_JOBS]
        artifacts = [{'id': number, 'name': prefix + '-7-2', 'expired': False,
                      'expires_at': '2099-01-01T00:00:00Z', 'size_in_bytes': 100,
                      'digest': 'sha256:' + 'b' * 64,
                      'workflow_run': {'id': 7, 'repository_id': 12, 'head_repository_id': 12,
                                       'head_branch': 'main', 'head_sha': sha}}
                     for prefix, number in (('tested-pages', 19), ('tested-cpu-image', 21))]
        self.data = {'/collaborators/SelfMadeSE/permission': {'permission': 'admin', 'user': {'id': 273175456}},
                     '/branches/main': {'commit': {'sha': sha}},
                     '/environments/cpu-production': {'name': 'cpu-production', 'id': 1,
                         'deployment_branch_policy': {'protected_branches': False, 'custom_branch_policies': True}},
                     '/environments/cpu-production/deployment-branch-policies?per_page=100':
                         {'total_count': 1, 'branch_policies': [{'name': 'main', 'type': 'branch'}]},
                     '/actions/runs/7': run,
                     '/actions/workflows/ci.yml': {'id': 20, 'path': release.cpu.WORKFLOW, 'name': 'CI Test & Build'},
                     '/actions/runs/7/attempts/2/jobs?per_page=100': {'total_count': 2, 'jobs': jobs},
                     '/actions/runs/7/artifacts?per_page=100': {'total_count': 2, 'artifacts': artifacts}}

    def select(self):
        return release.select(self.event, self.env, self.data.__getitem__, self.value['source'], datetime(2026, 10, 7, tzinfo=timezone.utc))

    def test_exact_successful_main_pair_selected(self):
        selected = self.select()
        self.assertEqual(selected['artifact_id'], 21)
        self.assertEqual(selected['pages']['artifact_id'], 19)
        self.assertEqual(selected['source'], self.value['source'])

    def test_manual_browser_diagnostics_cannot_qualify_a_release(self):
        self.data['/actions/runs/7'].update(event='workflow_dispatch',
            path='.github/workflows/browser-diagnostics.yml', name='Offline Browser Diagnostics', workflow_id=21)
        with self.assertRaises(ValueError):
            self.select()

    def test_run_workflow_repository_and_commit_rejections(self):
        for key, value in [('run_attempt', 3), ('id', 9), ('status', 'in_progress'),
                           ('conclusion', 'cancelled'), ('event', 'pull_request'),
                           ('event', 'workflow_call'), ('head_branch', 'recover/test'),
                           ('head_sha', 'b' * 40), ('path', '.github/workflows/other.yml'),
                           ('workflow_id', 21), ('name', 'Other'),
                           ('repository', {'full_name': release.cpu.REPO, 'id': 13}),
                           ('head_repository', {'full_name': 'fork/repo', 'id': 12})]:
            with self.subTest(key=key, value=value):
                original = copy.deepcopy(self.data['/actions/runs/7'])
                self.data['/actions/runs/7'][key] = value
                with self.assertRaises(ValueError):
                    self.select()
                self.data['/actions/runs/7'] = original

    def test_each_required_job_and_step_must_complete_on_exact_attempt(self):
        path = '/actions/runs/7/attempts/2/jobs?per_page=100'
        for position in (0, 1):
            for key, value in [('status', 'in_progress'), ('conclusion', 'cancelled'),
                               ('conclusion', 'skipped'), ('run_attempt', 1), ('head_sha', 'c' * 40),
                               ('name', 'other'), ('steps', []),
                               ('steps', [{'status': 'completed', 'conclusion': 'skipped'}])]:
                original = copy.deepcopy(self.data[path])
                with self.subTest(position=position, key=key, value=value):
                    self.data[path]['jobs'][position][key] = value
                    with self.assertRaises(ValueError):
                        self.select()
                self.data[path] = original

    def test_missing_expired_wrong_attempt_or_digest_artifacts_reject(self):
        path = '/actions/runs/7/artifacts?per_page=100'
        for position in (0, 1):
            for key, value in [('expired', True), ('expires_at', '2026-01-01T00:00:00Z'),
                               ('digest', ''), ('name', 'tested-cpu-image-7-1'), ('size_in_bytes', 0),
                               ('workflow_run', {'id': 9, 'repository_id': 12, 'head_repository_id': 12,
                                                 'head_sha': 'a' * 40, 'head_branch': 'main'})]:
                original = copy.deepcopy(self.data[path])
                with self.subTest(position=position, key=key):
                    self.data[path]['artifacts'][position][key] = value
                    with self.assertRaises(ValueError):
                        self.select()
                self.data[path] = original

    def test_changed_current_main_rejects_even_with_same_source_tree(self):
        self.data['/branches/main']['commit']['sha'] = 'f' * 40
        with self.assertRaises(ValueError):
            self.select()

    def test_partial_and_ambiguous_lists_reject(self):
        for path, rows in (('/actions/runs/7/attempts/2/jobs?per_page=100', 'jobs'),
                           ('/actions/runs/7/artifacts?per_page=100', 'artifacts')):
            original = copy.deepcopy(self.data[path])
            self.data[path]['total_count'] += 1
            with self.assertRaises(ValueError):
                self.select()
            self.data[path] = copy.deepcopy(original)
            self.data[path][rows][1] = self.data[path][rows][0]
            with self.assertRaises(ValueError):
                self.select()
            self.data[path] = original


class DownloadTests(unittest.TestCase):
    def test_raw_download_hard_fails_digest_and_never_forwards_repository_token(self):
        content = b'exact retained bytes'
        selected = {'artifact_id': 21, 'artifact_digest': 'sha256:' + release.hashlib.sha256(content).hexdigest()}
        class Response(io.BytesIO):
            status = 200
        class Opener:
            def open(self, destination, **kwargs):
                # This is a URL, not a Request carrying an Authorization header.
                self_destination.append(destination)
                return Response(content)
        self_destination = []
        with tempfile.TemporaryDirectory() as directory, \
                patch.object(release.github, 'request', return_value=(302, {'Location': 'https://signed.example/artifact'}, b'')) as request, \
                patch.object(release.urllib.request, 'build_opener', return_value=Opener()):
            target = Path(directory) / 'cpu.zip'
            release.download(selected, target)
            self.assertEqual(target.read_bytes(), content)
            self.assertEqual(self_destination, ['https://signed.example/artifact'])
            request.assert_called_with(release.github.API + '/actions/artifacts/21/zip', token=True)
            selected['artifact_digest'] = 'sha256:' + '0' * 64
            failed = Path(directory) / 'failed.zip'
            with self.assertRaisesRegex(ValueError, 'digest mismatch'):
                release.download(selected, failed)
            self.assertFalse(failed.exists())


if __name__ == '__main__':
    unittest.main()
