import base64
import copy
import hashlib
import json
import os
from pathlib import Path
import stat
import tempfile
import unittest
import zipfile
from artifact import pack, unpack, read_zip, safe_path
from release import qualify, REPO
from verify_deployment import verify, deployment_urls, preflight

A = 'a' * 40
B = 'b' * 40


def asset(path, data):
    return {'path': path, 'sha256': hashlib.sha256(data).hexdigest(), 'content': base64.b64encode(data).decode()}


def bundle():
    return {'format': 1, 'repository': REPO, 'run_id': 7, 'run_attempt': 2, 'event': 'pull_request',
            'tested_commit': B, 'source_commit': A, 'pull_request': 2, 'node': '22.22.0', 'pnpm': '11.19.0',
            'wrangler': '4.145.0', 'compatibility_date': '2026-10-01', 'files': [
                asset('index.html', b'fixture'), asset('_worker.js/index.js', b'throw new Error("never execute")'),
                asset('_routes.json', b'{"version":1,"include":["/control","/control/*"],"exclude":[]}')]}


def fixture():
    run = {'id': 7, 'run_attempt': 2, 'status': 'completed', 'conclusion': 'success', 'repository': {'full_name': REPO, 'id': 12},
           'head_repository': {'full_name': REPO, 'id': 12}, 'path': '.github/workflows/ci.yml', 'workflow_id': 20, 'name': 'CI Test & Build',
           'head_sha': A, 'head_branch': 'feature/music', 'event': 'pull_request', 'pull_requests': [{'number': 2}]}
    pr = {'number': 2, 'state': 'open', 'draft': False, 'base': {'repo': {'full_name': REPO}, 'ref': 'main'},
          'head': {'repo': {'full_name': REPO}, 'ref': 'feature/music', 'sha': A}, 'mergeable': True, 'merge_commit_sha': B}
    data = {'/actions/runs/7': run, '/branches/main': {'commit': {'sha': A}}, '/pulls/2': pr,
            '/actions/workflows/ci.yml': {'id': 20, 'path': '.github/workflows/ci.yml', 'name': 'CI Test & Build'},
            '/collaborators/SelfMadeSE/permission': {'permission': 'admin', 'user': {'id': 273175456}},
            '/actions/runs/7/artifacts?per_page=100': {'total_count': 1, 'artifacts': [{
                'id': 19, 'name': 'tested-pages-7-2', 'expired': False, 'expires_at': '2099-01-01T00:00:00Z', 'digest': 'sha256:' + 'c' * 64,
                'workflow_run': {'id': 7, 'repository_id': 12, 'head_repository_id': 12, 'head_sha': A, 'head_branch': 'feature/music'}}]}}
    env = {'GITHUB_ACTOR': 'SelfMadeSE', 'GITHUB_TRIGGERING_ACTOR': 'SelfMadeSE', 'GITHUB_REF': 'refs/heads/main', 'GITHUB_SHA': A}
    for lane in ('PRODUCTION', 'PREVIEW'):
        for gate in ('DEPLOY_ENABLED', 'ACCESS_VERIFIED', 'RUNTIME_VERIFIED'):
            env['PAGES_' + lane + '_' + gate] = 'true'
    return {'sender': {'login': 'SelfMadeSE', 'id': 273175456}, 'inputs': {'ci_run_id': '7', 'ci_run_attempt': '2', 'tested_commit': B, 'source_commit': A}}, env, data


def main_fixture():
    event, env, data = fixture()
    run = data['/actions/runs/7']
    run.update(event='push', head_branch='main', pull_requests=[])
    run['repository']['id'] = run['head_repository']['id'] = 12
    event['inputs']['tested_commit'] = A
    data['/actions/runs/7/attempts/2/jobs?per_page=100'] = {'total_count': 2, 'jobs': [
        {'name': name, 'run_id': 7, 'run_attempt': 2, 'head_sha': A, 'status': 'completed', 'conclusion': 'success',
         'steps': [{'status': 'completed', 'conclusion': 'success'}]} for name in ('Test & Build', 'CPU Image Qualification')]}
    data['/actions/runs/7/artifacts?per_page=100']['artifacts'].append({
        'id': 20, 'name': 'tested-cpu-image-7-2', 'expired': False, 'expires_at': '2099-01-01T00:00:00Z',
        'digest': 'sha256:' + 'd' * 64, 'workflow_run': {'id': 7, 'repository_id': 12, 'head_repository_id': 12,
            'head_sha': A, 'head_branch': 'main'}})
    data['/actions/runs/7/artifacts?per_page=100']['total_count'] = 2
    data['/actions/runs/7/artifacts?per_page=100']['artifacts'][0]['workflow_run']['head_branch'] = 'main'
    return event, env, data


class ArtifactTests(unittest.TestCase):
    def test_round_trip_does_not_execute_worker(self):
        with tempfile.TemporaryDirectory() as d:
            root = Path(d) / 'site'
            b = bundle()
            unpack(b, b, root)
            self.assertEqual((root / '_worker.js/index.js').read_bytes(), b'throw new Error("never execute")')
            self.assertEqual((root / 'index.html').stat().st_mode & 0o777, 0o600)

    def test_paths_reject_traversal_hidden_backslash_absolute_tooling(self):
        for p in ('../index.html', '/index.html', '_app/../../evil', '_app//x.js', '_app/./x.js', '_app/.env', '_app/x\\y', '_app/file\nname', 'package.json', '_worker.js/package.json', '_app/install.sh'):
            with self.subTest(p=p), self.assertRaises(ValueError):
                safe_path(p)

    def test_identity_must_match_independent_github_data(self):
        for key in ('repository', 'run_id', 'run_attempt', 'event', 'tested_commit', 'source_commit', 'pull_request'):
            b = bundle()
            expected = copy.deepcopy(b)
            b[key] = 'bad'
            with self.subTest(key=key), tempfile.TemporaryDirectory() as d, self.assertRaises(ValueError):
                unpack(b, expected, Path(d) / 'site')

    def test_corrupt_hash_duplicate_path_and_routes_fail(self):
        mutations = [lambda b: b['files'][0].update(sha256='0'*64), lambda b: b['files'].append(b['files'][0]),
                     lambda b: b['files'].__setitem__(2, asset('_routes.json', b'{"version":1,"include":[],"exclude":["/*"]}')),
                     lambda b: b.update(wrangler='latest')]
        for mutate in mutations:
            b = bundle()
            mutate(b)
            with tempfile.TemporaryDirectory() as d, self.assertRaises(ValueError):
                unpack(b, bundle(), Path(d) / 'site')

    def test_existing_or_symlink_output_rejected(self):
        with tempfile.TemporaryDirectory() as d:
            with self.assertRaises(ValueError):
                unpack(bundle(), bundle(), d)
            link = Path(d) / 'link'
            link.symlink_to(Path(d) / 'absent')
            with self.assertRaises(ValueError):
                unpack(bundle(), bundle(), link)

    def test_zip_only_reads_one_safe_regular_file(self):
        with tempfile.TemporaryDirectory() as d:
            path = Path(d) / 'a.zip'
            for name, mode in [('pages-release.json', stat.S_IFREG | 0o600), ('../escape', stat.S_IFREG | 0o600), ('pages-release.json', stat.S_IFLNK | 0o777), ('pages-release.json', stat.S_IFREG | 0o700)]:
                with zipfile.ZipFile(path, 'w') as z:
                    info = zipfile.ZipInfo(name)
                    info.external_attr = mode << 16
                    z.writestr(info, json.dumps(bundle()))
                digest = 'sha256:' + hashlib.sha256(path.read_bytes()).hexdigest()
                if name == 'pages-release.json' and mode == stat.S_IFREG | 0o600:
                    self.assertEqual(read_zip(path, digest), bundle())
                else:
                    with self.assertRaises(ValueError):
                        read_zip(path, digest)
            self.assertFalse((Path(d).parent / 'escape').exists())

    def test_zip_digest_and_duplicate_members_fail(self):
        with tempfile.TemporaryDirectory() as d:
            path = Path(d) / 'a.zip'
            with zipfile.ZipFile(path, 'w') as z:
                z.writestr('pages-release.json', '{}')
                z.writestr('extra', 'not permitted')
            with self.assertRaises(ValueError):
                read_zip(path, 'sha256:' + '0'*64)
            with self.assertRaises(ValueError):
                read_zip(path, 'sha256:' + hashlib.sha256(path.read_bytes()).hexdigest())

    def test_pack_current_ci_identity_and_symlink_rejection(self):
        with tempfile.TemporaryDirectory() as d:
            root = Path(d) / 'site'
            unpack(bundle(), bundle(), root)
            event = Path(d) / 'event.json'
            event.write_text(json.dumps({'pull_request': {'number': 2, 'head': {'sha': A}}}))
            env = {'GITHUB_EVENT_PATH': str(event), 'GITHUB_EVENT_NAME': 'pull_request', 'RELEASE_COMMIT': B,
                   'GITHUB_REPOSITORY': REPO, 'GITHUB_RUN_ID': '7', 'GITHUB_RUN_ATTEMPT': '2'}
            output = Path(d) / 'pages-release.json'
            pack(root, output, env)
            self.assertEqual(json.loads(output.read_text())['tested_commit'], B)
            (root / '_app').mkdir()
            (root / '_app/evil.js').symlink_to(event)
            with self.assertRaises(ValueError):
                pack(root, output, env)


class QualificationTests(unittest.TestCase):
    def test_current_same_repo_pr_uses_tested_merge_and_safe_alias(self):
        event, env, data = fixture()
        selected = qualify(event, env, data.__getitem__)
        self.assertEqual(selected['tested_commit'], B)
        self.assertEqual(selected['source_commit'], A)
        self.assertEqual(selected['branch'], 'pr-2')

    def test_main_uses_current_exact_commit(self):
        event, env, data = main_fixture()
        self.assertEqual(qualify(event, env, data.__getitem__)['branch'], 'main')
        self.assertEqual(qualify(event, env, data.__getitem__)['cpu_artifact_id'], 20)
        data['/branches/main']['commit']['sha'] = B
        with self.assertRaises(ValueError):
            qualify(event, env, data.__getitem__)

    def test_manual_browser_diagnostics_cannot_qualify_production_pages(self):
        event, env, data = main_fixture()
        data['/actions/runs/7'].update(event='workflow_dispatch',
            path='.github/workflows/browser-diagnostics.yml', name='Offline Browser Diagnostics', workflow_id=21)
        with self.assertRaises(ValueError):
            qualify(event, env, data.__getitem__)

    def test_main_requires_retained_successful_cpu_partner_while_pr_preview_is_unchanged(self):
        event, env, data = fixture()
        self.assertEqual(qualify(event, env, data.__getitem__)['branch'], 'pr-2')
        for mutate in (lambda d: d['/actions/runs/7/attempts/2/jobs?per_page=100']['jobs'][1].update(conclusion='skipped'),
                       lambda d: d['/actions/runs/7/artifacts?per_page=100']['artifacts'][1].update(expired=True),
                       lambda d: d['/actions/runs/7/artifacts?per_page=100']['artifacts'][1].update(name='tested-cpu-image-7-1')):
            event, env, data = main_fixture()
            mutate(data)
            with self.assertRaises(ValueError):
                qualify(event, env, data.__getitem__)

    def test_every_missing_gate_fails_closed(self):
        for key in ('PAGES_PREVIEW_DEPLOY_ENABLED', 'PAGES_PREVIEW_ACCESS_VERIFIED', 'PAGES_PREVIEW_RUNTIME_VERIFIED'):
            for value in ('', 'false', 'TRUE', '1'):
                event, env, data = fixture()
                env[key] = value
                with self.subTest(key=key, value=value), self.assertRaises(ValueError):
                    qualify(event, env, data.__getitem__)

    def test_forks_stale_heads_wrong_base_drafts_failed_or_wrong_ci_rejected(self):
        mutations = [lambda d: d['/pulls/2']['head']['repo'].update(full_name='other/repo'),
                     lambda d: d['/pulls/2']['head'].update(sha=B), lambda d: d['/pulls/2']['base'].update(ref='other'),
                     lambda d: d['/pulls/2'].update(draft=True), lambda d: d['/pulls/2'].update(state='closed'),
                     lambda d: d['/pulls/2'].update(mergeable=None), lambda d: d['/actions/runs/7'].update(conclusion='failure'),
                     lambda d: d['/actions/runs/7'].update(path='.github/workflows/deploy-azure.yml'),
                     lambda d: d['/actions/runs/7'].update(event='workflow_dispatch'), lambda d: d['/actions/runs/7'].update(run_attempt=3)]
        for mutate in mutations:
            event, env, data = fixture()
            mutate(data)
            with self.assertRaises(ValueError):
                qualify(event, env, data.__getitem__)

    def test_owner_dispatch_ref_sha_actor_and_admin_cannot_be_spoofed(self):
        mutations = [lambda e, v, d: e['sender'].update(id=1), lambda e, v, d: v.update(GITHUB_ACTOR='other'),
                     lambda e, v, d: v.update(GITHUB_TRIGGERING_ACTOR='other'), lambda e, v, d: v.update(GITHUB_REF='refs/heads/feature'),
                     lambda e, v, d: v.update(GITHUB_SHA=B), lambda e, v, d: e['inputs'].update(tested_commit=A),
                     lambda e, v, d: e['inputs'].update(source_commit=B), lambda e, v, d: e['inputs'].update(ci_run_attempt='1'),
                     lambda e, v, d: d['/collaborators/SelfMadeSE/permission'].update(permission='write')]
        for mutate in mutations:
            event, env, data = fixture()
            mutate(event, env, data)
            with self.assertRaises(ValueError):
                qualify(event, env, data.__getitem__)

    def test_artifact_missing_expired_or_digestless_rejected(self):
        for change in ({'expired': True}, {'name': 'arbitrary'}, {'digest': None}):
            event, env, data = fixture()
            data['/actions/runs/7/artifacts?per_page=100']['artifacts'][0].update(change)
            with self.assertRaises(ValueError):
                qualify(event, env, data.__getitem__)

    def test_main_and_preview_require_complete_trusted_workflow_and_pages_metadata(self):
        mutations = [
            lambda d: d['/actions/runs/7'].update(workflow_id=21),
            lambda d: d['/actions/workflows/ci.yml'].update(path='.github/workflows/other.yml'),
            lambda d: d['/actions/runs/7/artifacts?per_page=100'].update(total_count=101),
            lambda d: d['/actions/runs/7/artifacts?per_page=100']['artifacts'][0].update(expires_at='2026-01-01T00:00:00Z'),
            lambda d: d['/actions/runs/7/artifacts?per_page=100']['artifacts'][0].update(id=0),
            lambda d: d['/actions/runs/7/artifacts?per_page=100']['artifacts'][0]['workflow_run'].update(id=8),
            lambda d: d['/actions/runs/7/artifacts?per_page=100']['artifacts'][0]['workflow_run'].update(head_sha=B),
            lambda d: d['/actions/runs/7/artifacts?per_page=100']['artifacts'][0]['workflow_run'].update(head_branch='wrong-branch'),
            lambda d: d['/actions/runs/7/artifacts?per_page=100']['artifacts'][0]['workflow_run'].update(head_repository_id=13),
        ]
        for make_fixture in (fixture, main_fixture):
            for index, mutate in enumerate(mutations):
                event, env, data = make_fixture()
                mutate(data)
                with self.subTest(lane=make_fixture.__name__, mutation=index), self.assertRaises(ValueError):
                    qualify(event, env, data.__getitem__)



class DeploymentReadbackTests(unittest.TestCase):
    def test_project_defaults_fail_open_is_rejected(self):
        project = {'id': '67686889-250f-47ee-a4e9-453e7171bc34', 'name': 'serviceroad-daw', 'source': None,
                   'production_branch': 'main', 'subdomain': 'serviceroad-daw.pages.dev',
                   'deployment_configs': {lane: {'fail_open': False, 'compatibility_date': '2026-10-01'} for lane in ('production', 'preview')}}
        preflight(project)
        for lane in ('production', 'preview'):
            bad = copy.deepcopy(project)
            bad['deployment_configs'][lane]['fail_open'] = True
            with self.assertRaises(ValueError):
                preflight(bad)

    def test_exact_success_and_inconclusive_status(self):
        url = 'https://abc123.serviceroad-daw.pages.dev'
        selection = {'tested_commit': B, 'branch': 'pr-2'}
        record = {'id': '12345678-1234-1234-1234-123456789abc', 'url': url, 'environment': 'preview',
                  'deployment_trigger': {'metadata': {'commit_hash': B, 'branch': 'pr-2'}},
                  'latest_stage': {'name': 'deploy', 'status': 'success'}}
        self.assertTrue(verify(record, selection, url))
        record['latest_stage']['status'] = 'active'
        self.assertFalse(verify(record, selection, url))
        record['latest_stage']['status'] = 'failure'
        with self.assertRaises(ValueError):
            verify(record, selection, url)
        record['latest_stage']['status'] = 'success'
        record['deployment_trigger']['metadata']['commit_hash'] = A
        with self.assertRaises(ValueError):
            verify(record, selection, url)

    def test_returned_hash_must_be_unique(self):
        self.assertEqual(deployment_urls('Done https://abc123.serviceroad-daw.pages.dev\nAlias https://pr-2.serviceroad-daw.pages.dev\n'), 'https://abc123.serviceroad-daw.pages.dev')
        for value in ('No URL', 'https://a.serviceroad-daw.pages.dev https://b.serviceroad-daw.pages.dev'):
            with self.assertRaises(ValueError):
                deployment_urls(value)


if __name__ == '__main__':
    unittest.main()
