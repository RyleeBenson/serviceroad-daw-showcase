"""Owner/current-main-only setup of two root bindings; no asset upload or gate writes."""
import copy
import hashlib
import io
import json
import os
from pathlib import Path
import re
import stat
import sys
import zipfile

from release import API, REPO, api, request
from verify_deployment import ACCOUNT, PROJECT, PROJECT_ID, PUBLIC_ORIGIN, api_origin, fetch_resource, preflight, require, root_bindings

APP_ID = '/subscriptions/<SUBSCRIPTION_ID>/resourceGroups/<resource-group>/providers/Microsoft.App/containerApps/ca-serviceroad-control-api'
ISSUER = 'https://rapid-king-a4b2.cloudflareaccess.com'


def positive_id(value):
    require(isinstance(value, str) and re.fullmatch(r'[1-9][0-9]*', value) is not None, 'Exact positive run/attempt required')
    return int(value)


def qualify(event, env, get=api):
    require(env.get('GITHUB_EVENT_NAME') == 'workflow_dispatch', 'Only explicit owner dispatch may configure root')
    require(env.get('GITHUB_REPOSITORY') == REPO and event.get('repository', {}).get('full_name') == REPO, 'Foreign repository')
    require(event.get('sender', {}).get('login') == 'SelfMadeSE' and event.get('sender', {}).get('id') == 273175456, 'Foreign sender')
    require(env.get('GITHUB_ACTOR') == 'SelfMadeSE' and env.get('GITHUB_ACTOR_ID') == '273175456' and
            env.get('GITHUB_TRIGGERING_ACTOR') == 'SelfMadeSE', 'Foreign dispatcher or rerun actor')
    require(env.get('GITHUB_REF') == 'refs/heads/main', 'Trusted main dispatch required')
    inputs = event.get('inputs', {})
    require(inputs.get('mode') == 'configure-root', 'Expected configure-root mode')
    commit = inputs.get('source_commit', '')
    require(re.fullmatch(r'[0-9a-f]{40}', commit) is not None, 'Full exact source commit required')
    permission = get('/collaborators/SelfMadeSE/permission')
    require(permission.get('permission') == 'admin' and permission.get('user', {}).get('id') == 273175456, 'Owner administration unverified')
    require(get('/branches/main')['commit']['sha'] == env.get('GITHUB_SHA') == commit, 'Trusted main changed; dispatch again after review')
    # Configuration cannot turn on or repurpose previews. Empty and exact false are disabled.
    for gate in ('DEPLOY_ENABLED', 'ACCESS_VERIFIED', 'RUNTIME_VERIFIED'):
        require(env.get('PAGES_PREVIEW_' + gate, '') in ('', 'false'), 'Preview gates must remain disabled')
    run_id = positive_id(inputs.get('azure_run_id'))
    attempt = positive_id(inputs.get('azure_run_attempt'))
    run = get('/actions/runs/' + str(run_id))
    require(run.get('id') == run_id and run.get('run_attempt') == attempt, 'Superseded Azure release attempt')
    require(run.get('status') == 'completed' and run.get('conclusion') == 'success', 'Azure release is not successful')
    require(run.get('repository', {}).get('full_name') == REPO and run.get('head_repository', {}).get('full_name') == REPO, 'Foreign Azure release')
    require(run.get('path') == '.github/workflows/deploy-azure.yml' and run.get('name') == 'Deploy CPU Control Plane to Azure', 'Wrong Azure workflow')
    require(run.get('event') == 'workflow_dispatch' and run.get('head_branch') == 'main' and run.get('head_sha') == commit, 'Azure release is not the exact current main')
    for field in ('actor', 'triggering_actor'):
        require(run.get(field, {}).get('login') == 'SelfMadeSE' and run.get(field, {}).get('id') == 273175456, 'Azure release owner is unverified')
    audience = env.get('PAGES_ROOT_ACCESS_AUDIENCE', '')
    require(re.fullmatch(r'[0-9a-f]{64}', audience) is not None, 'Actual root Access audience required')
    artifacts = get('/actions/runs/' + str(run_id) + '/artifacts?per_page=100')
    name = 'qualified-cpu-runtime-' + str(run_id) + '-' + str(attempt)
    matches = [a for a in artifacts['artifacts'] if a.get('name') == name and a.get('expired') is False]
    require(len(matches) == 1, 'Missing or ambiguous qualified CPU runtime artifact')
    artifact = matches[0]
    require(type(artifact.get('id')) is int and artifact['id'] > 0 and re.fullmatch(r'sha256:[0-9a-f]{64}', artifact.get('digest', '')) is not None, 'Artifact identity/digest required')
    return {'repository': REPO, 'sourceCommit': commit, 'githubRunId': run_id, 'githubRunAttempt': attempt,
            'artifact_id': artifact['id'], 'artifact_digest': artifact['digest'],
            'azureOrigin': api_origin(inputs.get('control_api_origin')), 'accessAudience': audience}


def read_receipt(data, digest):
    require('sha256:' + hashlib.sha256(data).hexdigest() == digest, 'CPU receipt archive digest mismatch')
    require(len(data) <= 1024 * 1024, 'Oversize CPU receipt archive')
    with zipfile.ZipFile(io.BytesIO(data)) as archive:
        entries = archive.infolist()
        require(len(entries) == 1 and entries[0].filename == 'cpu-runtime.json', 'Expected one CPU runtime receipt')
        entry = entries[0]
        mode = entry.external_attr >> 16
        require(not entry.is_dir() and not entry.flag_bits & 1 and entry.file_size <= 16384 and
                stat.S_IFMT(mode) in (0, stat.S_IFREG), 'Unsafe CPU receipt member')
        return json.loads(archive.read(entry))


def download_receipt(selection):
    status, headers, _ = request(API + '/actions/artifacts/' + str(selection['artifact_id']) + '/zip', token=True)
    require(status == 302, 'Expected signed artifact redirect')
    # The signed location is neither logged nor given the GitHub token.
    status, _, data = request(headers['Location'], limit=1024 * 1024)
    require(status == 200, 'CPU receipt download failed')
    return read_receipt(data, selection['artifact_digest'])


def verify_receipt(receipt, selection):
    require(type(receipt.get('schemaVersion')) is int and receipt.get('schemaVersion') == 1 and receipt.get('armQualified') is True, 'ARM runtime qualification missing')
    for key in ('repository', 'sourceCommit', 'githubRunId', 'githubRunAttempt', 'azureOrigin', 'accessAudience'):
        require(receipt.get(key) == selection[key], 'CPU receipt identity or approved configuration mismatch')
    require(receipt.get('appResourceId') == APP_ID, 'Unexpected qualified Azure app')
    require(receipt.get('publicOrigin') == PUBLIC_ORIGIN and receipt.get('accessIssuer') == ISSUER, 'CPU root authentication boundary mismatch')
    require(receipt.get('transcriptionDispatchEnabled', False) is False, 'First root setup requires transcription dispatch disabled')
    require(receipt.get('performanceDispatchEnabled', False) is False, 'First root setup requires sampled dispatch disabled')
    require(receipt.get('composerDispatchEnabled', False) is False, 'First root setup requires composer inference disabled')
    require(receipt.get('providerDispatchEnabled') is False, 'First root setup requires provider dispatch disabled')
    require(isinstance(receipt.get('readyRevision'), str) and re.fullmatch(r'ca-serviceroad-control-api--[a-z0-9][a-z0-9-]*', receipt['readyRevision']) is not None, 'Qualified ready revision required')
    api_origin(receipt['azureOrigin'])


def configuration_patch(project, origin):
    preflight(project)
    wanted = root_bindings(origin)
    existing = project['deployment_configs']['production'].get('env_vars')
    if existing is None:
        existing = {}
    require(isinstance(existing, dict) and set(existing) <= set(wanted), 'Unexpected existing production bindings; inspect without overwriting')
    for name, value in existing.items():
        require(value == wanted[name], 'Existing runtime binding conflicts with reviewed value; no overwrite allowed')
    # Never round-trip any provider response or unknown/secret bindings into PATCH.
    return {'deployment_configs': {'production': {'env_vars': wanted}}}


def verify_configuration_readback(before, after, origin):
    preflight(after, origin)
    expected = copy.deepcopy(before)
    expected['deployment_configs']['production']['env_vars'] = root_bindings(origin)
    actual = copy.deepcopy(after)
    # Provider-maintained update timestamp may change; every configuration field must survive.
    expected.pop('modified_on', None)
    actual.pop('modified_on', None)
    require(actual == expected, 'Unexpected Pages configuration drift; keep deployment disabled')


def configure(selection, resource=fetch_resource):
    require(selection.get('repository') == REPO, 'Unexpected configuration repository')
    require(isinstance(selection.get('sourceCommit'), str) and re.fullmatch(r'[0-9a-f]{40}', selection['sourceCommit']) is not None, 'Invalid qualified source commit')
    for key in ('githubRunId', 'githubRunAttempt'):
        require(type(selection.get(key)) is int and selection[key] > 0, 'Invalid qualified Azure release identity')
    origin = api_origin(selection.get('azureOrigin'))
    before = resource('')
    payload = configuration_patch(before, origin)
    if before['deployment_configs']['production'].get('env_vars') != root_bindings(origin):
        resource('', payload=payload)
    # Require a fresh GET even on an idempotent rerun; PATCH success is not readiness.
    after = resource('')
    verify_configuration_readback(before, after, origin)
    return {'accountId': ACCOUNT, 'projectId': PROJECT_ID, 'projectName': PROJECT,
            'sourceCommit': selection['sourceCommit'], 'azureRunId': selection['githubRunId'],
            'azureRunAttempt': selection['githubRunAttempt'], 'azureOrigin': origin,
            'publicOrigin': PUBLIC_ORIGIN, 'bindingsVerified': True,
            'authenticatedWebAcceptance': False, 'deploymentGatesChanged': False}


def main():
    if len(sys.argv) != 3:
        raise ValueError('Expected select/apply and selection path')
    path = Path(sys.argv[2])
    if sys.argv[1] == 'select':
        selection = qualify(json.loads(Path(os.environ['GITHUB_EVENT_PATH']).read_text()), os.environ)
        verify_receipt(download_receipt(selection), selection)
        path.write_text(json.dumps(selection, sort_keys=True))
    elif sys.argv[1] == 'apply':
        result = configure(json.loads(path.read_text()))
        # Only this explicit nonsecret allowlist is logged, never the project/API response.
        print(json.dumps(result, sort_keys=True))
        if os.environ.get('GITHUB_STEP_SUMMARY'):
            with open(os.environ['GITHUB_STEP_SUMMARY'], 'a') as summary:
                summary.write('Root bindings read back for qualified Azure origin: ' + result['azureOrigin'] + '\n')
                summary.write('No deployment flags changed. Set PAGES_PRODUCTION_CONTROL_API_ORIGIN to that exact origin only after review.\n')
                summary.write('Production RUNTIME_VERIFIED means backend ARM qualification plus exact bindings, not authenticated web acceptance.\n')
                summary.write('Keep previews disabled. Authenticated web acceptance follows a separately approved production promotion.\n')
    else:
        raise ValueError('Expected select/apply')


if __name__ == '__main__':
    try:
        main()
    except Exception:
        # Any unexpected provider/transport exception is redacted too.
        sys.exit('Root configuration failed closed. Review owner/current-main, exact Azure receipt and Pages binding/configuration checks. No deployment readiness is claimed.')
