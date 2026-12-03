"""One bounded commit-preflight UI fix over the deployed ace84378 backend.

No CPU build, Azure mutation, product test or new permission. Existing Pages
archive, Access, binding and deployment validators remain authoritative.
"""
from datetime import datetime, timezone
import hashlib
import io
import json
import os
from pathlib import Path
import re
import shutil
import stat
import subprocess
import sys
import tempfile
import zipfile

import artifact
from release import API, REPO, api, request, require
from verify_deployment import PUBLIC_ORIGIN, api_origin, fetch_resource, preflight

ROOT = Path(__file__).resolve().parents[2]
WORKFLOW = '.github/workflows/frontend-release.yml'
BACKEND_COMMIT = 'ace84378207241d62ef35de433ebbf78ecf45972'
BACKEND_TREE = '7a2234219069949e92f8ad56fabee666434f65f2'
BACKEND_CONTEXT = 'eca83161808c0a0e151cd4a0b3cefdd609e7043b'
AZURE_RUN, AZURE_ATTEMPT = 37950045425, 1
CPU_CI_RUN, CPU_CI_ATTEMPT = 37948778907, 1
BACKEND_REVISION = 'ca-serviceroad-control-api--0000043'
BACKEND_IMAGE = 'srdawcpua4211249wus3.azurecr.io/service-road-control-api@sha256:f568e47f93783e27fa1b4598885c4a65575a886daeefbcbe0d8561025bb0517b'
BACKEND_IMAGE_ID = 'sha256:9691d13631686096ab9ea393a7fbed193c0385ec43706fbec842dfa698c3651f'
BASE_PAGES_ID = 'ebe09513-1332-49ee-a605-7c50b897131b'
BASE_PAGES_RUN, BASE_PAGES_ATTEMPT = 37943007513, 1
BASE_PAGES_COMMIT = '0117428995c5ede88ab44c3fa3a8c30fa3e64609'
BASE_PAGES_TREE = '0b7ddd9d86374809f1cc8235627cd248bf868bd3'
BASE_PAGES_WEB_TREE = '5ea71357e35f6253791b4d6a3907e5c617644f09'
BASE_PAGES_ARTIFACT = 11622521703
BASE_PAGES_DIGEST = 'sha256:3f96e12cdaa683696359006a2637e5812b4b175e5ae8aa46cdfb646207c930e7'
ORIGIN = 'https://ca-serviceroad-control-api.yellowgrass-61f481cc.westus3.azurecontainerapps.io'
APP_ID = '/subscriptions/<SUBSCRIPTION_ID>/resourceGroups/<resource-group>/providers/Microsoft.App/containerApps/ca-serviceroad-control-api'
ISSUER = 'https://rapid-king-a4b2.cloudflareaccess.com'
ROOT_AUDIENCE = '372643bacf53e0c1ec0858976c5eb53373cace1edac697170172edf79c87544b'
PREVIEW_AUDIENCE = '8274885b2c773c14cd6863e233192c9aa8d7438ab6790e3442c1434c61ff4b76'
UI_HASHES = {
    'apps/web/src/lib/workspace/CommitPanel.svelte': '6f558b720692b8acd0309f1aada041af7e2ae411ecf60b9039f8257263b54916',
}
ALLOWED_CHANGES = {*UI_HASHES, WORKFLOW, 'scripts/pages/frontend_release.py',
                   'docs/recovery/EXECUTOR_HANDOFF_2026-10-07.md'}
CPU_INPUTS = {'.github/workflows/ci.yml', 'scripts/package-tested-cpu.sh',
              'scripts/release/build_cpu.py', 'scripts/release/cpu_artifact.py',
              'scripts/pages/artifact.py', 'scripts/pages/retained_frontend.py',
              'scripts/pages/frontend_release.py',
              'services/control-plane/scripts/build-sampled-catalog.mjs',
              'services/control-plane/scripts/runtime-readiness.sh', 'pnpm-lock.yaml',
              'services/control-plane/Dockerfile', 'services/control-plane/pnpm-lock.yaml',
              'services/control-plane/scripts/requirements-reference-analysis.lock'}
RUNTIME_ARTIFACT = 11626560558
RUNTIME_DIGEST = 'sha256:3339fec5d608bb8445eec98b540ceffdd8a9da704f9febe55f6504e4ffda52ef'
PROMOTION_ARTIFACT = 11626520636
PROMOTION_DIGEST = 'sha256:e8f53d52e9c17a697536d55dcbcbc993fa46514ca0c1060ca91a16725a1cf876'
# Original frontend build identity and the later backend retention receipt are
# separate: the ace84378 CPU package retained frontend bytes built at 01174289.
BASE_PAGES_IDENTITY = {
    'artifact_id': BASE_PAGES_ARTIFACT, 'artifact_digest': BASE_PAGES_DIGEST,
    'repository': REPO, 'run_id': BASE_PAGES_RUN, 'run_attempt': BASE_PAGES_ATTEMPT,
    'event': 'workflow_dispatch', 'mode': 'built-frontend', 'pull_request': None,
    'source_commit': BASE_PAGES_COMMIT, 'tested_commit': BASE_PAGES_COMMIT,
    'source_tree': BASE_PAGES_TREE, 'web_tree': BASE_PAGES_WEB_TREE,
    'build_inputs': {
        '.github/workflows/ci.yml': '87c5faf8ebce49d866d1745389f04079ea84062ef569e1f23dbbb82b5c217757',
        'package.json': '04bf009ce4704163efac795bf2a08bb6adcad50c024cf6e8e9ba23db759091d5',
        'pnpm-lock.yaml': '4279793ef942941aaa173433545289e5f057b69d12a9127e735e8f2eb8160383',
        'pnpm-workspace.yaml': '3e8933442cf953640a14314052e75512ecd0b792e6a25ffb54674c70c94ccf48',
        'scripts/pages/artifact.py': '30003e070cccdaa62b4b0ef26a1f3608c513ce8e555d063786603b48524c23c2',
    },
}
BACKEND_PAGES_IDENTITY = {
    **BASE_PAGES_IDENTITY,
    'mode': 'retained-frontend-unchanged',
    'deployment_id': BASE_PAGES_ID,
    'deployment_receipt': {
        'deployment': {
            'branch': 'main', 'id': BASE_PAGES_ID, 'status': 'success',
            'tested_commit': BASE_PAGES_COMMIT,
            'url': 'https://ebe09513.serviceroad-daw.pages.dev',
        },
        'evidence_kind': 'successful-fixed-job-readback',
        'job_id': 113872234372, 'run_attempt': 1, 'run_id': 37945965839,
        'source_commit': BASE_PAGES_COMMIT,
        'workflow': '.github/workflows/deploy-pages.yml',
    },
    'worker_sha256': 'a195dacdbc3bf22651e5b3d21b784dd5e579fba0a9008bdacaee088e07461fb8',
    'evidence_scope': 'Pinned successful Pages deployment/job readback and verified original artifact bytes; no frontend rebuild, redeployment or fresh Pages readback',
}
DIAGNOSTICS = {'offline_suites': 'not_run', 'cpu_rebuild': 'not_run', 'live_music_acceptance': 'not_run'}


def digest(data):
    return hashlib.sha256(data).hexdigest()


def git(*args):
    return subprocess.check_output(['git', *args], cwd=ROOT, text=True).strip()


def write_json(path, value):
    Path(path).write_text(json.dumps(value, sort_keys=True, indent=2) + '\n')


def artifact_metadata(run_id, attempt, commit, name, limit):
    listing = api(f'/actions/runs/{run_id}/artifacts?per_page=100')
    rows = listing.get('artifacts', [])
    require(listing.get('total_count') == len(rows) <= 100, 'Incomplete artifact metadata')
    matches = [row for row in rows if row.get('name') == name]
    require(len(matches) == 1, 'Missing or ambiguous retained artifact')
    row = matches[0]
    require(type(row.get('id')) is int and row['id'] > 0 and row.get('expired') is False,
            'Invalid or expired artifact')
    require(datetime.fromisoformat(row['expires_at'].replace('Z', '+00:00')) > datetime.now(timezone.utc),
            'Artifact retention elapsed')
    require(re.fullmatch(r'sha256:[0-9a-f]{64}', row.get('digest', '')) is not None and
            0 < row.get('size_in_bytes', 0) <= limit, 'Artifact digest or size missing')
    binding = row.get('workflow_run', {})
    require(binding.get('id') == run_id and binding.get('head_sha') == commit and
            binding.get('head_branch') == 'main' and
            binding.get('repository_id') == binding.get('head_repository_id') == int(os.environ['GITHUB_REPOSITORY_ID']),
            'Artifact source/repository binding differs')
    return {'artifact_id': row['id'], 'artifact_digest': row['digest'], 'name': name}


def download_bytes(identity, limit):
    status, headers, _ = request(API + '/actions/artifacts/' + str(identity['artifact_id']) + '/zip', token=True)
    require(status == 302, 'Expected authenticated GitHub artifact redirect')
    # The signed destination receives no GitHub token; transport errors stay redacted.
    status, _, data = request(headers['Location'], limit=limit)
    require(status == 200 and 'sha256:' + digest(data) == identity['artifact_digest'],
            'Artifact bytes do not match GitHub identity')
    return data


def receipt(identity, filename):
    data = download_bytes(identity, 2 * 1024**2)
    with zipfile.ZipFile(io.BytesIO(data)) as archive:
        rows = archive.infolist()
        require(len(rows) == 1 and rows[0].filename == filename, 'Unexpected receipt envelope')
        row = rows[0]
        require(not row.is_dir() and not row.flag_bits & 1 and row.file_size <= 65536 and
                stat.S_IFMT(row.external_attr >> 16) in (0, stat.S_IFREG), 'Unsafe receipt member')
        return json.loads(archive.read(row))


def select():
    env = os.environ
    event = json.loads(Path(env['GITHUB_EVENT_PATH']).read_text())
    require(env.get('GITHUB_EVENT_NAME') == 'workflow_dispatch' and env.get('GITHUB_REF') == 'refs/heads/main',
            'Explicit trusted-main owner dispatch required')
    require(env.get('GITHUB_REPOSITORY') == event.get('repository', {}).get('full_name') == REPO,
            'Foreign repository')
    require(event.get('sender', {}).get('login') == 'SelfMadeSE' and event.get('sender', {}).get('id') == 273175456 and
            env.get('GITHUB_ACTOR') == env.get('GITHUB_TRIGGERING_ACTOR') == 'SelfMadeSE' and
            env.get('GITHUB_ACTOR_ID') == '273175456', 'Unverified owner or rerun actor')
    require(env.get('GITHUB_RUN_ATTEMPT') == '1', 'This budget authorizes one attempt only')
    require(env.get('GITHUB_WORKFLOW_REF') == REPO + '/' + WORKFLOW + '@refs/heads/main', 'Unexpected workflow')
    commit = event.get('inputs', {}).get('frontend_commit', '')
    require(re.fullmatch(r'[0-9a-f]{40}', commit) is not None and
            commit == env.get('GITHUB_SHA') == env.get('GITHUB_WORKFLOW_SHA') == git('rev-parse', 'HEAD') ==
            api('/branches/main')['commit']['sha'], 'Selected frontend is not exact current main')
    permission = api('/collaborators/SelfMadeSE/permission')
    require(permission.get('permission') == 'admin' and permission.get('user', {}).get('id') == 273175456,
            'Owner administration unverified')
    require(git('rev-parse', 'HEAD^') == BACKEND_COMMIT, 'Hotfix must directly follow the frozen backend source')
    require(not git('diff', '--name-only', 'HEAD'), 'Tracked checkout changed')
    require(set(git('diff', '--name-only', BACKEND_COMMIT, 'HEAD').splitlines()) == ALLOWED_CHANGES,
            'Hotfix changed files outside the approved four-file increment')
    require(all(digest((ROOT / name).read_bytes()) == value for name, value in UI_HASHES.items()),
            'Frontend hotfix bytes differ from the frozen fix')
    require(git('rev-parse', 'HEAD:services/control-plane') == BACKEND_CONTEXT and
            git('rev-parse', 'HEAD:apps/web/functions') == git('rev-parse', BACKEND_COMMIT + ':apps/web/functions'),
            'Backend or Pages Functions changed')
    for gate in ('DEPLOY_ENABLED', 'ACCESS_VERIFIED', 'RUNTIME_VERIFIED'):
        require(env.get('PAGES_PRODUCTION_' + gate) == 'true', 'Production authorization/Access/runtime gate disabled')
        require(env.get('PAGES_PREVIEW_' + gate, '') in ('', 'false'), 'Preview gates must remain disabled')
    require(env.get('PAGES_ROOT_ACCESS_AUDIENCE') == ROOT_AUDIENCE and
            env.get('PAGES_PREVIEW_ACCESS_AUDIENCE') == PREVIEW_AUDIENCE and
            env.get('PAGES_PRODUCTION_CONTROL_API_ORIGIN') == ORIGIN, 'Existing root authentication/bindings changed')
    run = api('/actions/runs/' + str(AZURE_RUN))
    require(run.get('id') == AZURE_RUN and run.get('run_attempt') == AZURE_ATTEMPT and
            run.get('status') == 'completed' and run.get('conclusion') == 'success' and
            run.get('head_sha') == BACKEND_COMMIT and run.get('head_branch') == 'main' and
            run.get('event') == 'workflow_dispatch' and run.get('path') == '.github/workflows/deploy-azure.yml' and
            run.get('name') == 'Deploy CPU Control Plane to Azure', 'Frozen backend release is unverified')
    for key in ('repository', 'head_repository'):
        require(run.get(key, {}).get('full_name') == REPO and run[key].get('id') == int(env['GITHUB_REPOSITORY_ID']),
                'Foreign backend release')
    for key in ('actor', 'triggering_actor'):
        require(run.get(key, {}).get('login') == 'SelfMadeSE' and run[key].get('id') == 273175456,
                'Backend release owner differs')
    latest = api('/actions/workflows/deploy-azure.yml/runs?branch=main&per_page=1').get('workflow_runs', [])
    require(len(latest) == 1 and latest[0].get('id') == AZURE_RUN,
            'A newer Azure workflow requires explicit backend-state reconciliation')
    runtime_id = artifact_metadata(AZURE_RUN, AZURE_ATTEMPT, BACKEND_COMMIT,
                                  f'qualified-cpu-runtime-{AZURE_RUN}-{AZURE_ATTEMPT}', 2 * 1024**2)
    promotion_id = artifact_metadata(AZURE_RUN, AZURE_ATTEMPT, BACKEND_COMMIT,
                                    f'cpu-promotion-{AZURE_RUN}-{AZURE_ATTEMPT}', 2 * 1024**2)
    require(runtime_id['artifact_id'] == RUNTIME_ARTIFACT and runtime_id['artifact_digest'] == RUNTIME_DIGEST and
            promotion_id['artifact_id'] == PROMOTION_ARTIFACT and promotion_id['artifact_digest'] == PROMOTION_DIGEST,
            'Frozen backend receipt identity differs')
    runtime, promotion = receipt(runtime_id, 'cpu-runtime.json'), receipt(promotion_id, 'cpu-promotion.json')
    required_runtime = {'schemaVersion': 1, 'armQualified': True, 'repository': REPO,
                        'sourceCommit': BACKEND_COMMIT, 'githubRunId': AZURE_RUN, 'githubRunAttempt': AZURE_ATTEMPT,
                        'appResourceId': APP_ID, 'readyRevision': BACKEND_REVISION, 'azureOrigin': ORIGIN,
                        'publicOrigin': PUBLIC_ORIGIN, 'accessIssuer': ISSUER, 'accessAudience': ROOT_AUDIENCE,
                        'composerDispatchEnabled': True, 'providerDispatchEnabled': True,
                        'transcriptionDispatchEnabled': True, 'audioPerceptionEnabled': True,
                        'arrangementRenderEnabled': True, 'performanceDispatchEnabled': False}
    require(all(runtime.get(k) == v for k, v in required_runtime.items()), 'Backend runtime receipt differs')
    source = promotion.get('source', {})
    require(promotion.get('format') == 1 and promotion.get('registry_reference') == BACKEND_IMAGE and
            promotion.get('image_id') == BACKEND_IMAGE_ID and source.get('commit') == BACKEND_COMMIT and
            source.get('tree') == BACKEND_TREE and source.get('build_context_tree') == BACKEND_CONTEXT and
            source == promotion.get('selection', {}).get('source'), 'Backend image/source receipt differs')
    require(promotion.get('selection', {}).get('run_id') == CPU_CI_RUN and
            promotion['selection'].get('run_attempt') == CPU_CI_ATTEMPT, 'Backend CI attempt differs')
    require(set(source.get('inputs', {})) == CPU_INPUTS, 'Unknown backend build-input contract')
    # Keep every original recorded input bound to the backend's immutable source.
    # This frontend-only selector is release plumbing, not a Docker build input.
    # Its one approved repin does not relabel or rebuild the retained CPU image.
    require(git('rev-parse', BACKEND_COMMIT + '^{tree}') == BACKEND_TREE and
            all(digest(subprocess.check_output(['git', 'show', BACKEND_COMMIT + ':' + name], cwd=ROOT)) == value
                for name, value in source['inputs'].items()), 'Backend provenance differs from its original source')
    require(all(digest((ROOT / name).read_bytes()) == value
                for name, value in source['inputs'].items() if name != 'scripts/pages/frontend_release.py'),
            'A backend effective build input changed; do not rebuild it in this lane')
    require(promotion.get('pages') == promotion.get('selection', {}).get('pages') == BACKEND_PAGES_IDENTITY,
            'Backend-paired Pages identity differs')
    original_id = artifact_metadata(BASE_PAGES_RUN, BASE_PAGES_ATTEMPT, BASE_PAGES_COMMIT,
                                    f'tested-pages-{BASE_PAGES_RUN}-{BASE_PAGES_ATTEMPT}', 32 * 1024**2)
    require(original_id['artifact_id'] == BASE_PAGES_ARTIFACT and original_id['artifact_digest'] == BASE_PAGES_DIGEST,
            'Original compiled Worker artifact differs')
    original_bytes = download_bytes(original_id, 32 * 1024**2)
    with tempfile.TemporaryDirectory(prefix='frontend-worker-') as directory:
        archive = Path(directory) / 'pages.zip'
        archive.write_bytes(original_bytes)
        artifact.unpack(artifact.read_zip(archive, BASE_PAGES_DIGEST), BASE_PAGES_IDENTITY, Path(directory) / 'site')
        worker = (Path(directory) / 'site/_worker.js/index.js').read_bytes()
    require(digest(worker) == BACKEND_PAGES_IDENTITY['worker_sha256'],
            'Original Worker differs from the retained backend pairing')
    selection = {'repository': REPO, 'run_id': int(env['GITHUB_RUN_ID']), 'run_attempt': 1,
                 'event': 'workflow_dispatch', 'branch': 'main', 'tested_commit': commit, 'source_commit': commit,
                 'pull_request': None, 'frontend_tree': git('rev-parse', 'HEAD^{tree}'),
                 'release_kind': 'frontend-only-on-retained-backend', 'diagnostics': DIAGNOSTICS,
                 'backend': {'source': source, 'registry_reference': BACKEND_IMAGE, 'image_id': BACKEND_IMAGE_ID,
                             'ready_revision': BACKEND_REVISION, 'azure_run_id': AZURE_RUN, 'azure_run_attempt': 1,
                             'runtime_receipt': runtime_id, 'promotion_receipt': promotion_id,
                             'evidence_scope': 'Prior ARM-qualified deployment; no new Azure mutation or ARM query'},
                 'retained_worker': {**original_id, 'path': '_worker.js/index.js', 'sha256': digest(worker)},
                 'prior_pages_deployment_id': BASE_PAGES_ID}
    return selection, worker


def stage(selection_path, output):
    selection = json.loads(Path(selection_path).read_text())
    worker = Path(selection_path).with_suffix('.worker.js').read_bytes()
    require(digest(worker) == selection['retained_worker']['sha256'], 'Retained Worker changed')
    root = Path(output)
    require(not root.exists(), 'Use a fresh frontend artifact directory')
    shutil.copytree(ROOT / 'apps/web/dist', root / 'site')
    (root / 'site/_worker.js').mkdir()
    (root / 'site/_worker.js/index.js').write_bytes(worker)
    artifact.pack(root / 'site', root / 'pages-release.json')
    bundle = json.loads((root / 'pages-release.json').read_text())
    bundle['frontend_only'] = selection
    bundle['diagnostics'] = DIAGNOSTICS
    write_json(root / 'pages-release.json', bundle)


def unpack(selection_path, output):
    selection = json.loads(Path(selection_path).read_text())
    identity = artifact_metadata(selection['run_id'], 1, selection['source_commit'],
                                 f"frontend-pages-{selection['run_id']}-1", 32 * 1024**2)
    require(identity['artifact_id'] == int(os.environ['FRONTEND_ARTIFACT_ID']) and
            identity['artifact_digest'] == os.environ['FRONTEND_ARTIFACT_DIGEST'], 'Build-to-promote artifact mismatch')
    archive = Path(output).parent / 'frontend-pages.zip'
    archive.write_bytes(download_bytes(identity, 32 * 1024**2))
    bundle = artifact.read_zip(archive, identity['artifact_digest'])
    require(bundle.get('frontend_only') == selection and bundle.get('diagnostics') == DIAGNOSTICS,
            'Frontend/backend manifest binding changed')
    artifact.unpack(bundle, selection, output)
    require(digest((Path(output) / '_worker.js/index.js').read_bytes()) == selection['retained_worker']['sha256'],
            'Compiled Worker is not the retained exact bytes')


def check_root():
    project = fetch_resource('')
    preflight(project, ORIGIN)
    current = project.get('canonical_deployment', {})
    require(current.get('id') == BASE_PAGES_ID and
            current.get('deployment_trigger', {}).get('metadata', {}).get('commit_hash') == BASE_PAGES_COMMIT,
            'Existing Pages root changed; do not overwrite a newer release')


def record(selection_path, deployment_path, output):
    selection = json.loads(Path(selection_path).read_text())
    deployment = json.loads(Path(deployment_path).read_text())
    require(deployment.get('tested_commit') == selection['source_commit'] and deployment.get('branch') == 'main' and
            deployment.get('status') == 'success' and deployment.get('id') != BASE_PAGES_ID,
            'Exact new frontend deployment not confirmed')
    write_json(output, {'format': 1, 'release_kind': selection['release_kind'],
                       'frontend': {'source_commit': selection['source_commit'], 'tree': selection['frontend_tree'],
                                    'deployment': deployment, 'artifact_id': int(os.environ['FRONTEND_ARTIFACT_ID']),
                                    'artifact_digest': os.environ['FRONTEND_ARTIFACT_DIGEST']},
                       'backend': selection['backend'], 'retained_worker': selection['retained_worker'],
                       'anonymous_access_checks': 'passed', 'diagnostics': DIAGNOSTICS,
                       'scope': 'Frontend deployed; backend remains separately identified. Live musical acceptance is not claimed.'})


if __name__ == '__main__':
    try:
        command = sys.argv[1]
        if command == 'select':
            selection, worker = select()
            write_json(sys.argv[2], selection)
            Path(sys.argv[2]).with_suffix('.worker.js').write_bytes(worker)
            if os.environ.get('GITHUB_OUTPUT'):
                with open(os.environ['GITHUB_OUTPUT'], 'a') as output:
                    output.write('selection_sha256=' + digest(Path(sys.argv[2]).read_bytes()) + '\n')
        elif command == 'stage':
            stage(*sys.argv[2:])
        elif command == 'unpack':
            unpack(*sys.argv[2:])
        elif command == 'preflight':
            check_root()
        elif command == 'record':
            record(*sys.argv[2:])
        else:
            raise ValueError('Unknown frontend release command')
    except Exception as error:
        # Neither signed URLs, credentials nor raw provider response data enter logs.
        message = str(error) if isinstance(error, ValueError) else type(error).__name__
        sys.exit('Frontend-only release stopped: ' + message)
