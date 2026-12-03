"""Read-only trusted-main CI selection and raw artifact download; never builds an image."""
from datetime import datetime, timezone
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import re
import sys
import urllib.request

ROOT = Path(__file__).resolve().parents[2]


def module(name, path):
    spec = importlib.util.spec_from_file_location(name, ROOT / path)
    result = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(result)
    return result


owner = module('cpu_owner_qualification', 'infra/azure/qualify-release.py')
github = module('pages_github_release', 'scripts/pages/release.py')
cpu = module('cpu_release_artifact', 'scripts/release/cpu_artifact.py')
pages = module('pages_release_artifact', 'scripts/pages/artifact.py')
sys.path.insert(0, str(ROOT / 'scripts/pages'))
retained_frontend = module('retained_frontend_identity', 'scripts/pages/retained_frontend.py')
require = cpu.require


def select(event, env, get=github.api, source=None, now=None):
    owner.qualify(event, env, get)
    require(event['inputs']['mode'] != 'qualify-oidc', 'OIDC-only mode does not select images')
    for key in ('ci_run_id', 'ci_run_attempt'):
        require(re.fullmatch(r'[1-9][0-9]*', event['inputs'].get(key, '')) is not None, 'exact CI run/attempt required')
    run_id, attempt = (int(event['inputs'][key]) for key in ('ci_run_id', 'ci_run_attempt'))
    source = source or cpu.source_identity()
    require(source['commit'] == event['inputs']['commit'] == env['GITHUB_SHA'], 'trusted checkout source mismatch')
    run = get('/actions/runs/' + str(run_id))
    workflow = get('/actions/workflows/ci.yml')
    repository_id = int(env['GITHUB_REPOSITORY_ID'])
    require(run['id'] == run_id and run['run_attempt'] == attempt, 'wrong or superseded CI attempt')
    require(run['status'] == 'completed' and run['conclusion'] == 'success', 'CI is not terminal successful')
    for key in ('repository', 'head_repository'):
        require(run[key]['full_name'] == cpu.REPO and run[key]['id'] == repository_id, 'foreign CI repository')
    require(run['event'] == 'workflow_dispatch' and run['head_branch'] == 'main' and run['head_sha'] == source['commit'],
            'only the exact owner-dispatched current-main build qualifies; tree equality is insufficient')
    require(run['path'] == workflow['path'] == cpu.WORKFLOW and run['workflow_id'] == workflow['id'] and
            run['name'] == workflow['name'] == 'CI Backend Build & Package', 'untrusted CI workflow')
    require(attempt == 1, 'Only the first approved build attempt qualifies')
    for actor in ('actor', 'triggering_actor'):
        require(run.get(actor, {}).get('login') == 'SelfMadeSE' and run[actor].get('id') == 273175456,
                'Unverified backend-build dispatcher')
    frontend_mode = github.qualify_build_jobs(run, get)
    listing = get(f'/actions/runs/{run_id}/artifacts?per_page=100')
    require(listing['total_count'] == len(listing['artifacts']) <= 100, 'partial artifact metadata')
    now = now or datetime.now(timezone.utc)
    def artifact(prefix, limit=cpu.MAX_ARCHIVE):
        matches = [a for a in listing['artifacts'] if a['name'] == f'{prefix}-{run_id}-{attempt}']
        require(len(matches) == 1, 'missing/ambiguous retained artifact: ' + prefix)
        item = matches[0]
        require(item.get('expired') is False and datetime.fromisoformat(item['expires_at'].replace('Z', '+00:00')) > now,
                'expired retained artifact')
        require(type(item.get('id')) is int and item['id'] > 0 and
                re.fullmatch(r'sha256:[0-9a-f]{64}', item.get('digest', '')) is not None, 'missing artifact ID/digest')
        binding = item['workflow_run']
        require(binding['id'] == run_id and binding['repository_id'] == binding['head_repository_id'] == repository_id and
                binding['head_sha'] == source['commit'] and binding['head_branch'] == 'main', 'artifact run binding mismatch')
        require(0 < item['size_in_bytes'] <= limit, 'invalid artifact size')
        return {'artifact_id': item['id'], 'artifact_digest': item['digest']}
    if frontend_mode == 'built-frontend':
        frontend = pages.built_identity(**artifact('tested-pages', 32 * 1024**2), run_id=run_id, run_attempt=attempt)
        require(frontend['source_commit'] == source['commit'] and frontend['source_tree'] == source['tree'],
                'new frontend differs from the exact backend source')
    else:
        frontend = retained_frontend.select()
    return {'repository': cpu.REPO, 'repository_id': repository_id, 'head_repository_id': repository_id,
            'run_id': run_id, 'run_attempt': attempt, 'event': 'workflow_dispatch', 'ref': 'refs/heads/main',
            'workflow_ref': cpu.REPO + '/' + cpu.WORKFLOW + '@refs/heads/main',
            'workflow_sha': source['commit'], 'source': source, 'pages': frontend,
            **artifact('tested-cpu-image')}


def download(selection, output):
    # GitHub's token is sent only to its fixed API; the one-use signed URL receives no token.
    status, headers, _ = github.request(github.API + '/actions/artifacts/' + str(selection['artifact_id']) + '/zip', token=True)
    require(status == 302, 'expected GitHub archive redirect')
    location = headers['Location']
    require(location.startswith('https://'), 'unsafe artifact destination')
    path = Path(output)
    require(not path.exists() and not path.is_symlink(), 'download output already exists')
    try:
        digest, total = hashlib.sha256(), 0
        with urllib.request.build_opener(github.NoRedirect).open(location, timeout=120) as response, path.open('xb') as stream:
            require(response.status == 200, 'artifact download failed')
            while chunk := response.read(1024**2):
                total += len(chunk)
                require(total <= cpu.MAX_ARCHIVE, 'oversize download')
                digest.update(chunk)
                stream.write(chunk)
        require('sha256:' + digest.hexdigest() == selection['artifact_digest'], 'GitHub artifact download digest mismatch')
    except BaseException:
        path.unlink(missing_ok=True)
        raise


def verify_pages(selection, archive, output):
    # Retained frontend keeps its original identity; built frontend binds this exact source/run.
    expected = selection['pages']
    # Reuse must still pass the original built-frontend provenance contract.
    bundle_expected = {**expected, 'mode': 'built-frontend'} if expected['mode'] == 'reused-built-frontend' else expected
    pages.unpack(pages.read_zip(archive, expected['artifact_digest']), bundle_expected, output)
    if expected['mode'] in ('retained-frontend-unchanged', 'reused-built-frontend'):
        require(cpu.digest(Path(output) / '_worker.js/index.js') == expected['worker_sha256'],
                'retained Worker bytes differ from the verified frontend artifact')



if __name__ == '__main__':
    action = sys.argv[1]
    if action == 'select':
        value = select(json.loads(Path(os.environ['GITHUB_EVENT_PATH']).read_text()), os.environ)
        Path(sys.argv[2]).write_text(json.dumps(value, sort_keys=True))
        if os.environ.get('GITHUB_OUTPUT'):
            with open(os.environ['GITHUB_OUTPUT'], 'a') as output:
                output.write('selection_sha256=' + cpu.digest(sys.argv[2]) + '\n')
    else:
        selection = json.loads(Path(sys.argv[2]).read_text())
        if action == 'download':
            download(selection, sys.argv[3])
        elif action == 'download-pages':
            download(selection['pages'], sys.argv[3])
        elif action == 'verify-pages':
            verify_pages(selection, sys.argv[3], sys.argv[4])
        else:
            raise SystemExit('unknown qualification action')
