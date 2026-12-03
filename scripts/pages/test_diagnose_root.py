import copy
import io
import json
import os
import unittest
from unittest.mock import Mock, patch
import urllib.error

import diagnose_root as diag
from verify_deployment import root_bindings

NEW = 'd' * 40
ID = 'abe5ea71-1111-2222-3333-444444444444'
SECRET = 'sentinel-secret-never-log'


def fixture():
    event = {'repository': {'full_name': diag.REPO}, 'sender': {'login': 'SelfMadeSE', 'id': 273175456},
             'inputs': {'mode': 'diagnose-root', 'source_commit': NEW, 'tested_commit': diag.DEPLOYED_COMMIT,
                        'ci_run_id': str(diag.CI_RUN), 'ci_run_attempt': '1'}}
    env = {'GITHUB_EVENT_NAME': 'workflow_dispatch', 'GITHUB_REPOSITORY': diag.REPO, 'GITHUB_ACTOR': 'SelfMadeSE',
           'GITHUB_ACTOR_ID': '273175456', 'GITHUB_TRIGGERING_ACTOR': 'SelfMadeSE', 'GITHUB_REF': 'refs/heads/main',
           'GITHUB_SHA': NEW, 'PAGES_PRODUCTION_CONTROL_API_ORIGIN': diag.ORIGIN,
           'PAGES_ROOT_ACCESS_AUDIENCE': diag.ROOT_AUDIENCE, 'PAGES_PREVIEW_ACCESS_AUDIENCE': diag.PREVIEW_AUDIENCE}
    data = {'/branches/main': {'commit': {'sha': NEW}}, '/collaborators/SelfMadeSE/permission': {'permission': 'admin', 'user': {'id': 273175456}},
            '/actions/runs/' + str(diag.CI_RUN): {'id': diag.CI_RUN, 'run_attempt': 1, 'status': 'completed', 'conclusion': 'success',
                'repository': {'full_name': diag.REPO}, 'head_repository': {'full_name': diag.REPO},
                'path': '.github/workflows/ci.yml', 'name': 'CI Test & Build', 'event': 'push', 'head_branch': 'main', 'head_sha': diag.DEPLOYED_COMMIT},
            '/actions/runs/' + str(diag.CI_RUN) + '/artifacts?per_page=100': {'artifacts': [{'id': diag.ARTIFACT_ID,
                'name': f'tested-pages-{diag.CI_RUN}-1', 'digest': diag.ARTIFACT_DIGEST, 'expired': False}]}}
    return event, env, data


def selection():
    e, v, d = fixture()
    return diag.qualify(e, v, d.__getitem__)


def project():
    return {'id': diag.PROJECT_ID, 'name': diag.PROJECT, 'source': None, 'production_branch': 'main',
            'subdomain': 'serviceroad-daw.pages.dev', 'canonical_deployment': deployment(), 'deployment_configs': {
            lane: {'fail_open': False, 'compatibility_date': '2026-10-01',
                   'env_vars': root_bindings(diag.ORIGIN) if lane == 'production' else {}} for lane in ('production', 'preview')}}


def deployment():
    return {'id': ID, 'project_id': diag.PROJECT_ID, 'project_name': diag.PROJECT, 'url': diag.DEPLOYMENT_URL,
            'deployment_trigger': {'metadata': {'commit_hash': diag.DEPLOYED_COMMIT, 'branch': 'main'}},
            'environment': 'production', 'latest_stage': {'name': 'deploy', 'status': 'success'},
            'env_vars': root_bindings(diag.ORIGIN), 'unlogged_secret': SECRET}


def trace(label='fixture', status=200, result='OK'):
    return {'request': label, 'httpStatus': status, 'errorCodes': [] if status == 200 else [8000000],
            'result': result, 'pagination': {'count': 1, 'total_count': 1, 'page': 1, 'per_page': 20, 'total_pages': 1}}


def resources(*, per100=None, default=None, detail=None, page_trace=None):
    return Mock(side_effect=[(project(), trace()),
        (deployment() if per100 == 'invalid' else [deployment()] if per100 is None else per100, trace()),
        ([deployment()] if default is None else default, page_trace or trace()),
        (deployment() if detail is None else detail, trace()), (project(), trace())])


class QualificationTests(unittest.TestCase):
    def test_current_trusted_workflow_and_historical_deployed_sha_are_distinct(self):
        s = selection()
        self.assertEqual(s['trustedWorkflowCommit'], NEW)
        self.assertEqual(s['deployedCommit'], diag.DEPLOYED_COMMIT)
        self.assertNotEqual(s['trustedWorkflowCommit'], s['deployedCommit'])

    def test_owner_admin_repository_branch_workflow_main_and_pinned_inputs(self):
        changes = [lambda e,v,d:e['sender'].update(id=1), lambda e,v,d:v.update(GITHUB_ACTOR='other'),
                   lambda e,v,d:v.update(GITHUB_ACTOR_ID='1'), lambda e,v,d:v.update(GITHUB_TRIGGERING_ACTOR='other'),
                   lambda e,v,d:v.update(GITHUB_REPOSITORY='SelfMadeSE/service-road'), lambda e,v,d:v.update(GITHUB_EVENT_NAME='push'),
                   lambda e,v,d:v.update(GITHUB_REF='refs/heads/review'), lambda e,v,d:v.update(GITHUB_SHA='b'*40),
                   lambda e,v,d:e['inputs'].update(source_commit=diag.DEPLOYED_COMMIT), lambda e,v,d:e['inputs'].update(tested_commit=NEW),
                   lambda e,v,d:e['inputs'].update(ci_run_id='7'), lambda e,v,d:e['inputs'].update(ci_run_attempt='2'),
                   lambda e,v,d:e['inputs'].update(mode='promote'), lambda e,v,d:d['/collaborators/SelfMadeSE/permission'].update(permission='write'),
                   lambda e,v,d:v.update(PAGES_PREVIEW_DEPLOY_ENABLED='true'), lambda e,v,d:v.update(PAGES_ROOT_ACCESS_AUDIENCE='b'*64)]
        for change in changes:
            e,v,d = fixture(); change(e,v,d)
            with self.assertRaises(ValueError): diag.qualify(e,v,d.__getitem__)

    def test_wrong_original_ci_and_artifact_rejected(self):
        changes = [{'status':'in_progress'}, {'conclusion':'failure'}, {'run_attempt':2}, {'head_sha':NEW},
                   {'event':'workflow_dispatch'}, {'head_branch':'other'}, {'path':'.github/workflows/deploy-azure.yml'}]
        for change in changes:
            e,v,d=fixture(); d['/actions/runs/'+str(diag.CI_RUN)].update(change)
            with self.assertRaises(ValueError): diag.qualify(e,v,d.__getitem__)
        for change in ({'id':1},{'digest':'sha256:'+'0'*64},{'expired':True}):
            e,v,d=fixture(); d['/actions/runs/'+str(diag.CI_RUN)+'/artifacts?per_page=100']['artifacts'][0].update(change)
            with self.assertRaises(ValueError): diag.qualify(e,v,d.__getitem__)


class ReadbackTests(unittest.TestCase):
    def test_exact_readonly_gets_verify_current_root_without_claiming_old_run_success(self):
        get=resources(); r=diag.diagnose(selection(),get)
        self.assertTrue(r['rootDeploymentVerified'])
        self.assertTrue(r['originalPromotionRunRemainsFailed'])
        self.assertFalse(r['authenticatedWebAcceptance'])
        self.assertFalse(r['mutationsPerformed'])
        self.assertEqual(r['deployment']['commit'],diag.DEPLOYED_COMMIT)
        self.assertEqual([c.args[0] for c in get.call_args_list],['','/deployments?per_page=100','/deployments','/deployments/'+ID,''])
        self.assertNotIn(SECRET,json.dumps(r))
        self.assertEqual(r['diagnosis'],'ORIGINAL_FAILURE_NOT_REPRODUCED')

    def test_bad_query_can_be_diagnosed_without_reupload_or_weakening_verification(self):
        get=Mock(side_effect=[(project(),trace()),(None,trace('deployments_per_page_100',400,'API_ERROR')),
                             ([deployment()],trace()),(deployment(),trace()),(project(),trace())])
        r=diag.diagnose(selection(),get)
        self.assertTrue(r['rootDeploymentVerified'])
        self.assertEqual(r['diagnosis'],'PER_PAGE_100_API_ERROR_DEFAULT_SUCCEEDED')
        self.assertEqual(r['requests'][1]['httpStatus'],400)
        self.assertEqual(r['requests'][1]['errorCodes'],[8000000])

    def test_transport_or_bad_response_is_not_misreported_as_api_rejection(self):
        for code in ('TRANSPORT_ERROR','INVALID_JSON','INVALID_ENVELOPE','RESPONSE_TOO_LARGE'):
            get=Mock(side_effect=[(project(),trace()),(None,trace('deployments_per_page_100',None,code)),
                                 ([deployment()],trace()),(deployment(),trace()),(project(),trace())])
            r=diag.diagnose(selection(),get)
            self.assertTrue(r['rootDeploymentVerified'])
            self.assertEqual(r['perPage100Verifier'],code)
            self.assertEqual(r['diagnosis'],'PER_PAGE_100_REQUEST_OR_RESPONSE_FAILURE_DEFAULT_SUCCEEDED')

    def test_wrong_project_binding_or_fail_open_stops_before_listing(self):
        for mutate in (lambda p:p.update(id='other'),lambda p:p['deployment_configs']['production'].update(env_vars={}),
                       lambda p:p['deployment_configs']['preview'].update(fail_open=True)):
            p=project();mutate(p);get=Mock(return_value=(p,trace()))
            r=diag.diagnose(selection(),get)
            self.assertEqual(get.call_count,1)
            self.assertEqual(r['failure'],'PROJECT_OR_BINDINGS_UNVERIFIED')

    def test_missing_ambiguous_or_unsafe_list_identity_does_not_get_a_deployment(self):
        for rows in ([],[deployment(),deployment()],[{'url':diag.DEPLOYMENT_URL,'id':'../secrets'}],{},[{'url':None}], [deployment()]*101):
            get=resources(default=rows);r=diag.diagnose(selection(),get)
            self.assertFalse(r['rootDeploymentVerified'])
            self.assertEqual(get.call_count,3)

    def test_incomplete_default_listing_cannot_be_claimed_verified(self):
        for pagination in ({},{'total_pages':2},{'total_count':2},{'page':2,'total_pages':1},{'count':2,'total_pages':1}):
            t=trace();t['pagination']=pagination
            r=diag.diagnose(selection(),resources(page_trace=t))
            self.assertFalse(r['rootDeploymentVerified'])
            self.assertEqual(r['failure'],'LIST_COMPLETENESS_UNVERIFIED')

    def test_wrong_commit_branch_environment_binding_stage_or_project_rejected(self):
        cases=[(lambda d:d['deployment_trigger']['metadata'].update(commit_hash=NEW),'DEPLOYMENT_COMMIT_BRANCH_MISMATCH'),
               (lambda d:d['deployment_trigger']['metadata'].update(branch='preview'),'DEPLOYMENT_COMMIT_BRANCH_MISMATCH'),
               (lambda d:d.update(environment='preview'),'DEPLOYMENT_ENVIRONMENT_MISMATCH'),
               (lambda d:d.update(env_vars={}), 'DEPLOYMENT_BINDINGS_MISMATCH'),
               (lambda d:d['latest_stage'].update(status='active'),'NOT_TERMINAL'),
               (lambda d:d['latest_stage'].update(status='failure'),'DEPLOYMENT_FAILED'),
               (lambda d:d.update(project_id='other'),'DEPLOYMENT_PROJECT_IDENTITY_MISMATCH')]
        for mutate,code in cases:
            d=deployment();mutate(d);r=diag.diagnose(selection(),resources(detail=d))
            self.assertFalse(r['rootDeploymentVerified'])
            self.assertEqual(r['failure'],code)

    def test_detail_differs_from_listing_is_labeled_as_contract_difference(self):
        listed=deployment();listed['env_vars']={}
        r=diag.diagnose(selection(),resources(per100=[listed],default=[listed]))
        self.assertTrue(r['rootDeploymentVerified'])
        self.assertEqual(r['diagnosis'],'LIST_DETAIL_VERIFIER_RESULTS_DIFFER')

    def test_historical_success_is_not_current_root_success(self):
        for canonical in (None, {}, {**deployment(), 'id':'bbbbbbbb-1111-2222-3333-444444444444'},
                          {**deployment(), 'url':'https://other.serviceroad-daw.pages.dev'}):
            fresh=project();fresh['canonical_deployment']=canonical
            get=Mock(side_effect=[(project(),trace()),([deployment()],trace()),([deployment()],trace()),(deployment(),trace()),(fresh,trace())])
            r=diag.diagnose(selection(),get)
            self.assertTrue(r['historicalDeploymentVerified'])
            self.assertFalse(r['rootDeploymentVerified'])
            self.assertFalse(r['canonicalCurrentRootMatches'])
            self.assertEqual(r['failure'],'CURRENT_ROOT_CANONICAL_DEPLOYMENT_UNVERIFIED')

    def test_fresh_project_binding_drift_cannot_qualify_root(self):
        fresh=project();fresh['deployment_configs']['production']['env_vars']={}
        get=Mock(side_effect=[(project(),trace()),([deployment()],trace()),([deployment()],trace()),(deployment(),trace()),(fresh,trace())])
        r=diag.diagnose(selection(),get)
        self.assertTrue(r['historicalDeploymentVerified'])
        self.assertFalse(r['rootDeploymentVerified'])
        self.assertEqual(r['failure'],'CURRENT_ROOT_PROJECT_OR_BINDINGS_UNVERIFIED')

    def test_malformed_detail_metadata_and_stage_retain_redacted_failure_output(self):
        for field in ('deployment_trigger','latest_stage','env_vars'):
            d=deployment();d[field]=None
            r=diag.diagnose(selection(),resources(detail=d))
            self.assertFalse(r['rootDeploymentVerified'])
            self.assertIn(r['failure'],('INVALID_RECORD','DEPLOYMENT_COMMIT_BRANCH_MISMATCH','DEPLOYMENT_BINDINGS_MISMATCH'))
            self.assertNotIn(SECRET,json.dumps(r))
        d=deployment();d['deployment_trigger']['metadata']={'commit_hash':None,'branch':None}
        self.assertEqual(diag.diagnose(selection(),resources(detail=d))['failure'],'DEPLOYMENT_COMMIT_BRANCH_MISMATCH')

    def test_wrong_selection_rejected_before_cloudflare(self):
        for key,value in [('deploymentUrl','https://other.pages.dev'),('deployedCommit',NEW),('repository','other/repo'),('tested_commit',NEW)]:
            s=selection();s[key]=value;get=Mock()
            with self.assertRaises(ValueError):diag.diagnose(s,get)
            get.assert_not_called()


class TransportTests(unittest.TestCase):
    def response(self,envelope,status=200):
        r=Mock();r.__enter__=Mock(return_value=r);r.__exit__=Mock(return_value=False);r.status=status
        r.read.return_value=json.dumps(envelope).encode();return r

    def test_get_only_fixed_account_paths_no_redirects_and_no_secret_output(self):
        response=self.response({'success':True,'result':project(),'result_info':{'page':1,'total_pages':1,'secret':SECRET}})
        with patch.dict(os.environ,{'CLOUDFLARE_API_TOKEN':SECRET},clear=True),patch.object(diag.urllib.request,'build_opener') as builder:
            builder.return_value.open.return_value=response
            _,t=diag.get_resource('/deployments','deployments_default')
            request=builder.return_value.open.call_args.args[0]
            self.assertEqual(request.full_url,diag.BASE+'/deployments')
            self.assertEqual(request.method,'GET');self.assertIsNone(request.data)
            self.assertIsNone(builder.call_args.args[0]().redirect_request(None,None,302,'',{},'https://evil.example'))
        self.assertNotIn(SECRET,json.dumps(t))
        for suffix in ('/secrets','/deployments/../secrets','/deployments?per_page=20','https://evil.example'):
            with self.assertRaises(ValueError):diag.get_resource(suffix,'rejected')

    def test_http_status_and_numeric_codes_only_no_raw_error_messages(self):
        body=json.dumps({'success':False,'errors':[{'code':8000000,'message':SECRET},{'code':SECRET}]}).encode()
        error=urllib.error.HTTPError(diag.BASE,400,SECRET,{},io.BytesIO(body))
        with patch.dict(os.environ,{'CLOUDFLARE_API_TOKEN':SECRET},clear=True),patch.object(diag.urllib.request,'build_opener') as builder:
            builder.return_value.open.side_effect=error
            value,t=diag.get_resource('/deployments?per_page=100','deployments_per_page_100')
        self.assertIsNone(value);self.assertEqual(t['httpStatus'],400);self.assertEqual(t['errorCodes'],[8000000]);self.assertNotIn(SECRET,json.dumps(t))

    def test_transport_and_malformed_response_are_safely_labeled(self):
        with patch.dict(os.environ,{'CLOUDFLARE_API_TOKEN':SECRET},clear=True),patch.object(diag.urllib.request,'build_opener') as builder:
            builder.return_value.open.side_effect=urllib.error.URLError(SECRET)
            _,t=diag.get_resource('','project');self.assertEqual(t['result'],'TRANSPORT_ERROR');self.assertNotIn(SECRET,json.dumps(t))
        response=self.response({});response.read.return_value=SECRET.encode()
        with patch.dict(os.environ,{'CLOUDFLARE_API_TOKEN':SECRET},clear=True),patch.object(diag.urllib.request,'build_opener') as builder:
            builder.return_value.open.return_value=response
            _,t=diag.get_resource('','project');self.assertEqual(t['result'],'INVALID_JSON');self.assertNotIn(SECRET,json.dumps(t))

    def test_wrong_account_or_project_never_reads_credentials_or_network(self):
        for key in ('CLOUDFLARE_ACCOUNT_ID','CLOUDFLARE_PAGES_PROJECT'):
            with patch.dict(os.environ,{key:'other'},clear=True),patch.object(diag.urllib.request,'build_opener') as builder,self.assertRaises(ValueError):
                diag.get_resource('','project')
            builder.assert_not_called()


if __name__=='__main__':unittest.main()
