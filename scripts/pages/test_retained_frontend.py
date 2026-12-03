"""Isolated retained-frontend selection checks; no GitHub, Git or build process."""
import base64
import hashlib
import io
import json
import os
from pathlib import Path
import stat
import unittest
from unittest.mock import patch
import zipfile

import artifact
import frontend_release
import retained_frontend as retained

WEB_TREE = '60278513302093a81e947f82673eed077d83be2a'


def fixture(archive_bytes=None):
    """Synthetic authority metadata; optional exact archive for local byte replay."""
    current = {name: (retained.ROOT / name).read_bytes()
               for name in (*retained.INPUTS, 'services/control-plane/package.json')}
    workflow = current[retained.WORKFLOW]
    source = {'source_commit': retained.COMMIT, 'source_tree': retained.TREE,
              'web_tree': WEB_TREE, 'build_inputs': retained.INPUTS}
    if archive_bytes is None:
        files = []
        for name, data in [('index.html', b'fixture'), ('_worker.js/index.js', b'/* inert fixture */'),
                           ('_routes.json', b'{"version":1,"include":["/control","/control/*"],"exclude":[]}')]:
            files.append({'path': name, 'sha256': hashlib.sha256(data).hexdigest(),
                          'content': base64.b64encode(data).decode()})
        bundle = {**artifact.built_identity(retained.ARTIFACT_ID, retained.ARTIFACT_DIGEST,
                                            retained.RUN, retained.ATTEMPT, source),
                  'format': 1, 'node': '22.22.0', 'pnpm': '11.19.0', 'wrangler': '4.145.0',
                  'compatibility_date': '2026-10-01', 'frontend_source': source,
                  'release_policy': 'deploy-first-test-live-v1',
                  'diagnostics': artifact.BUILD_DIAGNOSTICS, 'files': files}
        stream = io.BytesIO()
        with zipfile.ZipFile(stream, 'w') as archive:
            entry = zipfile.ZipInfo('pages-release.json')
            entry.external_attr = (stat.S_IFREG | 0o600) << 16
            archive.writestr(entry, json.dumps(bundle))
        archive_bytes = stream.getvalue()
    digest = 'sha256:' + hashlib.sha256(archive_bytes).hexdigest()
    repo = {'full_name': retained.REPO, 'id': 12}
    run = {'id': retained.RUN, 'run_attempt': 1, 'status': 'completed', 'conclusion': 'success',
           'head_sha': retained.COMMIT, 'head_branch': 'main', 'event': 'workflow_dispatch',
           'path': retained.WORKFLOW, 'name': 'CI Backend Build & Package', 'workflow_id': 20,
           'repository': repo, 'head_repository': repo,
           'actor': {'login': 'SelfMadeSE', 'id': 273175456},
           'triggering_actor': {'login': 'SelfMadeSE', 'id': 273175456}}
    jobs = [{'id': job_id, 'name': name, 'run_id': retained.RUN, 'run_attempt': 1,
             'head_sha': retained.COMMIT, 'status': 'completed', 'conclusion': conclusion,
             'steps': [] if conclusion == 'skipped' else [{'status': 'completed', 'conclusion': 'success'}]}
            for job_id, name, conclusion in [
                (retained.FRONTEND_JOB, 'Frontend Build & Package', 'success'),
                (retained.CPU_JOB, 'CPU Image Package', 'success'),
                (retained.RETAINED_FRONTEND_JOB, 'Retained Frontend Identity', 'skipped')]]
    rows = [{'id': retained.ARTIFACT_ID, 'name': f'tested-pages-{retained.RUN}-1',
             'expired': False, 'expires_at': '2099-01-01T00:00:00Z', 'digest': digest,
             'size_in_bytes': len(archive_bytes), 'workflow_run': {
                 'id': retained.RUN, 'head_sha': retained.COMMIT, 'head_branch': 'main',
                 'repository_id': 12, 'head_repository_id': 12}}]
    data = {
        '/git/commits/' + retained.COMMIT: {'sha': retained.COMMIT, 'tree': {'sha': retained.TREE}},
        '/git/trees/' + retained.TREE: {'sha': retained.TREE, 'truncated': False,
            'tree': [{'path': 'apps', 'type': 'tree', 'mode': '040000', 'sha': 'a' * 40}]},
        '/git/trees/' + 'a' * 40: {'sha': 'a' * 40, 'truncated': False,
            'tree': [{'path': 'web', 'type': 'tree', 'mode': '040000', 'sha': WEB_TREE}]},
        '/contents/' + retained.WORKFLOW + '?ref=' + retained.COMMIT: {
            'type': 'file', 'path': retained.WORKFLOW, 'encoding': 'base64',
            'content': base64.b64encode(workflow).decode(), 'size': len(workflow),
            'sha': hashlib.sha1(b'blob ' + str(len(workflow)).encode() + b'\0' + workflow).hexdigest()},
        '/actions/runs/' + str(retained.RUN): run,
        '/actions/workflows/ci.yml': {'id': 20, 'path': retained.WORKFLOW, 'name': run['name']},
        f'/actions/runs/{retained.RUN}/attempts/1/jobs?per_page=100': {'total_count': 3, 'jobs': jobs},
        f'/actions/runs/{retained.RUN}/artifacts?per_page=100': {'total_count': 1, 'artifacts': rows}}
    return {'data': data, 'current': current, 'archive': archive_bytes, 'digest': digest,
            'run': run, 'jobs': jobs, 'rows': rows, 'web_tree': WEB_TREE, 'dirty': ''}


def select_fixture(value):
    def git(*args):
        if args == ('diff', '--name-only', 'HEAD'):
            return value['dirty']
        if args == ('rev-parse', 'HEAD:apps/web'):
            return value['web_tree']
        raise AssertionError(('unexpected Git request', args))
    def source_bytes(command, **kwargs):
        if command[:2] != ['git', 'show'] or len(command) != 3 or not command[2].startswith('HEAD:'):
            raise AssertionError(('unexpected subprocess', command))
        return value['current'][command[2][5:]]
    with patch.dict(os.environ, {'GITHUB_REPOSITORY_ID': '12'}, clear=True), \
         patch.object(retained, 'api', side_effect=value['data'].__getitem__), \
         patch.object(frontend_release, 'api', side_effect=value['data'].__getitem__), \
         patch.object(retained, 'git', side_effect=git), \
         patch.object(retained.subprocess, 'check_output', side_effect=source_bytes), \
         patch.object(retained, 'download_bytes', return_value=value['archive']), \
         patch.object(retained, 'ARTIFACT_DIGEST', value['digest']):
        return retained.select()


class RetainedFrontendTests(unittest.TestCase):
    def test_pins_identify_the_successful_current_frontend_build(self):
        self.assertEqual((retained.COMMIT, retained.TREE, retained.RUN, retained.ATTEMPT),
                         ('2a15b9bb0713ed6bc48195d3aa62d7e254bf0035',
                          '0077a5b0159ebe29fa74f3f77f38d2708ac56ee0', 40407148747, 1))
        self.assertEqual((retained.FRONTEND_JOB, retained.CPU_JOB, retained.RETAINED_FRONTEND_JOB,
                          retained.ARTIFACT_ID), (121867734310, 121868217343, 121867736586, 12691935755))
        self.assertEqual(retained.ARTIFACT_DIGEST,
                         'sha256:fd30cf6a35f4bd383588c619b3e9fd5d4c3d020b18260be6fbcea46f61804194')

    def test_selection_preserves_original_build_identity(self):
        selected = select_fixture(fixture())
        self.assertEqual(selected['mode'], 'reused-built-frontend')
        self.assertEqual(selected['source_commit'], retained.COMMIT)
        self.assertEqual(selected['web_tree'], WEB_TREE)
        self.assertEqual(selected['build_receipt']['job_id'], retained.FRONTEND_JOB)
        self.assertEqual(selected['reuse_verification']['workflow_verification']['frontend_sections_sha256'],
                         retained.FRONTEND_SECTIONS_SHA256)
        self.assertNotIn('deployment_id', selected)

    def test_changed_web_tree_or_dirty_checkout_rejected(self):
        for key, changed in [('web_tree', 'b' * 40), ('dirty', 'changed.py')]:
            value = fixture(); value[key] = changed
            with self.subTest(key=key), self.assertRaises(ValueError):
                select_fixture(value)

    def test_each_effective_dependency_input_remains_bound(self):
        for name in (*retained.INPUTS, 'services/control-plane/package.json'):
            value = fixture()
            value['current'][name] = b'# changed\n' + value['current'][name]
            with self.subTest(name=name), self.assertRaises(ValueError):
                select_fixture(value)

    def test_only_cpu_workflow_section_may_change(self):
        value = fixture()
        value['current'][retained.WORKFLOW] += b'      # CPU-only workflow change\n'
        self.assertEqual(select_fixture(value)['mode'], 'reused-built-frontend')
        for changed in [value['current'][retained.WORKFLOW].replace(b'permissions:\n', b'permissions: # changed\n'),
                        value['current'][retained.WORKFLOW] + b'  extra-job:\n    runs-on: ubuntu-latest\n']:
            value = fixture(); value['current'][retained.WORKFLOW] = changed
            with self.assertRaises(ValueError):
                select_fixture(value)

    def test_original_run_owner_attempt_and_success_remain_required(self):
        for key, changed in [('head_sha', 'b' * 40), ('run_attempt', 2), ('conclusion', 'failure'),
                             ('actor', {'login': 'other', 'id': 1})]:
            value = fixture(); value['run'][key] = changed
            with self.subTest(key=key), self.assertRaises(ValueError):
                select_fixture(value)

    def test_exact_jobs_and_skipped_mode_remain_required(self):
        for index, key, changed in [(0, 'id', 1), (1, 'conclusion', 'failure'),
                                    (2, 'conclusion', 'success'), (0, 'steps', [])]:
            value = fixture(); value['jobs'][index][key] = changed
            with self.subTest(index=index, key=key), self.assertRaises(ValueError):
                select_fixture(value)

    def test_expired_foreign_and_wrong_artifact_rejected(self):
        for key, changed in [('expired', True), ('id', 1), ('digest', 'sha256:' + '0' * 64),
                             ('workflow_run', {'id': 1})]:
            value = fixture(); value['rows'][0][key] = changed
            with self.subTest(key=key), self.assertRaises(ValueError):
                select_fixture(value)

    def test_downloaded_archive_bytes_are_not_trusted_from_metadata_alone(self):
        value = fixture(); value['archive'] += b'corrupt'
        with self.assertRaisesRegex(ValueError, 'artifact digest mismatch'):
            select_fixture(value)


if __name__ == '__main__':
    unittest.main()
