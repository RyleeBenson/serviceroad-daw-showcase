"""Read-only diagnosis of the single uploaded root release; never upload or mutate."""
import json
import os
from pathlib import Path
import re
import sys
import urllib.error
import urllib.request

from release import REPO, api
from verify_deployment import ACCOUNT, BASE, PROJECT, PROJECT_ID, preflight, require, root_bindings, verify

DEPLOYED_COMMIT = 'f1434406eb5eec8a3d9161e0968730e5a74dcd4c'
DEPLOYMENT_URL = 'https://abe5ea71.serviceroad-daw.pages.dev'
ORIGIN = 'https://ca-serviceroad-control-api.yellowgrass-61f481cc.westus3.azurecontainerapps.io'
CI_RUN = 36966107120
CI_ATTEMPT = 1
ARTIFACT_ID = 11210425976
ARTIFACT_DIGEST = 'sha256:666d541fa764c85f8f3d6510c64cb6b89fcdcfa495a77b6d5b93117d5d8f11c5'
UUID = r'[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}'
ROOT_AUDIENCE = '372643bacf53e0c1ec0858976c5eb53373cace1edac697170172edf79c87544b'
PREVIEW_AUDIENCE = '8274885b2c773c14cd6863e233192c9aa8d7438ab6790e3442c1434c61ff4b76'


def qualify(event, env, get=api):
    require(env.get('GITHUB_EVENT_NAME') == 'workflow_dispatch', 'OWNER_DISPATCH_REQUIRED')
    require(env.get('GITHUB_REPOSITORY') == REPO and event.get('repository', {}).get('full_name') == REPO, 'REPOSITORY_MISMATCH')
    require(event.get('sender', {}).get('login') == 'SelfMadeSE' and event.get('sender', {}).get('id') == 273175456, 'OWNER_MISMATCH')
    require(env.get('GITHUB_ACTOR') == 'SelfMadeSE' and env.get('GITHUB_ACTOR_ID') == '273175456' and env.get('GITHUB_TRIGGERING_ACTOR') == 'SelfMadeSE', 'ACTOR_MISMATCH')
    require(env.get('GITHUB_REF') == 'refs/heads/main', 'MAIN_REQUIRED')
    inputs = event.get('inputs', {})
    require(inputs.get('mode') == 'diagnose-root', 'MODE_MISMATCH')
    current = get('/branches/main')['commit']['sha']
    require(isinstance(current, str) and re.fullmatch(r'[0-9a-f]{40}', current) is not None and current == env.get('GITHUB_SHA') == inputs.get('source_commit'), 'TRUSTED_WORKFLOW_MAIN_CHANGED')
    permission = get('/collaborators/SelfMadeSE/permission')
    require(permission.get('permission') == 'admin' and permission.get('user', {}).get('id') == 273175456, 'OWNER_ADMIN_UNVERIFIED')
    require(inputs.get('tested_commit') == DEPLOYED_COMMIT and inputs.get('ci_run_id') == str(CI_RUN) and inputs.get('ci_run_attempt') == str(CI_ATTEMPT), 'EXISTING_RELEASE_INPUT_MISMATCH')
    require(env.get('PAGES_PRODUCTION_CONTROL_API_ORIGIN') == ORIGIN, 'APPROVED_API_ORIGIN_MISMATCH')
    require(env.get('PAGES_ROOT_ACCESS_AUDIENCE') == ROOT_AUDIENCE and env.get('PAGES_PREVIEW_ACCESS_AUDIENCE') == PREVIEW_AUDIENCE, 'ACCESS_AUDIENCE_MISMATCH')
    for gate in ('DEPLOY_ENABLED', 'ACCESS_VERIFIED', 'RUNTIME_VERIFIED'):
        require(env.get('PAGES_PREVIEW_' + gate, '') in ('', 'false'), 'PREVIEW_GATE_ENABLED')
    run = get('/actions/runs/' + str(CI_RUN))
    require(run.get('id') == CI_RUN and run.get('run_attempt') == CI_ATTEMPT and run.get('status') == 'completed' and run.get('conclusion') == 'success', 'ORIGINAL_CI_UNVERIFIED')
    require(run.get('repository', {}).get('full_name') == REPO and run.get('head_repository', {}).get('full_name') == REPO, 'CI_REPOSITORY_MISMATCH')
    require(run.get('path') == '.github/workflows/ci.yml' and run.get('name') == 'CI Test & Build' and run.get('event') == 'push' and run.get('head_branch') == 'main' and run.get('head_sha') == DEPLOYED_COMMIT, 'ORIGINAL_MAIN_PUSH_CI_MISMATCH')
    rows = get('/actions/runs/' + str(CI_RUN) + '/artifacts?per_page=100')['artifacts']
    matches = [row for row in rows if row.get('name') == f'tested-pages-{CI_RUN}-{CI_ATTEMPT}']
    require(len(matches) == 1 and matches[0].get('id') == ARTIFACT_ID and matches[0].get('digest') == ARTIFACT_DIGEST and matches[0].get('expired') is False, 'ORIGINAL_CI_ARTIFACT_MISMATCH')
    # This historical release exception belongs only to readback, never promotion.
    return {'repository': REPO, 'trustedWorkflowCommit': current, 'deployedCommit': DEPLOYED_COMMIT,
            'deploymentUrl': DEPLOYMENT_URL, 'run_id': CI_RUN, 'run_attempt': CI_ATTEMPT,
            'branch': 'main', 'tested_commit': DEPLOYED_COMMIT}


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None


def get_resource(suffix, label):
    allowed = suffix in ('', '/deployments', '/deployments?per_page=100') or re.fullmatch('/deployments/' + UUID, suffix) is not None
    require(allowed, 'UNEXPECTED_API_RESOURCE')
    require(os.environ.get('CLOUDFLARE_ACCOUNT_ID', ACCOUNT) == ACCOUNT, 'ACCOUNT_MISMATCH')
    require(os.environ.get('CLOUDFLARE_PAGES_PROJECT', PROJECT) == PROJECT, 'PROJECT_MISMATCH')
    token = os.environ.get('CLOUDFLARE_API_TOKEN', '')
    require(bool(token), 'CREDENTIAL_UNAVAILABLE')
    request = urllib.request.Request(BASE + suffix, method='GET', headers={'Authorization': 'Bearer ' + token, 'Accept': 'application/json'})
    trace = {'request': label, 'httpStatus': None, 'errorCodes': [], 'result': 'TRANSPORT_ERROR'}
    try:
        try:
            response = urllib.request.build_opener(NoRedirect).open(request, timeout=30)
        except urllib.error.HTTPError as error:
            response = error
        with response:
            trace['httpStatus'] = response.code if isinstance(response, urllib.error.HTTPError) else response.status
            raw = response.read(4 * 1024 * 1024 + 1)
        if len(raw) > 4 * 1024 * 1024:
            trace['result'] = 'RESPONSE_TOO_LARGE'
            return None, trace
        try:
            envelope = json.loads(raw)
        except (ValueError, TypeError):
            trace['result'] = 'INVALID_JSON'
            return None, trace
        if not isinstance(envelope, dict):
            trace['result'] = 'INVALID_ENVELOPE'
            return None, trace
        # Cloudflare messages and raw bodies may echo data. Only integer codes survive.
        errors = envelope.get('errors', [])
        if isinstance(errors, list):
            trace['errorCodes'] = [e['code'] for e in errors[:20] if isinstance(e, dict) and type(e.get('code')) is int]
        if trace['httpStatus'] != 200 or envelope.get('success') is not True:
            trace['result'] = 'API_ERROR'
            return None, trace
        trace['result'] = 'OK'
        info = envelope.get('result_info', {})
        if isinstance(info, dict):
            trace['pagination'] = {k: info[k] for k in ('count', 'page', 'per_page', 'total_count', 'total_pages') if type(info.get(k)) is int and info[k] >= 0}
        return envelope.get('result'), trace
    except Exception:
        # No exception repr, signed URL, response body, headers or credential is logged.
        return None, trace


VERIFIER_CODES = {
    'deployment URL mismatch': 'DEPLOYMENT_URL_MISMATCH', 'invalid deployment ID': 'DEPLOYMENT_ID_INVALID',
    'deployment commit/branch mismatch': 'DEPLOYMENT_COMMIT_BRANCH_MISMATCH',
    'deployment environment mismatch': 'DEPLOYMENT_ENVIRONMENT_MISMATCH',
    'Deployed production runtime bindings mismatch': 'DEPLOYMENT_BINDINGS_MISMATCH',
    'Pages deployment failed': 'DEPLOYMENT_FAILED',
}


def verifier_result(record, selection):
    try:
        return 'VERIFIED' if verify(record, selection, DEPLOYMENT_URL, ORIGIN) else 'NOT_TERMINAL'
    except ValueError as error:
        return VERIFIER_CODES.get(str(error), 'VALIDATION_ERROR')
    except Exception:
        return 'INVALID_RECORD'


def match_count(records):
    if not isinstance(records, list) or len(records) > 100:
        return None
    return sum(1 for r in records if isinstance(r, dict) and isinstance(r.get('url'), str) and r['url'].rstrip('/') == DEPLOYMENT_URL)


def request_failure(trace):
    code = trace.get('result')
    return code if code in ('API_ERROR', 'TRANSPORT_ERROR', 'RESPONSE_TOO_LARGE', 'INVALID_JSON', 'INVALID_ENVELOPE') else 'REQUEST_FAILED'


def target_record(records):
    if not isinstance(records, list):
        return None
    if len(records) > 100:
        return None
    matches = [r for r in records if isinstance(r, dict) and isinstance(r.get('url'), str) and r['url'].rstrip('/') == DEPLOYMENT_URL]
    return matches[0] if len(matches) == 1 else None


def complete_listing(records, trace):
    if not isinstance(records, list) or len(records) > 100:
        return False
    info = trace.get('pagination', {})
    if not isinstance(info, dict):
        return False
    if info.get('page', 1) != 1 or info.get('total_pages', 1) != 1:
        return False
    if info.get('count', len(records)) != len(records) or info.get('total_count', len(records)) != len(records):
        return False
    return info.get('total_pages') == 1 or info.get('total_count') == len(records)


def diagnose(selection, get=get_resource):
    require(selection.get('repository') == REPO and selection.get('deployedCommit') == selection.get('tested_commit') == DEPLOYED_COMMIT and
            selection.get('deploymentUrl') == DEPLOYMENT_URL and selection.get('branch') == 'main' and selection.get('run_id') == CI_RUN and selection.get('run_attempt') == CI_ATTEMPT, 'SELECTION_MISMATCH')
    require(isinstance(selection.get('trustedWorkflowCommit'), str) and re.fullmatch(r'[0-9a-f]{40}', selection['trustedWorkflowCommit']) is not None, 'WORKFLOW_SHA_INVALID')
    report = {'trustedWorkflowCommit': selection['trustedWorkflowCommit'], 'deployedCommit': DEPLOYED_COMMIT,
              'deploymentUrl': DEPLOYMENT_URL, 'requests': [], 'projectAndBindingsVerified': False,
              'perPage100Verifier': 'NOT_RUN', 'defaultListVerifier': 'NOT_RUN', 'detailVerifier': 'NOT_RUN',
              'historicalDeploymentVerified': False, 'rootDeploymentVerified': False, 'defaultListingComplete': False,
              'detailBindingsVerified': False, 'canonicalBindingsVerified': False, 'canonicalCurrentRootMatches': False, 'canonicalVerifier': 'NOT_RUN',
              'freshProjectAndBindingsVerified': False, 'originalPromotionRunRemainsFailed': True, 'originalPromotionRunId': 36967920344,
              'authenticatedWebAcceptance': False, 'mutationsPerformed': False}
    project, trace = get('', 'project')
    report['requests'].append(trace)
    try:
        preflight(project, ORIGIN)
        report['projectAndBindingsVerified'] = True
    except Exception:
        report['failure'] = 'PROJECT_OR_BINDINGS_UNVERIFIED'
        return report
    per100, trace = get('/deployments?per_page=100', 'deployments_per_page_100')
    report['requests'].append(trace)
    report['perPage100MatchCount'] = match_count(per100)
    record100 = target_record(per100)
    report['perPage100Verifier'] = verifier_result(record100, selection) if record100 else (request_failure(trace) if trace['result'] != 'OK' else 'TARGET_MISSING_OR_AMBIGUOUS')
    default, trace = get('/deployments', 'deployments_default')
    report['requests'].append(trace)
    report['defaultListMatchCount'] = match_count(default)
    record = target_record(default)
    report['defaultListingComplete'] = complete_listing(default, trace)
    report['defaultListVerifier'] = verifier_result(record, selection) if record else (request_failure(trace) if trace['result'] != 'OK' else 'TARGET_MISSING_OR_AMBIGUOUS')
    if record is None or not isinstance(record.get('id'), str) or re.fullmatch(UUID, record['id']) is None:
        report['failure'] = 'DEFAULT_LIST_TARGET_UNVERIFIED'
        return report
    deployment_id = record['id']
    detail, trace = get('/deployments/' + deployment_id, 'exact_deployment')
    report['requests'].append(trace)
    if not isinstance(detail, dict) or detail.get('id') != deployment_id or detail.get('project_id') != PROJECT_ID or detail.get('project_name') != PROJECT:
        report['failure'] = 'DEPLOYMENT_PROJECT_IDENTITY_MISMATCH'
        return report
    report['detailVerifier'] = verifier_result(detail, selection)
    report['detailBindingsVerified'] = detail.get('env_vars') == root_bindings(ORIGIN)
    # Only validated, nonsecret fields enter the report, even when verification fails.
    trigger = detail.get('deployment_trigger')
    metadata = trigger.get('metadata', {}) if isinstance(trigger, dict) else {}
    if not isinstance(metadata, dict):
        metadata = {}
    stage = detail.get('latest_stage', {})
    if not isinstance(stage, dict):
        stage = {}
    report['deployment'] = {'id': deployment_id, 'url': DEPLOYMENT_URL,
        'commit': metadata.get('commit_hash') if isinstance(metadata.get('commit_hash'), str) and re.fullmatch(r'[0-9a-f]{40}', metadata['commit_hash']) else None,
        'branch': metadata.get('branch') if metadata.get('branch') == 'main' else None,
        'environment': detail.get('environment') if detail.get('environment') in ('production', 'preview') else None,
        'stage': stage.get('name') if stage.get('name') in ('queued', 'initialize', 'clone_repo', 'build', 'deploy') else None,
        'status': stage.get('status') if stage.get('status') in ('success', 'idle', 'active', 'failure', 'canceled', 'skipped') else None}
    report['historicalDeploymentVerified'] = report['detailVerifier'] == 'VERIFIED' and report['defaultListingComplete']
    if not report['defaultListingComplete']:
        report['failure'] = 'LIST_COMPLETENESS_UNVERIFIED'
    elif not report['historicalDeploymentVerified']:
        report['failure'] = report['detailVerifier']
    if report['historicalDeploymentVerified']:
        report['diagnosis'] = ('PER_PAGE_100_API_ERROR_DEFAULT_SUCCEEDED' if report['perPage100Verifier'] == 'API_ERROR' else
                               'PER_PAGE_100_REQUEST_OR_RESPONSE_FAILURE_DEFAULT_SUCCEEDED' if report['perPage100Verifier'] in ('TRANSPORT_ERROR', 'RESPONSE_TOO_LARGE', 'INVALID_JSON', 'INVALID_ENVELOPE', 'REQUEST_FAILED') else
                               'LIST_DETAIL_VERIFIER_RESULTS_DIFFER' if report['perPage100Verifier'] != 'VERIFIED' or report['defaultListVerifier'] != 'VERIFIED' else
                               'ORIGINAL_FAILURE_NOT_REPRODUCED')
        # A valid historical hash is not proof that the production root points to it.
        fresh, trace = get('', 'project_current_root')
        report['requests'].append(trace)
        try:
            preflight(fresh, ORIGIN)
            report['freshProjectAndBindingsVerified'] = True
        except Exception:
            report['failure'] = 'CURRENT_ROOT_PROJECT_OR_BINDINGS_UNVERIFIED'
            return report
        canonical = fresh.get('canonical_deployment')
        report['canonicalVerifier'] = verifier_result(canonical, selection)
        report['canonicalBindingsVerified'] = isinstance(canonical, dict) and canonical.get('env_vars') == root_bindings(ORIGIN)
        report['canonicalCurrentRootMatches'] = (isinstance(canonical, dict) and canonical.get('id') == deployment_id and
            isinstance(canonical.get('url'), str) and canonical['url'].rstrip('/') == DEPLOYMENT_URL and report['canonicalVerifier'] == 'VERIFIED')
        report['rootDeploymentVerified'] = report['canonicalCurrentRootMatches']
        if not report['rootDeploymentVerified']:
            report['failure'] = 'CURRENT_ROOT_CANONICAL_DEPLOYMENT_UNVERIFIED'
    return report


def main():
    require(len(sys.argv) == 3, 'EXPECTED_SELECT_OR_READBACK_AND_PATH')
    path = Path(sys.argv[2])
    if sys.argv[1] == 'select':
        selected = qualify(json.loads(Path(os.environ['GITHUB_EVENT_PATH']).read_text()), os.environ)
        path.write_text(json.dumps(selected, sort_keys=True))
        path.with_suffix('.log').write_text(DEPLOYMENT_URL + '\n')
    elif sys.argv[1] == 'readback':
        report = diagnose(json.loads(path.read_text()))
        safe = json.dumps(report, sort_keys=True)
        print(safe)
        if os.environ.get('GITHUB_STEP_SUMMARY'):
            with open(os.environ['GITHUB_STEP_SUMMARY'], 'a') as summary:
                summary.write('Read-only existing deployment diagnosis: ' + safe + '\n')
        if not report['rootDeploymentVerified']:
            raise SystemExit(1)
    else:
        raise ValueError('UNKNOWN_MODE')


SAFE_FAILURE_CODES = frozenset({
    'OWNER_DISPATCH_REQUIRED', 'REPOSITORY_MISMATCH', 'OWNER_MISMATCH', 'ACTOR_MISMATCH',
    'MAIN_REQUIRED', 'MODE_MISMATCH', 'TRUSTED_WORKFLOW_MAIN_CHANGED', 'OWNER_ADMIN_UNVERIFIED',
    'EXISTING_RELEASE_INPUT_MISMATCH', 'APPROVED_API_ORIGIN_MISMATCH', 'ACCESS_AUDIENCE_MISMATCH',
    'PREVIEW_GATE_ENABLED', 'ORIGINAL_CI_UNVERIFIED', 'CI_REPOSITORY_MISMATCH',
    'ORIGINAL_MAIN_PUSH_CI_MISMATCH', 'ORIGINAL_CI_ARTIFACT_MISMATCH', 'UNEXPECTED_API_RESOURCE',
    'ACCOUNT_MISMATCH', 'PROJECT_MISMATCH', 'CREDENTIAL_UNAVAILABLE', 'SELECTION_MISMATCH',
    'WORKFLOW_SHA_INVALID', 'EXPECTED_SELECT_OR_READBACK_AND_PATH', 'UNKNOWN_MODE',
})


if __name__ == '__main__':
    try:
        main()
    except Exception as error:
        code = str(error) if isinstance(error, ValueError) and str(error) in SAFE_FAILURE_CODES else 'QUALIFICATION_OR_INTERNAL_ERROR'
        print(json.dumps({'failure': code, 'mutationsPerformed': False}))
        raise SystemExit(1) from None
