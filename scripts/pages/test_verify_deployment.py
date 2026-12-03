import contextlib
import copy
import io
import json
import os
from pathlib import Path
import runpy
import sys
import tempfile
import unittest
from unittest.mock import Mock, patch
import urllib.error

import verify_deployment as pages

COMMIT = 'f1434406eb5eec8a3d9161e0968730e5a74dcd4c'
ID = 'abe5ea71-e5ab-4cc5-9297-859da1afce65'
OTHER_ID = '12345678-1234-1234-1234-123456789abc'
URL = 'https://abe5ea71.serviceroad-daw.pages.dev'
ORIGIN = 'https://ca-serviceroad-control-api.yellowgrass-61f481cc.westus3.azurecontainerapps.io'
SECRET = 'fixture-secret-never-print'
SELECTED = {'tested_commit': COMMIT, 'branch': 'main'}


def deployment():
    return {'id': ID, 'url': URL, 'project_id': pages.PROJECT_ID, 'project_name': pages.PROJECT,
            'deployment_trigger': {'metadata': {'commit_hash': COMMIT, 'branch': 'main'}},
            'environment': 'production', 'latest_stage': {'name': 'deploy', 'status': 'success'},
            'env_vars': pages.root_bindings(ORIGIN)}


def project():
    return {'id': pages.PROJECT_ID, 'name': pages.PROJECT, 'source': None,
            'production_branch': 'main', 'subdomain': 'serviceroad-daw.pages.dev',
            'deployment_configs': {lane: {'fail_open': False, 'compatibility_date': '2026-10-01',
                'env_vars': pages.root_bindings(ORIGIN) if lane == 'production' else {}}
                for lane in ('production', 'preview')}, 'canonical_deployment': deployment()}


def listing(records=None, **info):
    records = [deployment()] if records is None else records
    return {'success': True, 'result': records, 'result_info': info}


def complete_listing():
    # Exact pagination shape observed by successful live diagnostic 36970836782.
    return listing(count=1, page=1, per_page=25, total_count=1, total_pages=1)


def routes(first=None):
    return {'/deployments': complete_listing() if first is None else first,
            '/deployments/' + ID: deployment(), '': project()}


def resource(data):
    return Mock(side_effect=lambda suffix, **kwargs: copy.deepcopy(data[suffix]))


class LookupTests(unittest.TestCase):
    def test_observed_default_listing_and_detail_fresh_canonical_pass(self):
        get = resource(routes())
        receipt = pages.readback(SELECTED, URL, ORIGIN, get)
        self.assertEqual(receipt, {'id': ID, 'url': URL, 'tested_commit': COMMIT, 'branch': 'main', 'status': 'success'})
        self.assertEqual([c.args[0] for c in get.call_args_list], ['/deployments', '/deployments/' + ID, ''])
        self.assertEqual(get.call_args_list[0].kwargs, {'envelope': True})

    def test_actual_400_per_page_100_regression_uses_no_per_page_request(self):
        responses = routes()
        requested = []
        def open_request(request, timeout):
            requested.append(request.full_url)
            suffix = request.full_url.removeprefix(pages.BASE)
            if suffix == '/deployments?per_page=100':
                raise urllib.error.HTTPError(request.full_url, 400, SECRET, {},
                    io.BytesIO(b'{"success":false,"errors":[{"code":8000024,"message":"redacted"}]}'))
            value = responses[suffix]
            envelope = value if suffix == '/deployments' else {'success': True, 'result': value}
            response = Mock(status=200)
            response.__enter__ = Mock(return_value=response)
            response.__exit__ = Mock(return_value=False)
            response.read.return_value = json.dumps(envelope).encode()
            return response
        with patch.dict(os.environ, {'CLOUDFLARE_API_TOKEN': SECRET}, clear=True), patch.object(pages.urllib.request, 'build_opener') as builder:
            builder.return_value.open.side_effect = open_request
            self.assertEqual(pages.readback(SELECTED, URL, ORIGIN, pages.fetch_resource)['id'], ID)
        self.assertEqual(requested, [pages.BASE + suffix for suffix in ('/deployments', '/deployments/' + ID, '')])
        self.assertFalse(any('per_page' in url for url in requested))

    def test_optional_metadata_omission_requires_exact_detail_and_canonical(self):
        for info in ({}, {'page': 1}, {'count': 1}, {'total_pages': 1}, {'total_count': 1}):
            for omit in (False, True) if not info else (False,):
                first = listing(**info)
                if omit:
                    del first['result_info']
                with self.subTest(info=info, omit=omit):
                    get = resource(routes(first))
                    self.assertEqual(pages.readback(SELECTED, URL, ORIGIN, get)['id'], ID)
                    self.assertEqual(get.call_count, 3)

    def test_list_is_candidate_only_and_detail_remains_authoritative(self):
        first = listing([{'id': ID, 'url': URL}])
        self.assertEqual(pages.readback(SELECTED, URL, ORIGIN, resource(routes(first)))['id'], ID)
        data = routes(first)
        del data['/deployments/' + ID]['env_vars']
        with self.assertRaises(ValueError):
            pages.readback(SELECTED, URL, ORIGIN, resource(data))

    def test_documented_next_page_finds_target_without_per_page_override(self):
        first = listing([{'id': OTHER_ID, 'url': 'https://12345678.serviceroad-daw.pages.dev'}],
                        count=1, page=1, per_page=1, total_count=2, total_pages=2)
        data = routes(first)
        data['/deployments?page=2'] = listing(count=1, page=2, per_page=1, total_count=2, total_pages=2)
        get = resource(data)
        self.assertEqual(pages.readback(SELECTED, URL, ORIGIN, get)['id'], ID)
        self.assertEqual([c.args[0] for c in get.call_args_list], ['/deployments', '/deployments?page=2', '/deployments/' + ID, ''])

    def test_optional_total_count_or_total_pages_alone_can_drive_pagination(self):
        for totals in ({'total_count': 2}, {'total_pages': 2}):
            data = routes(listing([{'id': OTHER_ID, 'url': 'other'}], **totals))
            data['/deployments?page=2'] = listing(**totals)
            self.assertEqual(pages.readback(SELECTED, URL, ORIGIN, resource(data))['id'], ID)

    def test_missing_target_complete_listing_retries_but_unknown_completeness_fails(self):
        for info in ({'total_count': 0}, {'total_pages': 1}, {'total_pages': 0, 'total_count': 0}):
            get = resource(routes(listing([], **info)))
            self.assertIsNone(pages.readback(SELECTED, URL, ORIGIN, get))
            self.assertEqual(get.call_count, 1)
        for info in ({}, {'page': 1}, {'count': 0}, {'per_page': 25}):
            get = resource(routes(listing([], **info)))
            with self.assertRaisesRegex(ValueError, 'incomplete'):
                pages.readback(SELECTED, URL, ORIGIN, get)
            self.assertEqual(get.call_count, 1)

    def test_present_malformed_or_inconsistent_metadata_fails_closed(self):
        mutations = [{'page': 0}, {'page': 2}, {'page': True}, {'per_page': 0}, {'per_page': '25'},
                     {'count': 0}, {'count': None}, {'total_count': 0}, {'total_count': False},
                     {'total_pages': 0}, {'total_pages': -1}, {'total_pages': '1'},
                     {'total_pages': 1, 'total_count': 2}, {'total_pages': 2, 'total_count': 1},
                     {'total_pages': 2, 'total_count': 2, 'per_page': 25}]
        for info in mutations:
            with self.subTest(info=info), self.assertRaises(ValueError):
                pages.lookup_deployment(URL, resource(routes(listing(**info))))
        for first in (None, [], {'result': None}, {'result': [], 'result_info': None}):
            # A malformed API envelope is rejected by transport, or by lookup.
            with self.subTest(first=first), self.assertRaises(ValueError):
                pages.lookup_deployment(URL, Mock(return_value=first))

    def test_changed_totals_wrong_page_empty_intermediate_or_repeated_id_fail(self):
        first = listing([{'id': OTHER_ID, 'url': 'other'}], page=1, per_page=1, total_count=2, total_pages=2)
        bad_seconds = [listing(page=1), listing([], page=2, total_pages=3), listing(page=2, total_count=3),
                       listing(page=2, per_page=25), listing([{'id': OTHER_ID, 'url': URL}], page=2)]
        for second in bad_seconds:
            data = routes(first)
            data['/deployments?page=2'] = second
            with self.subTest(second=second), self.assertRaises(ValueError):
                pages.lookup_deployment(URL, resource(data))

    def test_same_page_and_cross_page_ambiguous_url_fail(self):
        other = {**deployment(), 'id': OTHER_ID}
        with self.assertRaisesRegex(ValueError, 'ambiguous'):
            pages.lookup_deployment(URL, resource(routes(listing([deployment(), other]))))
        data = routes(listing(total_pages=2))
        data['/deployments?page=2'] = listing([other], total_pages=2)
        with self.assertRaisesRegex(ValueError, 'ambiguous'):
            pages.lookup_deployment(URL, resource(data))

    def test_records_page_and_deadline_bounds_fail_without_detail(self):
        get = Mock(return_value=listing([deployment()] * (pages.MAX_RECORDS + 1)))
        with self.assertRaisesRegex(ValueError, 'record bound'):
            pages.lookup_deployment(URL, get)
        def many(suffix, **kwargs):
            page = 1 if suffix == '/deployments' else int(suffix.split('=')[1])
            return listing([{'id': f'{page:08x}-1234-1234-1234-123456789abc', 'url': 'other'}], page=page, total_pages=pages.MAX_PAGES + 1)
        get = Mock(side_effect=many)
        with self.assertRaisesRegex(ValueError, 'page bound'):
            pages.lookup_deployment(URL, get)
        self.assertEqual(get.call_count, pages.MAX_PAGES)
        get = Mock()
        with patch.object(pages.time, 'monotonic', return_value=10), self.assertRaisesRegex(ValueError, 'deadline'):
            pages.lookup_deployment(URL, get, deadline=10)
        get.assert_not_called()

    def test_malformed_candidates_never_enter_detail_url(self):
        for candidate in (None, [], {}, {'id': '../evil', 'url': URL}, {'id': '-' * 36, 'url': URL},
                          {'id': ID, 'url': None}, {'id': None, 'url': URL}):
            get = resource(routes(listing([candidate])))
            with self.subTest(candidate=candidate), self.assertRaises(ValueError):
                pages.readback(SELECTED, URL, ORIGIN, get)
            self.assertEqual(get.call_count, 1)


class ReadbackTests(unittest.TestCase):
    def test_detail_identity_commit_branch_environment_bindings_url_must_match(self):
        mutations = [lambda d: d.update(id=OTHER_ID), lambda d: d.update(project_id='wrong'),
                     lambda d: d.update(project_name='service-road'), lambda d: d.update(url=URL + '.evil'),
                     lambda d: d['deployment_trigger']['metadata'].update(commit_hash='a'*40),
                     lambda d: d['deployment_trigger']['metadata'].update(branch='pr-1'),
                     lambda d: d.update(environment='preview'), lambda d: d.pop('env_vars'),
                     lambda d: d['env_vars']['CONTROL_PUBLIC_ORIGIN'].update(value='https://wrong.pages.dev')]
        for mutate in mutations:
            data = routes()
            mutate(data['/deployments/' + ID])
            get = resource(data)
            with self.assertRaises(ValueError):
                pages.readback(SELECTED, URL, ORIGIN, get)
            self.assertEqual(get.call_count, 2)

    def test_detail_pending_does_not_qualify_failure_or_cancellation_raise(self):
        for status in ('active', 'idle', 'failure', 'canceled'):
            data = routes()
            data['/deployments/' + ID]['latest_stage']['status'] = status
            get = resource(data)
            if status in ('failure', 'canceled'):
                with self.assertRaises(ValueError):
                    pages.readback(SELECTED, URL, ORIGIN, get)
            else:
                self.assertIsNone(pages.readback(SELECTED, URL, ORIGIN, get))
            self.assertEqual(get.call_count, 2)

    def test_fresh_project_identity_runtime_or_fail_open_change_rejects_hash_success(self):
        mutations = [lambda p: p.update(id='wrong'), lambda p: p.update(name='service-road'),
                     lambda p: p.update(source={'type': 'github'}), lambda p: p.update(production_branch='other'),
                     lambda p: p.update(subdomain='other.pages.dev'),
                     lambda p: p['deployment_configs']['production'].update(env_vars={}),
                     lambda p: p['deployment_configs']['production'].update(fail_open=True),
                     lambda p: p['deployment_configs']['preview'].update(fail_open=True),
                     lambda p: p['deployment_configs']['preview'].update(compatibility_date='2026-01-01')]
        for mutate in mutations:
            data = routes()
            mutate(data[''])
            with self.assertRaises(ValueError):
                pages.readback(SELECTED, URL, ORIGIN, resource(data))

    def test_canonical_root_must_match_all_deployed_fields_after_detail(self):
        mutations = [lambda c: c.update(id=OTHER_ID), lambda c: c.update(url=URL + '.evil'),
                     lambda c: c.update(project_id='wrong'), lambda c: c.update(project_name='service-road'),
                     lambda c: c['deployment_trigger']['metadata'].update(commit_hash='b'*40),
                     lambda c: c['deployment_trigger']['metadata'].update(branch='pr-1'),
                     lambda c: c.update(environment='preview'), lambda c: c.update(env_vars={}),
                     lambda c: c['latest_stage'].update(name='build'),
                     lambda c: c['latest_stage'].update(status='active'),
                     lambda c: c['latest_stage'].update(status='failure')]
        for mutate in mutations:
            data = routes()
            mutate(data['']['canonical_deployment'])
            with self.assertRaises(ValueError):
                pages.readback(SELECTED, URL, ORIGIN, resource(data))
        for value in (None, [], {}):
            data = routes()
            data['']['canonical_deployment'] = value
            with self.assertRaises(ValueError):
                pages.readback(SELECTED, URL, ORIGIN, resource(data))

    def test_preview_detail_environment_remains_checked_without_production_canonical_claim(self):
        data = routes()
        data['/deployments/' + ID]['deployment_trigger']['metadata']['branch'] = 'pr-7'
        data['/deployments/' + ID]['environment'] = 'preview'
        selected = {**SELECTED, 'branch': 'pr-7'}
        self.assertEqual(pages.readback(selected, URL, ORIGIN, resource(data))['branch'], 'pr-7')
        data['/deployments/' + ID]['environment'] = 'production'
        with self.assertRaises(ValueError):
            pages.readback(selected, URL, ORIGIN, resource(data))

    def test_http_error_propagates_and_never_counts_as_pending(self):
        get = Mock(side_effect=RuntimeError('Pages API request failed, HTTP 400'))
        with self.assertRaises(RuntimeError):
            pages.readback(SELECTED, URL, ORIGIN, get)
        self.assertEqual(get.call_count, 1)

    def test_main_retries_only_pending_then_emits_safe_receipt(self):
        with tempfile.TemporaryDirectory() as temp:
            selection, log = Path(temp) / 'selection.json', Path(temp) / 'wrangler.log'
            selection.write_text(json.dumps(SELECTED))
            log.write_text('Deployment complete! ' + URL + '\n')
            receipt = {'id': ID, 'url': URL, **SELECTED, 'status': 'success'}
            stdout = io.StringIO()
            with patch.object(sys, 'argv', ['verify_deployment.py', str(selection), str(log)]), \
                 patch.object(pages, 'readback', side_effect=[None, receipt]) as read, \
                 patch.object(pages.time, 'sleep') as sleep, contextlib.redirect_stdout(stdout):
                pages.main()
            self.assertEqual(json.loads(stdout.getvalue()), receipt)
            self.assertEqual(read.call_count, 2)
            sleep.assert_called_once_with(10)


class TransportTests(unittest.TestCase):
    def test_fixed_default_page_and_strict_uuid_gets_and_no_redirects(self):
        response = Mock(status=200)
        response.__enter__ = Mock(return_value=response)
        response.__exit__ = Mock(return_value=False)
        response.read.return_value = b'{"success":true,"result":[],"result_info":{"page":1}}'
        for suffix in ('/deployments', '/deployments?page=2', '/deployments?page=20', '/deployments/' + ID):
            with patch.dict(os.environ, {'CLOUDFLARE_API_TOKEN': SECRET}, clear=True), patch.object(pages.urllib.request, 'build_opener') as builder:
                builder.return_value.open.return_value = response
                result = pages.fetch_resource(suffix, envelope=True)
                request = builder.return_value.open.call_args.args[0]
                self.assertEqual(request.full_url, pages.BASE + suffix)
                self.assertEqual(request.method, 'GET')
                self.assertIsNone(request.data)
                self.assertEqual(result['result_info'], {'page': 1})
                self.assertIsNone(builder.call_args.args[0]().redirect_request(None, None, 302, '', {}, 'https://evil.example'))

    def test_rejected_legacy_override_bad_page_paths_and_nonproject_patch_never_use_network(self):
        for suffix in ('/deployments?per_page=100', '/deployments?page=0', '/deployments?page=1',
                       '/deployments?page=21', '/deployments?page=02', '/deployments?page=2&per_page=25',
                       '/deployments/../other', '/deployments/' + '-'*36, '/deployments/' + ID + '/retry',
                       'https://evil.example', '/deployments\n'):
            with self.subTest(suffix=suffix), patch.object(pages.urllib.request, 'build_opener') as builder, self.assertRaises(ValueError):
                pages.fetch_resource(suffix)
            builder.assert_not_called()
        with patch.object(pages.urllib.request, 'build_opener') as builder, self.assertRaises(ValueError):
            pages.fetch_resource('/deployments/' + ID, payload={})
        builder.assert_not_called()

    def test_credentialed_cli_never_prints_raw_http_body_or_exception(self):
        with tempfile.TemporaryDirectory() as temp:
            selection, log = Path(temp) / 'selection.json', Path(temp) / 'wrangler.log'
            selection.write_text(json.dumps(SELECTED))
            log.write_text(URL + '\n')
            stdout, stderr = io.StringIO(), io.StringIO()
            error = urllib.error.HTTPError(pages.BASE, 400, SECRET, {}, io.BytesIO(SECRET.encode()))
            with patch.dict(os.environ, {'CLOUDFLARE_API_TOKEN': SECRET}, clear=True), \
                 patch.object(sys, 'argv', ['verify_deployment.py', str(selection), str(log)]), \
                 patch.object(pages.urllib.request, 'build_opener') as builder, \
                 contextlib.redirect_stdout(stdout), contextlib.redirect_stderr(stderr), self.assertRaises(SystemExit) as caught:
                builder.return_value.open.side_effect = error
                runpy.run_path(str(Path(pages.__file__)), run_name='__main__')
            self.assertNotIn(SECRET, stdout.getvalue() + stderr.getvalue() + str(caught.exception))
            self.assertIn('failed closed', str(caught.exception))


if __name__ == '__main__':
    unittest.main()
