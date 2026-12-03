"""Build source-only layers from one owned, verified CPU image; no registry pulls.

The reviewed parent pin is an input, not an automatic newest-image selection.
A changed dependency, asset builder, or generated-metadata input fails closed.
"""
from datetime import datetime, timezone
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import urllib.request
import zipfile

from cpu_artifact import digest, git, require, source_identity, unpack
from build_cpu import selected_source, command
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'pages'))
from release import API, REPO, NoRedirect, api, request

PARENT_COMMIT = '7aff5e5402b52030043282e1b8f9a1ab9017e99b'
PARENT_TREE = '9aa04eedfbe6a8f2727296d0c79debaa6fdce22f'
PARENT_RUN, PARENT_ATTEMPT = 37987015147, 1
PARENT_ARTIFACT = 11643303435
PARENT_DIGEST = 'sha256:17bc076ac417974512dd5ebfc79706274a4e49c28724069db2d5f39b839c7d2d'
PARENT_IMAGE = 'sha256:30b05f53cb4bd4976a9cf94769056d4c6a915011d09b5cb31313b0742aadb87d'
MAX_DOWNLOAD = 2 * 1024**3
CONTEXT = 'services/control-plane'
# These source modules affect metadata already assembled outside /app.
ASSEMBLY_INPUTS = {'src/composition-timing.mjs', 'src/domain.mjs',
                   'src/part-performance-commands.mjs', 'src/performance-catalog.mjs',
                   'src/request-style-policy.mjs', 'src/song-performance.mjs',
                   'src/stem-runtime.mjs', 'src/wav.mjs'}
RUNTIME_DIRS = ('src', 'sql', 'scripts', 'tools')


def parent_metadata():
    run = api(f'/actions/runs/{PARENT_RUN}')
    require(run.get('id') == PARENT_RUN and run.get('run_attempt') == PARENT_ATTEMPT and
            run.get('head_sha') == PARENT_COMMIT and run.get('head_branch') == 'main' and
            run.get('status') == 'completed' and run.get('conclusion') == 'success' and
            run.get('event') == 'workflow_dispatch' and run.get('path') == '.github/workflows/ci.yml',
            'Owned CPU parent run no longer qualifies')
    for key in ('repository', 'head_repository'):
        require(run.get(key, {}).get('full_name') == REPO and
                run[key].get('id') == int(os.environ['GITHUB_REPOSITORY_ID']), 'Foreign parent repository')
    for key in ('actor', 'triggering_actor'):
        require(run.get(key, {}).get('login') == 'SelfMadeSE' and run[key].get('id') == 273175456,
                'Unverified parent dispatcher')
    artifact = api(f'/actions/artifacts/{PARENT_ARTIFACT}')
    require(artifact.get('id') == PARENT_ARTIFACT and artifact.get('digest') == PARENT_DIGEST and
            artifact.get('name') == f'tested-cpu-image-{PARENT_RUN}-{PARENT_ATTEMPT}' and
            artifact.get('expired') is False and 0 < artifact.get('size_in_bytes', 0) <= MAX_DOWNLOAD and
            datetime.fromisoformat(artifact['expires_at'].replace('Z', '+00:00')) > datetime.now(timezone.utc),
            'Owned CPU parent artifact changed or expired')
    binding = artifact.get('workflow_run', {})
    require(binding.get('id') == PARENT_RUN and binding.get('head_sha') == PARENT_COMMIT and
            binding.get('repository_id') == binding.get('head_repository_id') == int(os.environ['GITHUB_REPOSITORY_ID']),
            'Owned CPU artifact run binding differs')
    return artifact


def download_parent(path, size):
    status, headers, _ = request(API + f'/actions/artifacts/{PARENT_ARTIFACT}/zip', token=True)
    require(status == 302 and headers['Location'].startswith('https://'), 'Missing secure artifact download')
    # Never forward the GitHub token to artifact storage, or print its signed URL.
    try:
        with urllib.request.build_opener(NoRedirect).open(headers['Location'], timeout=90) as response, path.open('xb') as out:
            require(response.status == 200, 'Artifact storage did not return 200')
            total = 0
            while chunk := response.read(1024**2):
                total += len(chunk)
                require(total <= size <= MAX_DOWNLOAD, 'Oversize owned CPU download')
                out.write(chunk)
    except Exception:
        raise ValueError('Owned CPU artifact download failed; no registry fallback is permitted') from None
    require(total == size and 'sha256:' + digest(path) == PARENT_DIGEST, 'Owned CPU artifact bytes differ')


def source_rows(tree):
    rows = {}
    for entry in git('ls-tree', '-r', tree).splitlines():
        metadata, name = entry.split('\t', 1)
        mode, kind, sha = metadata.split()
        require(kind == 'blob' and mode in ('100644', '100755') and name not in rows,
                'Nonregular or duplicate runtime source')
        rows[name] = {'mode': mode, 'sha': sha}
    return rows


def verify_runtime_delta(parent, source):
    tree = parent['source']['build_context_tree']
    response = api('/git/trees/' + tree + '?recursive=1')
    require(response.get('sha') == tree and response.get('truncated') is False, 'Incomplete parent runtime source')
    before = {}
    for row in response['tree']:
        if row['type'] == 'tree':
            continue
        require(row['type'] == 'blob' and row['mode'] in ('100644', '100755') and row['path'] not in before,
                'Nonregular parent runtime source')
        before[row['path']] = {'mode': row['mode'], 'sha': row['sha']}
    after = source_rows('HEAD:' + CONTEXT)
    changed = sorted(name for name in before.keys() | after.keys() if before.get(name) != after.get(name))
    require(changed, 'No changed runtime source; retain the existing image instead')
    for name in changed:
        require((name.startswith('src/') or name.startswith('sql/') or name == 'openapi.yaml') and
                name not in ASSEMBLY_INPUTS, 'Owned-image overlay requires unchanged dependencies/assets/assembly: ' + name)
    require(all(name in before and before[name] == after.get(name) for name in ASSEMBLY_INPUTS),
            'Generated runtime metadata inputs differ')
    # The entire tree comparison includes package/lock files, Dockerfile, ignore
    # rules, asset tools, scripts, and every other non-runtime dependency input.
    return after, {'parent_context_tree': tree, 'current_context_tree': source['build_context_tree'],
                   'changed_paths': changed, 'unchanged_inputs': 'all-context-paths-except-src-sql-openapi',
                   'unchanged_assembly_inputs': sorted(ASSEMBLY_INPUTS)}


def stage_context(root, rows):
    for name, row in rows.items():
        if not (name.split('/')[0] in RUNTIME_DIRS or name == 'openapi.yaml'):
            continue
        target = root / name
        target.parent.mkdir(parents=True, exist_ok=True)
        data = subprocess.check_output(['git', 'show', 'HEAD:' + CONTEXT + '/' + name])
        target.write_bytes(data)
        target.chmod(0o755 if row['mode'] == '100755' else 0o644)
    require(all((root / name).is_dir() for name in RUNTIME_DIRS) and (root / 'openapi.yaml').is_file(),
            'Incomplete tracked runtime source')


def build(output):
    source = selected_source()
    require(os.environ.get('GITHUB_ACTIONS') == 'true' and os.environ.get('RUNNER_ENVIRONMENT') == 'github-hosted' and
            os.environ.get('GITHUB_RUN_ATTEMPT') == '1', 'Owned image assembly requires first disposable owner build')
    metadata = parent_metadata()
    with tempfile.TemporaryDirectory(prefix='owned-cpu-', dir=os.environ['RUNNER_TEMP']) as temp:
        root = Path(temp)
        archive = root / 'parent.zip'
        download_parent(archive, metadata['size_in_bytes'])
        # Hash-qualified metadata is inspected before the existing strict archive
        # validator; it never executes artifact-provided scripts.
        with zipfile.ZipFile(archive) as z:
            info = z.getinfo('release-manifest.json')
            require(info.file_size <= 8 * 1024**2, 'Oversize owned parent manifest')
            parent = json.loads(z.read(info))
        require(parent.get('source', {}).get('commit') == PARENT_COMMIT and
                parent['source'].get('tree') == PARENT_TREE and parent.get('run_id') == PARENT_RUN and
                parent.get('run_attempt') == PARENT_ATTEMPT and parent.get('image', {}).get('id') == PARENT_IMAGE,
                'Owned parent manifest identity differs')
        selected = {**parent, 'artifact_digest': PARENT_DIGEST}
        unpack(archive, selected, root / 'parent')
        rows, closure = verify_runtime_delta(parent, source)
        command('docker', 'load', '--input', str(root / 'parent/image.tar.gz'))
        old_tag = parent['image']['tag']
        info = json.loads(command('docker', 'image', 'inspect', old_tag))[0]
        require(info['Id'] == PARENT_IMAGE and info['Config']['Labels']['org.opencontainers.image.revision'] == PARENT_COMMIT,
                'Loaded parent image differs')
        require(info['Config']['User'] == 'node' and info['Config']['WorkingDir'] == '/app', 'Unexpected parent runtime config')
        # Loaded layers remain. Release the downloaded 1.6GB zip + inner archive
        # before building and repacking; delete only this isolated staging data.
        archive.unlink()
        shutil.rmtree(root / 'parent')
        context = root / 'context'
        context.mkdir()
        stage_context(context, rows)
        recipe = ('FROM ' + old_tag + '\nUSER root\nWORKDIR /app\n'
                  'RUN rm -rf /app/src /app/sql /app/scripts /app/tools /app/openapi.yaml\n'
                  'COPY --chown=node:node src /app/src\nCOPY --chown=node:node sql /app/sql\n'
                  'COPY --chown=node:node scripts /app/scripts\nCOPY --chown=node:node tools /app/tools\n'
                  'COPY --chown=node:node openapi.yaml /app/openapi.yaml\nUSER node\n')
        (context / 'Dockerfile').write_text(recipe)
        tag = 'service-road-control-ci:' + source['commit']
        # Docker's local driver uses its embedded builder and this already-loaded
        # exact local tag. No docker-container bootstrap or external FROM exists.
        # buildx inspect has no --format option. Its documented top-level
        # Driver field distinguishes the embedded driver without bootstrapping.
        builder = command('docker', 'buildx', 'inspect', 'default')
        drivers = [line.partition(':')[2].strip() for line in builder.splitlines()
                   if line.startswith('Driver:')]
        require(drivers == ['docker'],
                'Owned image assembly requires the embedded local Docker builder')
        subprocess.run(['docker', 'build', '--pull=false', '--network=none', '--platform', 'linux/amd64',
                        '--label', 'org.opencontainers.image.revision=' + source['commit'],
                        '--tag', tag, str(context)], check=True,
                       env={**os.environ, 'DOCKER_BUILDKIT': '1', 'BUILDX_BUILDER': 'default'})
        require(selected_source() == source, 'Source changed during owned-image assembly')
        built = json.loads(command('docker', 'image', 'inspect', tag))[0]
        require(built['Config']['Labels']['org.opencontainers.image.revision'] == source['commit'], 'Wrong assembled source label')
        require(built.get('RootFS', {}).get('Layers', [])[:len(info['RootFS']['Layers'])] == info['RootFS']['Layers'],
                'Owned parent filesystem layers were not retained exactly')
        for key in ('User', 'WorkingDir', 'Env', 'Cmd', 'Entrypoint', 'ExposedPorts', 'Volumes', 'Healthcheck', 'StopSignal'):
            require(built['Config'].get(key) == info['Config'].get(key), 'Runtime configuration changed: ' + key)
        def runtime(*args):
            return command('docker', 'run', '--rm', '--network', 'none', '--entrypoint', args[0], tag, *args[1:])
        toolchain = {'docker': command('docker', '--version'), 'node': runtime('node', '--version'),
                     'pnpm': runtime('pnpm', '--version'), 'python': runtime('python3', '--version'),
                     'packages': runtime('dpkg-query', '-W'),
                     'python_packages': runtime('/opt/reference-analysis/bin/pip', 'freeze', '--all')}
        for key in toolchain.keys() - {'docker'}:
            require(toolchain[key] == parent['build']['toolchain'][key], 'Retained runtime toolchain differs: ' + key)
        result = {'source': source, 'platform': 'linux/amd64', 'profile': 'cpu-api-worker-with-ordinary-v1',
                  'bases': parent['build']['bases'], 'toolchain': toolchain,
                  'resolved_dockerfile_sha256': hashlib.sha256(recipe.encode()).hexdigest(),
                  'assembly': {'mode': 'owned-image-source-overlay-v1',
                               'recipe_sha256': hashlib.sha256(recipe.encode()).hexdigest(),
                               'parent': {'commit': PARENT_COMMIT, 'tree': PARENT_TREE, 'run_id': PARENT_RUN,
                                          'run_attempt': PARENT_ATTEMPT, 'artifact_id': PARENT_ARTIFACT,
                                          'artifact_digest': PARENT_DIGEST, 'image_id': PARENT_IMAGE,
                                          'archive_sha256': parent['image']['archive_sha256']},
                               'parent_build': parent['build'], 'runtime_source_verification': closure,
                               'base_provenance': 'inherited-from-exact-owned-parent',
                               'registry_pulls': 'none', 'build_network': 'none'}}
        Path(output).write_text(json.dumps(result, sort_keys=True))


if __name__ == '__main__':
    build(sys.argv[1])
