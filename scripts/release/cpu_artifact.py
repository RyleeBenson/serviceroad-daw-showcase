"""Exact-byte CPU release data. No application or archive-provided code is run."""
import gzip
import hashlib
import json
import os
from pathlib import Path, PurePosixPath
import re
import shutil
import stat
import subprocess
import sys
import tarfile
import zipfile

REPO = 'SelfMadeSE/ServiceRoadDAW'
WORKFLOW = '.github/workflows/ci.yml'
MAX_ARCHIVE = 8 * 1024**3
MAX_UNPACKED = 24 * 1024**3
INPUTS = (WORKFLOW, 'scripts/package-tested-cpu.sh', 'scripts/release/build_cpu.py',
          'scripts/release/overlay_cpu.py',
          'scripts/release/cpu_artifact.py', 'scripts/pages/artifact.py', 'scripts/pages/retained_frontend.py',
          'scripts/pages/frontend_release.py',
          'services/control-plane/scripts/build-sampled-catalog.mjs',
          'services/control-plane/scripts/build-source-sample-catalog.mjs',
          'services/control-plane/scripts/build-stem-runtime.mjs',
          'services/control-plane/scripts/runtime-readiness.sh',
          'pnpm-lock.yaml', 'services/control-plane/Dockerfile',
          'services/control-plane/pnpm-lock.yaml',
          'services/control-plane/scripts/requirements-reference-analysis.lock')
FILES = {'image.tar.gz', 'image.tar.gz.sha256', 'image-id', 'commit', 'release-manifest.json'}


def require(ok, message):
    if not ok:
        raise ValueError(message)


def digest(path):
    with open(path, 'rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def git(*args):
    return subprocess.check_output(['git', *args], text=True).strip()


def source_identity():
    require(not git('diff', '--name-only', 'HEAD'), 'tracked checkout differs from the selected source')
    return {'commit': git('rev-parse', 'HEAD'), 'tree': git('rev-parse', 'HEAD^{tree}'),
            'build_context_tree': git('rev-parse', 'HEAD:services/control-plane'),
            'inputs': {name: digest(name) for name in INPUTS}}


def validate_manifest(manifest, expected):
    require(manifest.get('format') == 2, 'unsupported CPU manifest')
    for key in ('repository', 'repository_id', 'head_repository_id', 'run_id', 'run_attempt',
                'event', 'ref', 'workflow_ref', 'workflow_sha', 'source'):
        require(manifest.get(key) == expected[key], 'CPU manifest identity mismatch: ' + key)
    require(manifest.get('pages') == expected['pages'], 'paired Pages artifact mismatch')
    require(type(manifest['pages'].get('artifact_id')) is int and manifest['pages']['artifact_id'] > 0 and
            re.fullmatch(r'sha256:[0-9a-f]{64}', manifest['pages'].get('artifact_digest', '')) is not None,
            'invalid paired Pages artifact identity')
    frontend = manifest['pages']
    require(re.fullmatch(r'[0-9a-f]{40}', frontend.get('source_commit', '')) is not None and
            frontend.get('source_commit') == frontend.get('tested_commit') and
            re.fullmatch(r'[0-9a-f]{40}', frontend.get('source_tree', '')) is not None and
            re.fullmatch(r'[0-9a-f]{40}', frontend.get('web_tree', '')) is not None,
            'frontend source identity missing')
    if frontend.get('mode') == 'retained-frontend-unchanged':
        require(frontend['source_commit'] != expected['source']['commit'] and
                re.fullmatch(r'[0-9a-f]{64}', frontend.get('worker_sha256', '')) is not None,
                'distinct retained frontend/Worker identity required')
        frontend_build = 'reused_retained_artifact'
    elif frontend.get('mode') == 'reused-built-frontend':
        require(frontend['source_commit'] != expected['source']['commit'] and
                frontend.get('repository') == expected['repository'] and
                frontend.get('run_id') != expected['run_id'] and frontend.get('run_attempt') == 1 and
                frontend.get('event') == 'workflow_dispatch' and frontend.get('pull_request') is None and
                re.fullmatch(r'[0-9a-f]{64}', frontend.get('worker_sha256', '')) is not None and
                'deployment_id' not in frontend and 'deployment_receipt' not in frontend,
                'reused frontend must retain its original distinct build identity')
        receipt = frontend.get('build_receipt', {})
        require(receipt.get('workflow') == WORKFLOW and receipt.get('run_id') == frontend['run_id'] and
                receipt.get('run_attempt') == 1 and receipt.get('source_commit') == frontend['source_commit'] and
                type(receipt.get('job_id')) is int and receipt['job_id'] > 0 and
                receipt.get('job_conclusion') == 'success' and receipt.get('run_conclusion') == 'success' and
                type(receipt.get('cpu_job_id')) is int and receipt['cpu_job_id'] > 0 and
                receipt.get('cpu_job_conclusion') == 'success' and
                receipt.get('evidence_kind') == 'successful-fixed-ci-and-frontend-artifact',
                'reused frontend requires exact successful frontend, CPU job and original CI evidence')
        inputs = frontend.get('build_inputs', {})
        reuse = frontend.get('reuse_verification', {})
        require(set(inputs) == {'package.json', 'pnpm-lock.yaml', 'pnpm-workspace.yaml',
                               WORKFLOW, 'scripts/pages/artifact.py'} and
                all(re.fullmatch(r'[0-9a-f]{64}', value) is not None for value in inputs.values()) and
                reuse.get('web_tree') == frontend['web_tree'] and reuse.get('build_inputs') == inputs and
                re.fullmatch(r'[0-9a-f]{64}', reuse.get('workspace_package_sha256', '')) is not None and
                reuse.get('workflow_delta') == 'cpu-image-job-only',
                'reused frontend effective build-input evidence missing')
        workflow = reuse.get('workflow_verification', {})
        require(workflow.get('original_sha256') == inputs[WORKFLOW] and
                workflow.get('current_sha256') == expected['source']['inputs'][WORKFLOW] and
                workflow.get('frontend_sections_sha256') == '544bda061be8967e85c9bca9b74026b5f748db6cf45e8c86145293487ee82da1' and
                workflow.get('unchanged_jobs') == ['frontend-identity', 'frontend-build'] and
                workflow.get('mutable_job') == 'cpu-image', 'Unverified frontend workflow reuse boundary')
        frontend_build = 'reused_retained_artifact'
    else:
        require(frontend.get('mode') == 'built-frontend' and
                frontend['source_commit'] == expected['source']['commit'] and
                frontend['source_tree'] == expected['source']['tree'] and
                frontend.get('repository') == expected['repository'] and
                frontend.get('run_id') == expected['run_id'] and
                frontend.get('run_attempt') == expected['run_attempt'] == 1 and
                frontend.get('event') == 'workflow_dispatch' and frontend.get('pull_request') is None,
                'new frontend must belong to this exact paired build')
        inputs = frontend.get('build_inputs', {})
        require(set(inputs) == {'package.json', 'pnpm-lock.yaml', 'pnpm-workspace.yaml',
                               WORKFLOW, 'scripts/pages/artifact.py'} and
                all(re.fullmatch(r'[0-9a-f]{64}', value) is not None for value in inputs.values()),
                'new frontend effective build-input identity missing')
        frontend_build = 'compiled_once'
    require(manifest.get('release_policy') == 'deploy-first-test-live-v1', 'unknown release policy')
    require(manifest.get('checks') == {'frontend_artifact_identity': 'success', 'cpu_build': 'success',
            'archive_integrity_and_startup': 'success'}, 'incomplete build/package evidence')
    require(manifest.get('diagnostics') == {
        'offline_source_suites': 'not_run', 'offline_browser': 'not_run',
        'sampled_audio': 'not_run', 'live_studio': 'not_run', 'frontend_build': frontend_build}, 'dishonest or ambiguous diagnostic scope')
    image = manifest.get('image', {})
    require(image.get('tag') == 'service-road-control-ci:' + expected['source']['commit'], 'wrong CPU image tag')
    require(re.fullmatch(r'sha256:[0-9a-f]{64}', image.get('id', '')) is not None, 'invalid image ID')
    require(re.fullmatch(r'[0-9a-f]{64}', image.get('archive_sha256', '')) is not None, 'invalid archive hash')
    build = manifest.get('build', {})
    require(build.get('platform') == 'linux/amd64', 'unsupported platform')
    require(build.get('source') == expected['source'], 'build inputs differ from source')
    require(build.get('profile') == 'cpu-api-worker-with-ordinary-v1', 'unqualified runtime profile')
    require(isinstance(build.get('bases'), dict) and set(build['bases']) == {
        'debian:bookworm-slim', 'python:3.12.12-slim-bookworm', 'node:22.22.0-bookworm-slim', 'gcc:13-bookworm'}, 'missing base provenance')
    for base in build['bases'].values():
        require(re.fullmatch(r'[^\s@]+@sha256:[0-9a-f]{64}', base.get('reference', '')) is not None,
                'unpinned base image')
        require(re.fullmatch(r'sha256:[0-9a-f]{64}', base.get('image_id', '')) is not None, 'missing base config ID')
    require(set(build.get('toolchain', {})) == {'docker', 'node', 'pnpm', 'python', 'packages', 'python_packages'},
            'missing effective toolchain/dependencies')
    require(all(isinstance(v, str) and v.strip() for v in build['toolchain'].values()), 'empty toolchain evidence')
    assembly = build.get('assembly')
    if assembly is not None:
        require(assembly.get('mode') == 'owned-image-source-overlay-v1' and
                assembly.get('base_provenance') == 'inherited-from-exact-owned-parent' and
                assembly.get('registry_pulls') == assembly.get('build_network') == 'none',
                'Unknown owned-image assembly policy')
        parent, inherited = assembly.get('parent', {}), assembly.get('parent_build', {})
        require(parent.get('commit') == '7aff5e5402b52030043282e1b8f9a1ab9017e99b' and
                parent.get('tree') == '9aa04eedfbe6a8f2727296d0c79debaa6fdce22f' and
                parent.get('run_id') == 37987015147 and parent.get('run_attempt') == 1 and
                parent.get('artifact_id') == 11643303435 and
                parent.get('artifact_digest') == 'sha256:17bc076ac417974512dd5ebfc79706274a4e49c28724069db2d5f39b839c7d2d' and
                parent.get('image_id') == 'sha256:30b05f53cb4bd4976a9cf94769056d4c6a915011d09b5cb31313b0742aadb87d' and
                re.fullmatch(r'[0-9a-f]{64}', parent.get('archive_sha256', '')) is not None,
                'Unqualified owned parent identity')
        require(inherited.get('source', {}).get('commit') == parent['commit'] and
                inherited['source'].get('tree') == parent['tree'] and
                inherited.get('platform') == build['platform'] and inherited.get('profile') == build['profile'] and
                inherited.get('bases') == build['bases'], 'Inherited parent provenance differs')
        require(all(build['toolchain'][key] == inherited.get('toolchain', {}).get(key)
                    for key in build['toolchain'] if key != 'docker'), 'Inherited runtime toolchain differs')
        closure = assembly.get('runtime_source_verification', {})
        require(closure.get('parent_context_tree') == inherited['source']['build_context_tree'] and
                closure.get('current_context_tree') == expected['source']['build_context_tree'] and
                closure.get('unchanged_inputs') == 'all-context-paths-except-src-sql-openapi' and
                closure.get('unchanged_assembly_inputs') == ['src/composition-timing.mjs', 'src/domain.mjs',
                                                           'src/part-performance-commands.mjs', 'src/performance-catalog.mjs',
                                                           'src/request-style-policy.mjs', 'src/song-performance.mjs',
                                                           'src/stem-runtime.mjs', 'src/wav.mjs'],
                'Owned image source closure differs')
        paths = closure.get('changed_paths')
        require(isinstance(paths, list) and paths and paths == sorted(set(paths)) and
                all(isinstance(name, str) and (name.startswith('src/') or name.startswith('sql/') or name == 'openapi.yaml') and
                    name not in closure['unchanged_assembly_inputs'] for name in paths), 'Invalid overlay source delta')
        require(re.fullmatch(r'[0-9a-f]{64}', assembly.get('recipe_sha256', '')) is not None and
                assembly['recipe_sha256'] == build.get('resolved_dockerfile_sha256') and
                'scripts/release/overlay_cpu.py' in expected['source']['inputs'], 'Missing overlay recipe provenance')
    return manifest


def pack(root, pages, build, env=os.environ):
    root = Path(root)
    event = json.loads(Path(env['GITHUB_EVENT_PATH']).read_text())
    source = source_identity()
    require(env['GITHUB_EVENT_NAME'] == 'workflow_dispatch' and env['GITHUB_REF'] == 'refs/heads/main', 'CPU packages require an owner-dispatched main build')
    require(source['commit'] == env['RELEASE_COMMIT'] == env['GITHUB_SHA'] == env['GITHUB_WORKFLOW_SHA'], 'source/workflow drift')
    frontend = json.loads(Path(pages).read_text())
    manifest = {'format': 2, 'release_policy': 'deploy-first-test-live-v1', 'repository': env['GITHUB_REPOSITORY'],
                'repository_id': int(env['GITHUB_REPOSITORY_ID']), 'head_repository_id': event['repository']['id'],
                'run_id': int(env['GITHUB_RUN_ID']), 'run_attempt': int(env['GITHUB_RUN_ATTEMPT']),
                'event': env['GITHUB_EVENT_NAME'], 'ref': env['GITHUB_REF'],
                'workflow_ref': env['GITHUB_WORKFLOW_REF'], 'workflow_sha': env['GITHUB_WORKFLOW_SHA'],
                'source': source, 'pages': frontend,
                'checks': {'frontend_artifact_identity': env['SOURCE_RESULT'], 'cpu_build': env['CPU_BUILD_RESULT'],
                           'archive_integrity_and_startup': env['CPU_PACKAGE_RESULT']},
                'diagnostics': {'offline_source_suites': 'not_run', 'offline_browser': 'not_run',
                                'sampled_audio': 'not_run', 'live_studio': 'not_run',
                                'frontend_build': 'compiled_once' if frontend.get('mode') == 'built-frontend' else 'reused_retained_artifact'},
                'image': {'id': (root / 'image-id').read_text().strip(),
                          'tag': 'service-road-control-ci:' + source['commit'],
                          'archive_sha256': digest(root / 'image.tar.gz')},
                'build': json.loads(Path(build).read_text())}
    require(manifest['repository'] == REPO and manifest['repository_id'] == manifest['head_repository_id'], 'foreign CPU repository')
    require(manifest['workflow_ref'] == REPO + '/' + WORKFLOW + '@refs/heads/main', 'untrusted build workflow')
    validate_manifest(manifest, manifest)
    (root / 'release-manifest.json').write_text(json.dumps(manifest, sort_keys=True))


def verify_tar(path, image, source_commit):
    """Validate the Docker save envelope, including gzip trailer, without extracting layers."""
    names, small, total = set(), {}, 0
    with gzip.open(path, 'rb') as compressed:
        with tarfile.open(fileobj=compressed, mode='r|') as archive:
            for entry in archive:
                name = entry.name.rstrip('/') if entry.isdir() else entry.name
                p = PurePosixPath(name)
                require(name and not p.is_absolute() and str(p) == name and '..' not in p.parts and
                        '\\' not in name and all(ord(c) >= 32 for c in name), 'unsafe Docker archive path')
                require(name not in names and len(names) < 100000, 'duplicate/oversize Docker archive')
                names.add(name)
                require(entry.isdir() or entry.isfile(), 'nonregular Docker archive member')
                total += entry.size
                require(total <= MAX_UNPACKED, 'oversize Docker archive')
                if entry.isfile():
                    stream = archive.extractfile(entry)
                    # Retain only the image configuration and manifest, never layer data.
                    config_hash = image['id'].split(':')[1]
                    is_metadata = name == 'manifest.json' or name.endswith('.json') or name == 'blobs/sha256/' + config_hash
                    if is_metadata:
                        require(entry.size <= 8 * 1024**2 and sum(len(data) for data in small.values()) + entry.size <= 32 * 1024**2,
                                'oversize Docker metadata')
                        small[name] = stream.read()
                    else:
                        shutil.copyfileobj(stream, _Sink(), 1024**2)
        # tar readers stop at the end markers; gzip still must validate its CRC/trailer.
        while chunk := compressed.read(1024**2):
            total += len(chunk)
            require(total <= MAX_UNPACKED, 'oversize trailing gzip data')
            require(not any(chunk), 'unexpected trailing Docker archive data')
    listing = json.loads(small.get('manifest.json', b'null'))
    require(isinstance(listing, list) and len(listing) == 1, 'expected exactly one Docker image')
    record = listing[0]
    require(record.get('RepoTags') == [image['tag']], 'Docker archive tag mismatch')
    config = small.get(record.get('Config'))
    require(config is not None and 'sha256:' + hashlib.sha256(config).hexdigest() == image['id'], 'Docker config/image mismatch')
    actual_config = json.loads(config)
    require(isinstance(actual_config, dict) and actual_config.get('os') == 'linux' and actual_config.get('architecture') == 'amd64',
            'Docker runtime platform mismatch')
    runtime = actual_config.get('config')
    require(isinstance(runtime, dict) and isinstance(runtime.get('Labels'), dict) and
            runtime['Labels'].get('org.opencontainers.image.revision') == source_commit,
            'Docker source label mismatch')
    require(isinstance(record.get('Layers'), list) and record['Layers'] and
            all(layer in names for layer in record['Layers']), 'missing Docker layers')


class _Sink:
    def write(self, data):
        return len(data)


def unpack(path, expected, output):
    require(Path(path).stat().st_size <= MAX_ARCHIVE, 'oversize GitHub archive')
    require('sha256:' + digest(path) == expected['artifact_digest'], 'GitHub artifact digest mismatch')
    root = Path(output)
    require(not root.exists() and not root.is_symlink(), 'output must be new isolated directory')
    root.mkdir(mode=0o700, parents=True)
    try:
        with zipfile.ZipFile(path) as archive:
            entries = archive.infolist()
            require(len(entries) == len(FILES) and {i.filename for i in entries} == FILES, 'unexpected CPU archive paths')
            require(sum(i.file_size for i in entries) <= MAX_ARCHIVE, 'oversize CPU archive')
            for info in entries:
                mode = info.external_attr >> 16
                require(stat.S_IFMT(mode) in (0, stat.S_IFREG) and not (mode & 0o111) and
                        not info.is_dir() and not (info.flag_bits & 1), 'unsafe CPU archive entry')
                require(info.filename == 'image.tar.gz' or info.file_size <= 8 * 1024**2, 'oversize CPU metadata')
                with archive.open(info) as source, (root / info.filename).open('xb') as target:
                    shutil.copyfileobj(source, target, 1024**2)
                (root / info.filename).chmod(0o600)
        manifest = validate_manifest(json.loads((root / 'release-manifest.json').read_text()), expected)
        image = manifest['image']
        require((root / 'commit').read_text() == expected['source']['commit'] + '\n', 'archive commit mismatch')
        require((root / 'image-id').read_text() == image['id'] + '\n', 'archive image identity mismatch')
        require(digest(root / 'image.tar.gz') == image['archive_sha256'], 'inner archive checksum mismatch')
        require((root / 'image.tar.gz.sha256').read_text() == image['archive_sha256'] + '  image.tar.gz\n', 'inner checksum record mismatch')
        verify_tar(root / 'image.tar.gz', image, expected['source']['commit'])
        return manifest
    except BaseException:
        shutil.rmtree(root)
        raise


if __name__ == '__main__':
    if sys.argv[1] == 'pack':
        pack(*sys.argv[2:])
    elif sys.argv[1] == 'unpack':
        unpack(sys.argv[2], json.loads(Path(sys.argv[3]).read_text()), sys.argv[4])
    else:
        raise SystemExit('expected pack or unpack')
