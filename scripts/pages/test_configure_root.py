import contextlib
import copy
import hashlib
import io
import json
import os
from pathlib import Path
import runpy
import stat
import sys
import tempfile
import unittest
from unittest.mock import Mock, patch
import urllib.error
import zipfile

import configure_root as setup
import verify_deployment as pages

COMMIT = 'a' * 40
ORIGIN = 'https://ca-serviceroad-control-api.fixture-abc123.westus3.azurecontainerapps.io'
AUDIENCE = 'b' * 64
SECRET = 'test-secret-must-never-be-printed'


def fixture():
    event = {'repository': {'full_name': setup.REPO}, 'sender': {'login': 'SelfMadeSE', 'id': 273175456},
             'inputs': {'mode': 'configure-root', 'source_commit': COMMIT, 'azure_run_id': '7', 'azure_run_attempt': '2', 'control_api_origin': ORIGIN}}
    env = {'GITHUB_EVENT_NAME': 'workflow_dispatch', 'GITHUB_REPOSITORY': setup.REPO, 'GITHUB_ACTOR': 'SelfMadeSE',
           'GITHUB_ACTOR_ID': '273175456', 'GITHUB_TRIGGERING_ACTOR': 'SelfMadeSE', 'GITHUB_REF': 'refs/heads/main',
           'GITHUB_SHA': COMMIT, 'PAGES_ROOT_ACCESS_AUDIENCE': AUDIENCE}
    actor = {'login': 'SelfMadeSE', 'id': 273175456}
    data = {'/collaborators/SelfMadeSE/permission': {'permission': 'admin', 'user': {'id': 273175456}},
            '/branches/main': {'commit': {'sha': COMMIT}},
            '/actions/runs/7': {'id': 7, 'run_attempt': 2, 'status': 'completed', 'conclusion': 'success',
                               'repository': {'full_name': setup.REPO}, 'head_repository': {'full_name': setup.REPO},
                               'path': '.github/workflows/deploy-azure.yml', 'name': 'Deploy CPU Control Plane to Azure',
                               'event': 'workflow_dispatch', 'head_branch': 'main', 'head_sha': COMMIT,
                               'actor': actor, 'triggering_actor': copy.deepcopy(actor)},
            '/actions/runs/7/artifacts?per_page=100': {'artifacts': [{'id': 19, 'name': 'qualified-cpu-runtime-7-2',
                                                               'expired': False, 'digest': 'sha256:' + 'c' * 64}]}}
    return event, env, data


def selection():
    event, env, data = fixture()
    return setup.qualify(event, env, data.__getitem__)


def receipt():
    chosen = selection()
    return {'schemaVersion': 1, 'armQualified': True, **{key: chosen[key] for key in
            ('repository', 'sourceCommit', 'githubRunId', 'githubRunAttempt', 'azureOrigin', 'accessAudience')},
            'appResourceId': setup.APP_ID, 'publicOrigin': pages.PUBLIC_ORIGIN, 'accessIssuer': setup.ISSUER,
            'providerDispatchEnabled': False, 'readyRevision': 'ca-serviceroad-control-api--abc123'}


def project():
    return {'id': pages.PROJECT_ID, 'name': pages.PROJECT, 'source': None, 'production_branch': 'main',
            'subdomain': 'serviceroad-daw.pages.dev', 'domains': ['serviceroad-daw.pages.dev'],
            'build_config': {'root_dir': '/', 'build_command': ''}, 'unknown_setting': {'preserve': True},
            'deployment_configs': {lane: {'fail_open': False, 'compatibility_date': '2026-10-01',
                 'compatibility_flags': [], 'env_vars': {}} for lane in ('production', 'preview')}}


class QualificationTests(unittest.TestCase):
    def test_setup_does_not_need_deploy_or_runtime_enabled(self):
        event, env, data = fixture()
        self.assertEqual(setup.qualify(event, env, data.__getitem__)['azureOrigin'], ORIGIN)
        env.update(PAGES_PRODUCTION_DEPLOY_ENABLED='false', PAGES_PRODUCTION_RUNTIME_VERIFIED='false')
        self.assertEqual(setup.qualify(event, env, data.__getitem__)['sourceCommit'], COMMIT)

    def test_owner_repository_ref_current_main_and_permission_rejected(self):
        mutations = [lambda e, v, d: e['sender'].update(id=1), lambda e, v, d: v.update(GITHUB_ACTOR='other'),
                     lambda e, v, d: v.update(GITHUB_ACTOR_ID='1'), lambda e, v, d: v.update(GITHUB_TRIGGERING_ACTOR='other'),
                     lambda e, v, d: v.update(GITHUB_EVENT_NAME='push'), lambda e, v, d: v.update(GITHUB_REPOSITORY='SelfMadeSE/service-road'),
                     lambda e, v, d: e['repository'].update(full_name='other/repo'), lambda e, v, d: v.update(GITHUB_REF='refs/heads/feature'),
                     lambda e, v, d: v.update(GITHUB_SHA='b'*40), lambda e, v, d: e['inputs'].update(source_commit='b'*40),
                     lambda e, v, d: d['/branches/main']['commit'].update(sha='b'*40),
                     lambda e, v, d: d['/collaborators/SelfMadeSE/permission'].update(permission='write'),
                     lambda e, v, d: e['inputs'].update(mode='promote')]
        for mutate in mutations:
            event, env, data = fixture()
            mutate(event, env, data)
            with self.assertRaises(ValueError):
                setup.qualify(event, env, data.__getitem__)

    def test_preview_gates_must_remain_off(self):
        for gate in ('DEPLOY_ENABLED', 'ACCESS_VERIFIED', 'RUNTIME_VERIFIED'):
            for value in ('true', 'TRUE', '1'):
                event, env, data = fixture()
                env['PAGES_PREVIEW_' + gate] = value
                with self.assertRaises(ValueError):
                    setup.qualify(event, env, data.__getitem__)

    def test_wrong_stale_unqualified_or_foreign_azure_run_fails(self):
        mutations = [lambda r: r.update(run_attempt=3), lambda r: r.update(status='in_progress'),
                     lambda r: r.update(conclusion='failure'), lambda r: r.update(head_sha='b'*40),
                     lambda r: r.update(event='push'), lambda r: r.update(head_branch='other'),
                     lambda r: r.update(path='.github/workflows/ci.yml'), lambda r: r.update(name='wrong'),
                     lambda r: r['head_repository'].update(full_name='other/repo'),
                     lambda r: r['repository'].update(full_name='SelfMadeSE/service-road'),
                     lambda r: r['actor'].update(id=1), lambda r: r['triggering_actor'].update(login='other')]
        for mutate in mutations:
            event, env, data = fixture()
            mutate(data['/actions/runs/7'])
            with self.assertRaises(ValueError):
                setup.qualify(event, env, data.__getitem__)

    def test_missing_expired_wrong_or_ambiguous_receipt_artifact_fails(self):
        for change in ({'expired': True}, {'digest': ''}, {'id': 0}, {'name': 'other'}):
            event, env, data = fixture()
            data['/actions/runs/7/artifacts?per_page=100']['artifacts'][0].update(change)
            with self.assertRaises(ValueError):
                setup.qualify(event, env, data.__getitem__)
        event, env, data = fixture()
        rows = data['/actions/runs/7/artifacts?per_page=100']['artifacts']
        rows.append(copy.deepcopy(rows[0]))
        with self.assertRaises(ValueError):
            setup.qualify(event, env, data.__getitem__)

    def test_receipt_must_match_exact_run_origin_app_and_auth_boundary(self):
        setup.verify_receipt(receipt(), selection())
        for field, value in [('schemaVersion', True), ('armQualified', False), ('repository', 'other/repo'),
                             ('sourceCommit', 'b'*40), ('githubRunId', 8), ('githubRunAttempt', 3),
                             ('azureOrigin', ORIGIN.replace('fixture', 'guessed')), ('appResourceId', setup.APP_ID.replace('daw-wus3', 'music-wus3')),
                             ('publicOrigin', 'https://pr-1.serviceroad-daw.pages.dev'), ('accessIssuer', 'https://other.cloudflareaccess.com'),
                             ('accessAudience', 'c'*64), ('providerDispatchEnabled', True), ('composerDispatchEnabled', True), ('performanceDispatchEnabled', True), ('transcriptionDispatchEnabled', True), ('transcriptionDispatchEnabled', 'false'), ('transcriptionDispatchEnabled', None), ('readyRevision', '')]:
            record = receipt()
            record[field] = value
            with self.subTest(field=field), self.assertRaises(ValueError):
                setup.verify_receipt(record, selection())

    def test_receipt_zip_digest_path_count_size_and_symlink(self):
        def archive(name='cpu-runtime.json', mode=stat.S_IFREG | 0o600, extra=False, data=None):
            buffer = io.BytesIO()
            with zipfile.ZipFile(buffer, 'w') as z:
                member = zipfile.ZipInfo(name)
                member.external_attr = mode << 16
                z.writestr(member, json.dumps(receipt()) if data is None else data)
                if extra:
                    z.writestr('second', '{}')
            return buffer.getvalue()
        data = archive()
        digest = 'sha256:' + hashlib.sha256(data).hexdigest()
        self.assertEqual(setup.read_receipt(data, digest), receipt())
        with self.assertRaises(ValueError):
            setup.read_receipt(data, 'sha256:' + '0'*64)
        for data in (archive(name='../cpu-runtime.json'), archive(mode=stat.S_IFLNK | 0o777), archive(extra=True), archive(data='x'*16385)):
            with self.assertRaises(ValueError):
                setup.read_receipt(data, 'sha256:' + hashlib.sha256(data).hexdigest())

    def test_download_keeps_token_off_signed_blob_request(self):
        with patch.object(setup, 'request', side_effect=[(302, {'Location': 'https://blob.example/receipt'}, b''), (200, {}, b'zip')]) as request, patch.object(setup, 'read_receipt', return_value=receipt()):
            setup.download_receipt(selection())
        self.assertEqual(request.call_args_list[0].kwargs, {'token': True})
        self.assertEqual(request.call_args_list[1].kwargs, {'limit': 1024*1024})


class ConfigurationTests(unittest.TestCase):
    def test_exact_patch_contains_only_two_plain_text_root_bindings(self):
        before = project()
        before['deployment_configs']['preview']['env_vars'] = {'PRESERVE_SECRET': {'type': 'secret_text', 'value': SECRET}}
        original = copy.deepcopy(before)
        payload = setup.configuration_patch(before, ORIGIN)
        self.assertEqual(payload, {'deployment_configs': {'production': {'env_vars': pages.root_bindings(ORIGIN)}}})
        self.assertNotIn(SECRET, json.dumps(payload))
        self.assertEqual(before, original)

    def test_wrong_project_and_delivery_owner_fail_before_patch(self):
        for field, value in [('id', 'other'), ('name', 'service-road'), ('subdomain', 'other.pages.dev'),
                             ('production_branch', 'other'), ('source', {'type': 'github'})]:
            before = project()
            before[field] = value
            resource = Mock(return_value=before)
            with self.assertRaises(ValueError):
                setup.configure(selection(), resource)
            self.assertEqual(resource.call_count, 1)

    def test_invalid_origin_never_reads_or_writes_cloudflare(self):
        for origin in ('', None, 'http://' + ORIGIN[8:], ORIGIN + '/', ORIGIN + ':443', ORIGIN + '?x=1', ORIGIN + '#x',
                       ORIGIN.replace('https://', 'https://user:password@'), ORIGIN.replace('westus3', 'eastus'),
                       ORIGIN.replace('ca-serviceroad-control-api', 'ca-serviceroad-yue2-gpu'), ORIGIN + '.evil.com',
                       'https://localhost', 'https://127.0.0.1', ORIGIN.upper(), ORIGIN + '\n'):
            chosen = selection()
            chosen['azureOrigin'] = origin
            resource = Mock()
            with self.subTest(origin=origin), self.assertRaises(ValueError):
                setup.configure(chosen, resource)
            resource.assert_not_called()

    def test_unknown_conflicting_secret_or_malformed_bindings_are_not_overwritten(self):
        for env_vars in ({'UNKNOWN': {'type': 'secret_text', 'value': SECRET}}, {'CONTROL_API_ORIGIN': {'type': 'secret_text', 'value': SECRET}},
                         {'CONTROL_PUBLIC_ORIGIN': {'type': 'plain_text', 'value': 'https://other.pages.dev'}}, [], 'bad'):
            before = project()
            before['deployment_configs']['production']['env_vars'] = env_vars
            resource = Mock(return_value=before)
            with self.assertRaises(ValueError) as caught:
                setup.configure(selection(), resource)
            self.assertNotIn(SECRET, str(caught.exception))
            self.assertEqual(resource.call_count, 1)

    def test_patch_and_fresh_get_preserve_every_other_field_and_preview(self):
        before = project()
        before['deployment_configs']['preview']['env_vars'] = {'KEEP': {'type': 'plain_text', 'value': 'unchanged'}}
        after = copy.deepcopy(before)
        after['deployment_configs']['production']['env_vars'] = pages.root_bindings(ORIGIN)
        after['modified_on'] = 'new-time'
        resource = Mock(side_effect=[before, {'not_a_receipt': True}, after])
        result = setup.configure(selection(), resource)
        self.assertEqual([call.args for call in resource.call_args_list], [('',), ('',), ('',)])
        self.assertEqual(resource.call_args_list[1].kwargs['payload'], setup.configuration_patch(before, ORIGIN))
        self.assertTrue(result['bindingsVerified'])
        self.assertFalse(result['authenticatedWebAcceptance'])
        self.assertFalse(result['deploymentGatesChanged'])

    def test_idempotent_exact_setup_does_not_patch_and_still_reads_back(self):
        before = project()
        before['deployment_configs']['production']['env_vars'] = pages.root_bindings(ORIGIN)
        resource = Mock(side_effect=[before, copy.deepcopy(before)])
        setup.configure(selection(), resource)
        self.assertEqual(resource.call_count, 2)
        self.assertTrue(all(not call.kwargs for call in resource.call_args_list))

    def test_missing_mismatched_or_drifted_readback_fails_closed(self):
        mutations = [lambda p: p['deployment_configs']['production'].update(env_vars={}),
                     lambda p: p['deployment_configs']['production']['env_vars']['CONTROL_API_ORIGIN'].update(value=ORIGIN.replace('fixture', 'wrong')),
                     lambda p: p['deployment_configs']['preview'].update(fail_open=True),
                     lambda p: p['deployment_configs']['preview'].update(env_vars={'unexpected': {}}),
                     lambda p: p['build_config'].update(build_command='unexpected'), lambda p: p.update(unknown_setting={'preserve': False})]
        for mutate in mutations:
            before = project()
            after = copy.deepcopy(before)
            after['deployment_configs']['production']['env_vars'] = pages.root_bindings(ORIGIN)
            mutate(after)
            with self.assertRaises(ValueError):
                setup.configure(selection(), Mock(side_effect=[before, after, after]))

    def test_normal_release_preflight_requires_exact_approved_bindings(self):
        before = project()
        with self.assertRaises(ValueError):
            pages.preflight(before, ORIGIN)
        before['deployment_configs']['production']['env_vars'] = pages.root_bindings(ORIGIN)
        pages.preflight(before, ORIGIN)
        for origin in ('', ORIGIN.replace('fixture', 'wrong')):
            with self.assertRaises(ValueError):
                pages.preflight(before, origin)


    def test_successful_production_deployment_must_carry_exact_bindings(self):
        url = 'https://abc123.serviceroad-daw.pages.dev'
        selected = {'tested_commit': COMMIT, 'branch': 'main'}
        record = {'id': '12345678-1234-1234-1234-123456789abc', 'url': url, 'environment': 'production',
                  'deployment_trigger': {'metadata': {'commit_hash': COMMIT, 'branch': 'main'}},
                  'latest_stage': {'name': 'deploy', 'status': 'success'}, 'env_vars': pages.root_bindings(ORIGIN)}
        self.assertTrue(pages.verify(record, selected, url, ORIGIN))
        record['env_vars']['CONTROL_PUBLIC_ORIGIN']['value'] = 'https://other.pages.dev'
        with self.assertRaises(ValueError):
            pages.verify(record, selected, url, ORIGIN)


class TransportTests(unittest.TestCase):
    def test_wrong_account_project_path_fail_without_network_or_credentials(self):
        for key, value in [('CLOUDFLARE_ACCOUNT_ID', 'wrong'), ('CLOUDFLARE_PAGES_PROJECT', 'other')]:
            with patch.dict(os.environ, {key: value}, clear=True), patch.object(pages.urllib.request, 'build_opener') as opener, self.assertRaises(ValueError):
                pages.fetch_resource('')
            opener.assert_not_called()
        with patch.object(pages.urllib.request, 'build_opener') as opener, self.assertRaises(ValueError):
            pages.fetch_resource('/../../other')
        opener.assert_not_called()

    def test_patch_goes_only_to_exact_project_and_redirects_are_disabled(self):
        response = Mock()
        response.__enter__ = Mock(return_value=response)
        response.__exit__ = Mock(return_value=False)
        response.status = 200
        response.read.return_value = b'{"success":true,"result":{}}'
        opener = Mock()
        opener.open.return_value = response
        with patch.dict(os.environ, {'CLOUDFLARE_API_TOKEN': SECRET}, clear=True), patch.object(pages.urllib.request, 'build_opener', return_value=opener) as builder:
            pages.fetch_resource('', payload=setup.configuration_patch(project(), ORIGIN))
        request = opener.open.call_args.args[0]
        self.assertEqual(request.full_url, pages.BASE)
        self.assertEqual(request.method, 'PATCH')
        self.assertEqual(request.headers['Authorization'], 'Bearer ' + SECRET)
        self.assertNotIn(SECRET.encode(), request.data)
        self.assertIsNone(builder.call_args.args[0]().redirect_request(None, None, 302, '', {}, 'https://evil.example'))

    def test_http_url_and_malformed_response_errors_do_not_echo_credentials(self):
        errors = [urllib.error.HTTPError(pages.BASE, 403, SECRET, {}, io.BytesIO(SECRET.encode())), urllib.error.URLError(SECRET)]
        for error in errors:
            with patch.dict(os.environ, {'CLOUDFLARE_API_TOKEN': SECRET}, clear=True), patch.object(pages.urllib.request, 'build_opener') as builder:
                builder.return_value.open.side_effect = error
                with self.assertRaises(RuntimeError) as caught:
                    pages.fetch_resource('')
            self.assertNotIn(SECRET, str(caught.exception))

    def test_malformed_or_oversize_responses_are_redacted(self):
        for data in (SECRET.encode(), b'x' * (4 * 1024 * 1024 + 1)):
            response = Mock()
            response.__enter__ = Mock(return_value=response)
            response.__exit__ = Mock(return_value=False)
            response.status = 200
            response.read.return_value = data
            with patch.dict(os.environ, {'CLOUDFLARE_API_TOKEN': SECRET}, clear=True), patch.object(pages.urllib.request, 'build_opener') as builder:
                builder.return_value.open.return_value = response
                with self.assertRaises(RuntimeError) as caught:
                    pages.fetch_resource('')
            self.assertNotIn(SECRET, str(caught.exception))

    def test_credentialed_cli_never_prints_raw_exception_or_response(self):
        with tempfile.TemporaryDirectory() as temp:
            path = Path(temp) / 'selection.json'
            path.write_text(json.dumps(selection()))
            stdout, stderr = io.StringIO(), io.StringIO()
            with patch.object(sys, 'argv', ['configure_root.py', 'apply', str(path)]), patch.object(pages, 'fetch_resource', side_effect=RuntimeError(SECRET)), contextlib.redirect_stdout(stdout), contextlib.redirect_stderr(stderr), self.assertRaises(SystemExit) as caught:
                runpy.run_path(str(Path(setup.__file__)), run_name='__main__')
            self.assertNotIn(SECRET, stdout.getvalue() + stderr.getvalue() + str(caught.exception))
            self.assertIn('failed closed', str(caught.exception))


if __name__ == '__main__':
    unittest.main()
