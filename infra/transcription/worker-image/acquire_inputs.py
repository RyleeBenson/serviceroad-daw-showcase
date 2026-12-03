#!/usr/bin/env python3
"""Explicit ONLINE acquisition, separate from sealed/offline final installation.

Never imported by the runtime. Requires its explicit allow flag and the exact
base's Python layout. This resolves Python transitives once, records the result,
then seals every resulting byte; it does not claim reproducible resolution.
"""
import argparse
import hashlib
import json
import os
import re
from pathlib import Path
import shutil
import subprocess
import sys
import tarfile
import urllib.parse
import urllib.request

# Script execution uses the adjacent reviewed stdlib-only helper. No installation.
sys.dont_write_bytecode = True  # The verified source tree must never mutate on helper import.
sys.path.insert(0, str(Path(__file__).resolve().parent))
import sealed_bundle as bundle

HERE = Path(__file__).resolve().parent
PNPM_VERSION = '11.19.0'
BASE = bundle.BASE


DIAGNOSTIC_BYTES = 16 << 10
DIAGNOSTIC_LINES = 30
DIAGNOSTIC_LINE_CHARS = 400


def failed_command_detail(output, failure):
    """A bounded public diagnostic, never the command, environment or raw URL.

    Discard an incomplete leading line, overlong lines and lines that could carry
    credentials or query parameters. Full logs remain in acquisition evidence.
    """
    try:
        with Path(output).open('rb') as stream:
            stream.seek(0, os.SEEK_END)
            offset = max(0, stream.tell() - DIAGNOSTIC_BYTES)
            stream.seek(offset)
            raw = stream.read(DIAGNOSTIC_BYTES)
        if offset:
            raw = raw.partition(b'\n')[2]
        lines = raw.decode('utf-8', errors='replace').splitlines()
        safe = []
        for line in lines[-DIAGNOSTIC_LINES:]:
            # Strip terminal escapes before matching sensitive labels; remove
            # other control/non-ASCII characters from the printable diagnostic.
            line = re.sub(r'\x1b\][^\x07]*(?:\x07|\x1b\\)', '', line)
            line = re.sub(r'\x1b\[[0-?]*[ -/]*[@-~]', '', line)
            line = ''.join(c for c in line if 32 <= ord(c) < 127)
            if (len(line) > DIAGNOSTIC_LINE_CHARS or
                    re.search(r'(?i)(?:auth|token|password|passwd|secret|credential|'
                              r'cookie|bearer|api[-_]?key|private[-_ ]?key|'
                              r'-----BEGIN|-----END|[?&]|[A-Za-z0-9+/=_-]{40,}|'
                              r'\b(?:sig|signature|sas|key)\s*[:=])', line)):
                safe.append('[sensitive or overlong line omitted]')
                continue
            # Drop complete URLs, including userinfo, path, query and fragment.
            line = re.sub(r'(?i)\b[a-z][a-z0-9+.-]*://[^\s<>\"\']+', '[URL omitted]', line)
            safe.append(line)
        detail = dict(log=Path(output).name, tail=safe)
    except OSError:
        detail = dict(log=Path(output).name, tail=['[log unavailable]'])
    if isinstance(failure, subprocess.TimeoutExpired):
        detail['timeoutSeconds'] = failure.timeout
    else:
        detail['exitCode'] = failure.returncode
    return 'Acquisition subprocess failed: ' + json.dumps(detail, sort_keys=True)


def bounded(command, seconds, *, env, cwd=None, output=None):
    if output:
        try:
            with Path(output).open('xb') as stream:
                return subprocess.run(command, env=env, cwd=cwd, stdout=stream, stderr=subprocess.STDOUT,
                                      check=True, timeout=seconds)
        except (subprocess.CalledProcessError, subprocess.TimeoutExpired) as exc:
            # CalledProcessError/TimeoutExpired stringify argv, which must not
            # become the public diagnostic if a future command has a URL/token.
            raise bundle.BundleError(failed_command_detail(output, exc)) from None
    return subprocess.run(command, env=env, cwd=cwd, check=True, timeout=seconds)


def export_node(node, pnpm, workspace, out, evidence, *, env, lock_hash):
    """Reuse the successfully verified frozen lock, without offline re-resolution."""
    manifest = bundle.read_json(workspace / 'services/control-plane/package.json')
    for field in ('dependencies', 'optionalDependencies', 'devDependencies'):
        bundle.check(not any(value.startswith(('workspace:', 'link:', 'file:'))
                             for value in manifest.get(field, {}).values()),
                     'Control-plane export requires registry-only dependencies')
    lock = workspace / 'pnpm-lock.yaml'
    bundle.check(bundle.digest(lock) == lock_hash, 'Node frozen lock changed before export')
    # pnpm 11's legacy deploy disables frozen resolution and can require registry
    # metadata even when every tarball is cached. Use its shared-lock exporter.
    # This service has no workspace dependencies to inject; the CLI-only setting
    # permits that exporter without modifying the verified workspace or lock.
    # The preceding online frozen install already performed supply-chain checks.
    # --trust-lockfile prevents repeating their network requests during export;
    # package integrity, frozen deploy resolution and --ignore-scripts stay on.
    # Hoisting exports a portable file tree without recursively duplicating the
    # isolated link graph when the sealer flattens all remaining internal links.
    bounded([node, pnpm, '--filter', 'service-road-control-plane', '--prod', 'deploy',
             '--config.inject-workspace-packages=true', '--node-linker=hoisted', '--offline', '--ignore-scripts',
             '--trust-lockfile', str(out / 'node-export')],
            300, env=env, cwd=workspace, output=evidence / 'node-export.log')
    bundle.check(bundle.digest(lock) == lock_hash, 'Node frozen lock changed during export')


def fetch(url, target, sha256, maximum):
    target = Path(target)
    bundle.check(url.startswith('https://') and urllib.parse.urlparse(url).hostname in ('nodejs.org', 'huggingface.co'), 'Unapproved acquisition origin')
    bundle.mkdir(target.parent)
    h, count = hashlib.sha256(), 0
    # Redirects are required by the official HF CDN. Only hash-verified completed
    # bytes are admitted. No token, login or credential is supplied.
    with urllib.request.urlopen(url, timeout=60) as response, target.open('xb') as output:
        while True:
            block = response.read(8 << 20)
            if not block:
                break
            count += len(block)
            bundle.check(count <= maximum, 'Acquisition byte bound exceeded')
            h.update(block)
            output.write(block)
    bundle.check(h.hexdigest() == sha256, 'Acquired artifact hash differs: ' + target.name)
    target.chmod(0o644)
    return dict(url=url, bytes=count, sha256=h.hexdigest())


def prepare(args):
    repo, out = Path(args.repo).resolve(strict=True), Path(args.output).absolute()
    bundle.check(not out.exists(), 'Acquisition source context must be new')
    bundle.check(not out.is_relative_to(repo), 'Acquisition source context must be outside the checkout')
    out.mkdir(parents=True, mode=0o755)
    out.chmod(0o755)
    names = ['package.json', 'pnpm-lock.yaml', 'pnpm-workspace.yaml',
             'apps/web/package.json', 'services/control-plane/package.json']
    names += ['infra/transcription/' + name for name in bundle.SOURCE_FILES]
    names += ['infra/transcription/worker-image/' + name for name in
              (*bundle.WORKER_FILES, 'sealed_bundle.py', 'acquire_inputs.py', 'input-pins.json', 'Dockerfile', 'Dockerfile.acquire-and-build', 'acr-task.yaml')]
    names += [p.relative_to(repo).as_posix() for p in (repo / 'services/control-plane/src').rglob('*.mjs')]
    for name in sorted(set(names)):
        bundle.copy_file(repo / name, out / name, executable=False)
    bundle.copy_file(HERE / 'Dockerfile.acquire-and-build', out / 'Dockerfile.acquire-and-build', executable=False)
    bundle.copy_file(HERE / 'acr-task.yaml', out / 'acr-task.yaml', executable=False)
    bundle.check_pinned_sources(out, bundle.pins_from(out / 'infra/transcription/worker-image/input-pins.json'))
    copied = [p.relative_to(out).as_posix() for p in out.rglob('*') if p.is_file()]
    parents = sorted({parent.as_posix() + '/' for name in copied for parent in Path(name).parents if parent != Path('.')}, key=lambda v: (v.count('/'), v))
    (out / '.dockerignore').write_text('**\n!.dockerignore\n!acquisition-source.json\n' + ''.join('!' + name + '\n' for name in parents + sorted(copied)))
    (out / '.dockerignore').chmod(0o644)
    inventory = bundle.inventory(out)
    bundle.write_json(out / 'acquisition-source.json', dict(schemaVersion=1, baseImage=BASE, files=inventory,
                                                          onlineAcquisitionExecuted=False))
    print(json.dumps(dict(acquisitionSource=str(out), files=len(inventory),
                          sourceManifestSha256=bundle.digest(out / 'acquisition-source.json'),
                          onlineAcquisitionExecuted=False), sort_keys=True))


def acquire(args):
    bundle.check(args.allow_online_acquisition, 'Online acquisition requires --allow-online-acquisition')
    bundle.check(sys.platform == 'linux' and sys.version_info[:2] in ((3, 10), (3, 11)) and sys.prefix == '/opt/conda', 'Run only in the exact pinned PyTorch acquisition container')
    repo, out = Path(args.repo).resolve(strict=True), Path(args.output).absolute()
    bundle.check(out == Path('/prepared') and not out.exists(), 'Use a fresh acquisition container with absent /prepared')
    source_receipt = bundle.read_json(repo / 'acquisition-source.json')
    source_inventory = bundle.inventory(repo)
    source_inventory.pop('acquisition-source.json', None)
    expected_inventory = source_receipt.get('files', {})
    if source_receipt.get('baseImage') != BASE or expected_inventory != source_inventory:
        detail = dict(missing=sorted(set(expected_inventory) - set(source_inventory))[:10],
                      unexpected=sorted(set(source_inventory) - set(expected_inventory))[:10],
                      changed=sorted(name for name in set(expected_inventory) & set(source_inventory)
                                     if expected_inventory[name] != source_inventory[name])[:10])
        raise ValueError('Acquisition source inventory changed: ' + json.dumps(detail, sort_keys=True))
    pins = bundle.pins_from(HERE / 'input-pins.json')
    bundle.check_pinned_sources(repo, pins)
    package = bundle.read_json(repo / 'package.json')
    bundle.check(package.get('packageManager') == 'pnpm@' + PNPM_VERSION, 'Unexpected package manager pin')
    os.umask(0o022)
    out.mkdir(mode=0o755)
    evidence = out / 'acquisition-evidence'; evidence.mkdir(mode=0o755)
    env = dict(PATH='/opt/acquisition-node/bin:/opt/conda/bin:/usr/bin:/bin', HOME='/tmp/acquisition-home',
               TMPDIR='/tmp', LANG='C.UTF-8', CI='true', PIP_CONFIG_FILE='/dev/null',
               PIP_DISABLE_PIP_VERSION_CHECK='1', PIP_NO_INPUT='1',
               npm_config_userconfig='/dev/null', npm_config_registry='https://registry.npmjs.org/',
               HF_HUB_DISABLE_IMPLICIT_TOKEN='1', HF_HUB_DISABLE_TELEMETRY='1', HF_HUB_DISABLE_XET='1',
               PYTHONDONTWRITEBYTECODE='1', PYTHONNOUSERSITE='1')
    Path(env['HOME']).mkdir(mode=0o700)
    artifacts = {}
    node_archive = out / pins['node']['archive']
    artifacts['nodeArchive'] = fetch(pins['node']['url'], node_archive, pins['node']['sha256'], 64 << 20)
    node_root = Path('/opt/acquisition-node')
    bundle.check(not node_root.exists(), 'Acquisition Node destination already exists')
    node_root.mkdir(mode=0o755)
    # The complete archive is hash-pinned. Extract regular files only, with an
    # explicit prefix check; npm is invoked by its regular JS file, not a symlink.
    with tarfile.open(node_archive, 'r:xz') as archive:
        for member in archive:
            prefix = 'node-v24.19.0-linux-x64/'
            if member.isdir() and member.name.rstrip('/') == prefix.rstrip('/'):
                continue
            bundle.check(member.name.startswith(prefix), 'Unexpected Node archive root')
            if not member.isfile():
                continue
            name = bundle.safe_name(member.name[len(prefix):])
            target = node_root / name
            bundle.mkdir(target.parent)
            with archive.extractfile(member) as src, target.open('xb') as dst:
                shutil.copyfileobj(src, dst, 8 << 20)
            target.chmod(0o755 if member.mode & 0o111 else 0o644)
    node = str(node_root / 'bin/node')
    bounded([node, '--version'], 10, env=env, output=evidence / 'node-version.txt')
    # Exact top-level author pins; resolution here is intentionally ONLINE and
    # may differ in future. Freeze/report/hash the complete actual output below.
    bounded([sys.executable, '-I', '-m', 'venv', '--system-site-packages', '/opt/author'], 60, env=env)
    py = '/opt/author/bin/python'
    bounded([py, '-I', '-m', 'pip', '--isolated', 'install', '--no-cache-dir',
             '--index-url', 'https://pypi.org/simple', '--report', str(evidence / 'setuptools-bootstrap-report.json'),
             'setuptools==78.1.1'], 180, env=env, output=evidence / 'setuptools-bootstrap.log')
    bounded([py, '-I', '-m', 'pip', '--isolated', 'install', '--no-cache-dir', '--no-build-isolation',
             '--index-url', 'https://pypi.org/simple', '--report', str(evidence / 'python-install-report.json'),
             '-r', str(repo / 'infra/transcription/requirements-author.txt')], 900, env=env, output=evidence / 'python-install.log')
    report = bundle.read_json(evidence / 'python-install-report.json')
    for item in report.get('install', []):
        url = item.get('download_info', {}).get('url', '')
        bundle.check(urllib.parse.urlparse(url).hostname in ('files.pythonhosted.org', 'pypi.org'), 'Python dependency did not originate in official PyPI')
    bounded([py, '-I', '-m', 'pip', 'check'], 120, env=env, output=evidence / 'python-check.txt')
    bounded([py, '-I', '-m', 'pip', 'freeze', '--all'], 60, env=env, output=evidence / 'pip-freeze.txt')
    bounded([py, '-I', str(HERE / 'sealed_bundle.py'), 'capture-python',
             '--requirements', str(repo / 'infra/transcription/requirements-author.txt'),
             '--output', str(out / 'python-receipt.json')], 60, env=env)
    bundle.copy_tree(Path('/opt/author/lib') / f'python{sys.version_info.major}.{sys.version_info.minor}' / 'site-packages', out / 'author-site-packages')
    npm = str(node_root / 'lib/node_modules/npm/bin/npm-cli.js')
    bounded([node, npm, 'install', '--prefix', '/opt/acquisition-tools', '--ignore-scripts',
             '--no-audit', '--no-fund', '--registry=https://registry.npmjs.org/', '--save-exact', 'pnpm@' + PNPM_VERSION],
            300, env=env, output=evidence / 'pnpm-bootstrap.log')
    bundle.copy_file('/opt/acquisition-tools/package-lock.json', evidence / 'pnpm-tools-package-lock.json', executable=False)
    pnpm = '/opt/acquisition-tools/node_modules/pnpm/bin/pnpm.cjs'
    # Copy only manifests into a disposable workspace. No user source scripts,
    # pnpmfile hooks, .npmrc, credentials or generated work are admitted.
    workspace = Path('/tmp/acquisition-workspace'); workspace.mkdir(mode=0o755)
    for name in ('package.json', 'pnpm-lock.yaml', 'pnpm-workspace.yaml', 'apps/web/package.json', 'services/control-plane/package.json'):
        bundle.copy_file(repo / name, workspace / name, executable=False)
    lock_hash = bundle.digest(workspace / 'pnpm-lock.yaml')
    bounded([node, pnpm, '--version'], 20, env=env, output=evidence / 'pnpm-version.txt')
    bounded([node, pnpm, '--filter', 'service-road-control-plane...', 'install', '--prod',
             '--frozen-lockfile', '--ignore-scripts', '--registry=https://registry.npmjs.org/'],
            600, env=env, cwd=workspace, output=evidence / 'node-install.log')
    bundle.check(bundle.digest(workspace / 'pnpm-lock.yaml') == lock_hash, 'Node frozen lock changed')
    export_node(node, pnpm, workspace, out, evidence, env=env, lock_hash=lock_hash)
    # The resulting export must actually be self-contained; do not assume deploy
    # proves that. The sealer rejects any external link or dependency cycle.
    bundle.copy_tree(out / 'node-export/node_modules', out / 'control-plane-node_modules', node_package_code=True)
    bundle.check_node_tree(out / 'control-plane-node_modules', pins)
    for model in pins['models']:
        for row in bundle.model_rows(repo, model):
            url = row.get('url') or f"https://huggingface.co/{model['repository']}/resolve/{model['revision']}/{row['name']}"
            target = out / 'hub-cache' / bundle.snapshot_path(model) / row['name']
            artifacts[model['repository'] + '/' + row['name']] = fetch(url, target, row['sha256'], row.get('bytes', 12 << 30))
            bundle.check_model_file(target, row)
    receipt = dict(schemaVersion=1, baseImage=BASE, nodeVersion=pins['node']['version'], pnpmVersion=PNPM_VERSION,
                   nodeLockSha256=lock_hash, artifacts=artifacts,
                   acquisitionEvidence=bundle.inventory(evidence),
                   dependencyResolution='Python transitives resolved once from official PyPI; Node runtime installed from frozen pnpm lock',
                   byteReproducibleDependencyResolution=False, onlineAcquisitionExecuted=True,
                   imageBuilt=False, modelInitialized=False, gpuQualified=False, ownerAccepted=False)
    bundle.write_json(out / 'acquisition-receipt.json', receipt)
    command = [sys.executable, '-I', '-S', str(HERE / 'sealed_bundle.py'), 'seal', '--repo', str(repo),
               '--python-site-packages', str(out / 'author-site-packages'), '--python-receipt', str(out / 'python-receipt.json'),
               '--node-modules', str(out / 'control-plane-node_modules'), '--node-archive', str(node_archive),
               '--model-cache', str(out / 'hub-cache'), '--acquisition-evidence', str(evidence),
               '--acquisition-receipt', str(out / 'acquisition-receipt.json'), '--output', str(out / 'sealed-context')]
    completed = subprocess.run(command, env=env, capture_output=True, text=True, check=True, timeout=1200)
    seal = json.loads(completed.stdout)
    (out / 'sealed-context.sha256').write_text(seal['sealedContextSha256'] + '\n')
    print(json.dumps(dict(acquisitionComplete=True, sealedContextSha256=seal['sealedContextSha256'],
                          byteReproducibleDependencyResolution=False, modelInitialized=False, gpuQualified=False)))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest='command', required=True)
    for name in ('prepare', 'run'):
        p = commands.add_parser(name)
        p.add_argument('--repo', required=True); p.add_argument('--output', required=True)
        if name == 'run': p.add_argument('--allow-online-acquisition', action='store_true')
    args = parser.parse_args()
    try:
        prepare(args) if args.command == 'prepare' else acquire(args)
    except (bundle.BundleError, OSError, ValueError, KeyError, subprocess.SubprocessError) as exc:
        print('Acquisition refused/failed: ' + str(exc), file=sys.stderr)
        return 2
    return 0


if __name__ == '__main__':
    sys.exit(main())
