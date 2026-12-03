"""Resolve immutable build inputs, then record the one image built from them."""
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import sys

from cpu_artifact import source_identity, require

BUILDKIT_IMAGE = 'moby/buildkit:v0.34.0'
CACHE_SCOPE = 'service-road-cpu-linux-amd64-main-v1'


def command(*args):
    return subprocess.check_output(args, text=True).strip()


def selected_source():
    env = os.environ
    require(env.get('GITHUB_EVENT_NAME') == 'workflow_dispatch' and env.get('GITHUB_REF') == 'refs/heads/main' and
            env.get('GITHUB_REPOSITORY') == 'SelfMadeSE/ServiceRoadDAW', 'image build requires owner-dispatched trusted main')
    source = source_identity()
    require(source['commit'] == env['RELEASE_COMMIT'] == env['GITHUB_SHA'], 'image build source drift')
    return source


def resolve_image(reference):
    subprocess.run(['docker', 'pull', '--platform', 'linux/amd64', reference], check=True)
    info = json.loads(command('docker', 'image', 'inspect', reference))[0]
    require(len(info['RepoDigests']) == 1 and '@sha256:' in info['RepoDigests'][0], 'ambiguous base digest')
    return {'reference': info['RepoDigests'][0], 'image_id': info['Id']}


def prepare(output, cached=True):
    source = selected_source()
    dockerfile = Path('services/control-plane/Dockerfile').read_text()
    # Bind the fresh runtime trust update to this exact accepted source while
    # retaining the expensive unchanged builder-stage caches. No mutable nonce.
    require(re.fullmatch(r'[0-9a-f]{40}', source['commit']) is not None,
            'invalid security refresh source identity')
    marker = 'ARG SECURITY_BUILD_NONCE\n'
    require(dockerfile.count(marker) == 1, 'security refresh marker must be exact and unique')
    dockerfile = dockerfile.replace(marker, 'ARG SECURITY_BUILD_NONCE=' + source['commit'] + '\n')
    bases, stages = {}, set()
    for line in dockerfile.splitlines():
        match = re.fullmatch(r'FROM (\S+)(?: AS (\S+))?', line)
        if not match:
            continue
        base, stage = match.groups()
        if base not in stages:
            bases[base] = resolve_image(base)
            dockerfile = dockerfile.replace('FROM ' + base + ' ', 'FROM ' + bases[base]['reference'] + ' ')
        if stage:
            stages.add(stage)
    pinned = Path(os.environ['RUNNER_TEMP']) / 'cpu-pinned.Dockerfile'
    pinned.write_text(dockerfile)
    seed = {'source': source, 'platform': 'linux/amd64', 'profile': 'cpu-api-worker-with-ordinary-v1',
            'bases': bases, 'security_refresh_commit': source['commit'],
            'resolved_dockerfile_sha256': hashlib.sha256(pinned.read_bytes()).hexdigest()}
    if cached:
        # The builder is also pinned to the exact resolved official image.
        seed['builder_image'] = resolve_image(BUILDKIT_IMAGE)
    Path(output).write_text(json.dumps(seed, sort_keys=True))
    if cached:
        with open(os.environ['GITHUB_OUTPUT'], 'a') as github_output:
            github_output.write('buildkit_image=' + seed['builder_image']['reference'] + '\n')
    return seed


def record(prepared, output):
    seed = json.loads(Path(prepared).read_text())
    source = selected_source()
    require(seed['source'] == source, 'source changed after immutable build-input capture')
    pinned = Path(os.environ['RUNNER_TEMP']) / 'cpu-pinned.Dockerfile'
    require(hashlib.sha256(pinned.read_bytes()).hexdigest() == seed['resolved_dockerfile_sha256'],
            'resolved Dockerfile changed during the build')
    tag = 'service-road-control-ci:' + source['commit']
    info = json.loads(command('docker', 'image', 'inspect', tag))[0]
    require(info.get('Config', {}).get('Labels', {}).get('org.opencontainers.image.revision') == source['commit'],
            'built image source label differs')
    if 'builder_image' in seed:
        require(info['Id'] == os.environ['BUILT_IMAGE_ID'], 'build action and loaded image identities differ')
        nodes = json.loads(os.environ['CPU_BUILDER_NODES'])
        require(len(nodes) == 1 and nodes[0].get('status') == 'running' and
                nodes[0].get('buildkit') == 'v0.34.0', 'unexpected pinned BuildKit runtime')
        seed['builder'] = {'image': seed.pop('builder_image'), 'driver': 'docker-container',
                           'buildx': command('docker', 'buildx', 'version'),
                           'buildkit': nodes[0]['buildkit']}
        seed['cache'] = {'backend': 'gha-v2', 'scope': CACHE_SCOPE, 'mode': 'max',
                         'import_export': 'requested', 'cache_hit_and_export_success': 'not_asserted'}
    def runtime(*args):
        return command('docker', 'run', '--rm', '--network', 'none', '--entrypoint', args[0], tag, *args[1:])
    seed['toolchain'] = {'docker': command('docker', '--version'),
                        'node': runtime('node', '--version'), 'pnpm': runtime('pnpm', '--version'),
                        'python': runtime('python3', '--version'),
                        'packages': runtime('dpkg-query', '-W'),
                        'python_packages': runtime('/opt/reference-analysis/bin/pip', 'freeze', '--all')}
    Path(output).write_text(json.dumps(seed, sort_keys=True))


def build(output):
    """Preserve the original explicit uncached command; CI selects prepare/record."""
    selected_source()
    prepared = str(Path(os.environ['RUNNER_TEMP']) / 'cpu-build-inputs.json')
    seed = prepare(prepared, cached=False)
    source = seed['source']
    subprocess.run(['docker', 'build', '--target', 'runner', '--platform', 'linux/amd64', '--label',
                    'org.opencontainers.image.revision=' + source['commit'],
                    '-f', str(Path(os.environ['RUNNER_TEMP']) / 'cpu-pinned.Dockerfile'),
                    '-t', 'service-road-control-ci:' + source['commit'], 'services/control-plane'], check=True,
                   env={**os.environ, 'DOCKER_BUILDKIT': '1'})
    record(prepared, output)


if __name__ == '__main__':
    if sys.argv[1] == 'prepare':
        prepare(sys.argv[2])
    elif sys.argv[1] == 'record':
        record(sys.argv[2], sys.argv[3])
    else:
        build(sys.argv[1])
