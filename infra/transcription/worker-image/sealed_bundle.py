#!/usr/bin/env python3
"""Create/verify a bounded, offline-only Docker context. Standard library only.

This deliberately does not acquire or resolve dependencies, credentials or model
weights. A content seal is an inventory/integrity boundary, not an assertion that
unreviewed input software is safe or a GPU inference has succeeded.
"""
import argparse
import hashlib
import importlib.metadata
import json
import os
from pathlib import Path, PurePosixPath
import platform
import re
import shutil
import stat
import subprocess
import sys
import tarfile

HERE = Path(__file__).resolve().parent
BASE = 'docker.io/pytorch/pytorch@sha256:dab81780fd94483b67b4b5679cc0024939b08e48540d39476d284cb29002ed69'
NODE_SHA = '14b342e71204f811bde6153be8e04b62aef63c236fef92b55f9c83154b409647'
MAX_FILES = 200000
MAX_BYTES = 32 << 30
SOURCE_FILES = (
    'author_adapter.py', 'author_helpers.py', 'author_multiwindow.py', 'author_integrity.py',
    'author-sources.json', 'parent-sources.json', 'requirements-author.txt',
    'envelope.schema.json', 'envelope-multiwindow.schema.json',
)
WORKER_FILES = ('runtime.mjs', 'blob-store.mjs', 'supervisor.py')
RESERVED = {'bundle.json', 'SHA256SUMS'}
NODE_PACKAGE_PREFIX = 'payload/opt/service-road/services/control-plane/node_modules'
# Active only while constructing one new context. Leave metadata/headroom rather
# than filling the disk before the final inventory discovers a combined overflow.
_SEAL_BUDGET = None


class BundleError(ValueError):
    pass


def check(condition, message):
    if not condition:
        raise BundleError(message)


def safe_name(name):
    check(isinstance(name, str) and name and not any(ord(c) < 32 or ord(c) > 126 for c in name), 'Invalid bundle path')
    check('\\' not in name and not name.startswith('/') and all(p not in ('', '.', '..') for p in name.split('/')), 'Unsafe bundle path: ' + name)
    check(PurePosixPath(name).as_posix() == name, 'Noncanonical bundle path')
    return name


# Published SDK implementation folders, not stored user credentials. These exact
# package versions are in the frozen Node closure. Keep the exception confined to
# package metadata, dist targets and JavaScript/type/source-map paths; never apply
# it to a bare user input tree or accept JSON/key/config files in these folders.
# This name classification is not credential-safety or package-provenance proof:
# callers admit Node dependencies separately; frozen integrity and sealed hashes
# establish the bytes, not a package's self-declared name/version.
SDK_CREDENTIAL_CODE = {
    'identity': ('4.13.3', frozenset(('browser', 'commonjs', 'esm', 'workerd'))),
    'storage-common': ('12.5.0', frozenset(('browser', 'commonjs', 'esm', 'react-native'))),
}


def sdk_credential_code(parts, index, root):
    if root is None or index < 4:
        return False
    scope, package, dist, target = parts[index - 4:index]
    expected = SDK_CREDENTIAL_CODE.get(package)
    if scope != '@azure' or dist != 'dist' or not expected or target not in expected[1]:
        return False
    suffix = parts[index + 1:]
    if package == 'identity' and suffix[:1] == ('managedIdentityCredential',):
        suffix = suffix[1:]
    if suffix and (len(suffix) != 1 or re.fullmatch(
            r'[A-Za-z][A-Za-z0-9-]*\.(?:js|mjs|d\.ts|d\.mts)(?:\.map)?', suffix[0]) is None):
        return False
    manifest_path = Path(root).joinpath(*parts[:index - 2], 'package.json')
    try:
        manifest = read_json(manifest_path, maximum=64 << 10)
    except (OSError, ValueError):
        return False
    return (manifest.get('name') == '@azure/' + package and manifest.get('version') == expected[0]
            and (bool(suffix) or Path(root).joinpath(*parts).is_dir()))


def reject_secret_name(name, *, root=None, node_package_code=False):
    parts = PurePosixPath(name).parts
    public_ca_bundle = parts[-2:] == ('certifi', 'cacert.pem')
    for index, part in enumerate(parts):
        sdk_code = node_package_code and part == 'credentials' and sdk_credential_code(parts, index, root)
        check((part != 'credentials' or sdk_code)
              and part not in ('.git', '.ssh', '.aws', '.azure', '.npmrc', '.pypirc', 'access-pin')
              and not part.startswith('.env') and (not part.endswith(('.pem', '.key', '.pfx', '.p12')) or (public_ca_bundle and part == 'cacert.pem')),
              'Credential/configuration-like path is not permitted in the build context: ' + name)


def digest(path):
    h = hashlib.sha256()
    with Path(path).open('rb') as stream:
        for block in iter(lambda: stream.read(8 << 20), b''):
            h.update(block)
    return h.hexdigest()


def write_json(path, value):
    Path(path).write_text(json.dumps(value, sort_keys=True, indent=2) + '\n', encoding='utf-8')
    Path(path).chmod(0o644)


def read_json(path, maximum=32 << 20):
    check(Path(path).stat().st_size <= maximum, 'JSON exceeds bound: ' + str(path))
    return json.loads(Path(path).read_text(encoding='utf-8'))


def inventory(root, *, node_package_prefix=None):
    """Enumerate regular files only; do not follow a context symlink, even a dir."""
    root = Path(root)
    check(root.is_dir() and not root.is_symlink(), 'Context must be a nonsymlink directory')
    rows = {}
    total = 0
    for current, dirs, files in os.walk(root, followlinks=False):
        for name in sorted(dirs + files):
            path = Path(current) / name
            relative = safe_name(path.relative_to(root).as_posix())
            reject_secret_name(relative, root=root, node_package_code=(node_package_prefix is not None and
                               (node_package_prefix == '.' or relative.startswith(node_package_prefix + '/'))))
            mode = path.lstat().st_mode
            check(not stat.S_ISLNK(mode), 'Symlink in sealed context: ' + relative)
            check(stat.S_ISDIR(mode) or stat.S_ISREG(mode), 'Special file in context: ' + relative)
            if stat.S_ISDIR(mode):
                check(stat.S_IMODE(mode) == 0o755, 'Directory mode differs: ' + relative)
                continue
            total += path.stat().st_size
            check(len(rows) < MAX_FILES and total <= MAX_BYTES, 'Bundle exceeds bounded size/file count')
            check(stat.S_IMODE(mode) in (0o644, 0o755), 'Unsafe file permissions: ' + relative)
            rows[relative] = dict(bytes=path.stat().st_size, sha256=digest(path), mode=stat.S_IMODE(mode))
    return dict(sorted(rows.items()))


def directory_inventory(root):
    return sorted(path.relative_to(root).as_posix() for path in Path(root).rglob('*') if path.is_dir())


def mkdir(path):
    path = Path(path)
    missing = []
    current = path
    while not current.exists():
        missing.append(current)
        current = current.parent
    path.mkdir(parents=True, exist_ok=True)
    # Normalize newly made context ancestors even under a private caller umask.
    for created in missing:
        created.chmod(0o755)
    path.chmod(0o755)


def account_copy(size):
    if _SEAL_BUDGET is not None:
        _SEAL_BUDGET['files'] += 1
        _SEAL_BUDGET['bytes'] += size
        check(_SEAL_BUDGET['files'] <= MAX_FILES - 8 and _SEAL_BUDGET['bytes'] <= MAX_BYTES - (64 << 20),
              'Combined payload exceeds seal limit (including metadata headroom)')


def copy_file(source, destination, executable=None):
    source, destination = Path(source), Path(destination)
    check(source.is_file(), 'Required offline input missing: ' + str(source))
    check(source.stat().st_size <= MAX_BYTES, 'Single file exceeds bundle bound')
    expected_size = source.stat().st_size
    account_copy(expected_size)
    mkdir(destination.parent)
    with source.open('rb') as src, destination.open('xb') as dst:
        remaining = expected_size
        while remaining:
            block = src.read(min(8 << 20, remaining))
            check(block, 'Input shrank while copying')
            dst.write(block)
            remaining -= len(block)
        check(not src.read(1), 'Input grew while copying')
    mode = source.stat().st_mode
    destination.chmod(0o755 if (bool(mode & 0o111) if executable is None else executable) else 0o644)


def copy_tree(source, destination, *, node_package_code=False):
    """Flatten only links contained in one supplied, self-contained input tree."""
    source = Path(source).resolve(strict=True)
    check(source.is_dir(), 'Offline input tree is not a directory')
    files = 0
    total = 0

    def visit(path, target, ancestors):
        nonlocal files, total
        resolved = path.resolve(strict=True)
        check(resolved.is_relative_to(source), 'Input link escapes its self-contained tree: ' + str(path))
        info = resolved.stat()
        if stat.S_ISDIR(info.st_mode):
            check(resolved not in ancestors, 'Symlink cycle in offline input tree')
            mkdir(target)
            for entry in sorted(path.iterdir()):
                name = safe_name(entry.relative_to(source).as_posix())
                reject_secret_name(name, root=source, node_package_code=node_package_code)
                # Compiled bytecode is derived, can contain nonportable paths,
                # and is not needed in this immutable source-only overlay.
                if entry.name == '__pycache__' or entry.suffix in ('.pyc', '.pyo'):
                    continue
                visit(entry, target / entry.name, ancestors | {resolved})
        else:
            check(stat.S_ISREG(info.st_mode), 'Special file in offline input')
            files += 1
            total += info.st_size
            check(files <= MAX_FILES and total <= MAX_BYTES, 'Offline tree exceeds bounds')
            copy_file(resolved, target)

    visit(source, Path(destination), set())


def pins_from(path):
    pins = read_json(path)
    check(pins.get('schemaVersion') == 1 and pins.get('baseImage') == BASE and pins.get('platform') == 'linux/amd64', 'Base/platform pin differs')
    check(pins.get('node', {}).get('sha256') == NODE_SHA and pins['node'].get('version') == '24.19.0', 'Node pin differs')
    return pins


def requirements(path):
    result = {}
    for line in Path(path).read_text().splitlines():
        check(re.fullmatch(r'[A-Za-z0-9_-]+==[0-9]+(?:\.[0-9]+)*', line) is not None, 'Expected exact author requirements only')
        name, version = line.split('==')
        result[name] = version
    return result


def normalize(name):
    return re.sub(r'[-_.]+', '-', name).lower()


def capture_python(requirements_file):
    check(sys.version_info[:2] in ((3, 10), (3, 11)), 'Author environment must use Python 3.10 or 3.11')
    check(sys.platform == 'linux' and platform.machine() == 'x86_64', 'Author environment must be Linux x86_64')
    check(sys.base_prefix == '/opt/conda' and sys.prefix == '/opt/author', 'Capture must run inside the matching-base /opt/author environment')
    names = sorted({normalize(d.metadata['Name']) for d in importlib.metadata.distributions() if d.metadata['Name']})
    versions = {name: importlib.metadata.version(name) for name in names}
    for name, required in requirements(requirements_file).items():
        check(versions.get(normalize(name), '').split('+')[0] == required, 'Author version differs: ' + name)
    return dict(schemaVersion=1, baseImage=BASE, pythonVersion=platform.python_version(),
                platform='linux/amd64', basePrefix=sys.base_prefix,
                effectiveDistributions=versions, gpuInitialized=False)


def verify_python_receipt(receipt, requirements_file):
    check(receipt.get('schemaVersion') == 1 and receipt.get('baseImage') == BASE and receipt.get('platform') == 'linux/amd64'
          and receipt.get('basePrefix') == '/opt/conda' and receipt.get('gpuInitialized') is False,
          'Missing or incorrect matching-base Python receipt')
    check(re.fullmatch(r'3\.(10|11)\.[0-9]+', receipt.get('pythonVersion', '')) is not None, 'Invalid author Python version')
    versions = receipt.get('effectiveDistributions')
    check(isinstance(versions, dict) and 10 <= len(versions) <= 10000, 'Full effective Python distribution inventory required')
    check(all(isinstance(k, str) and normalize(k) == k and isinstance(v, str) and v for k, v in versions.items()), 'Invalid Python inventory')
    for name, required in requirements(requirements_file).items():
        check(versions.get(normalize(name), '').split('+')[0] == required, 'Python receipt misses author version: ' + name)


def check_pinned_sources(root, pins):
    transcription = root / 'infra/transcription'
    check(digest(transcription / 'requirements-author.txt') == pins['authorRequirementsSha256'], 'Author requirement pin differs')
    for model in pins['models']:
        path = transcription / model['sourceManifest']
        check(digest(path) == model['sourceManifestSha256'], 'Original source manifest differs: ' + model['sourceManifest'])


def snapshot_path(model):
    return Path('models--' + model['repository'].replace('/', '--')) / 'snapshots' / model['revision']


def model_rows(source_root, model):
    rows = read_json(source_root / 'infra/transcription' / model['sourceManifest'])
    return rows + [dict(name='model.safetensors', sha256=model['weightsSha256'])]


def check_model_file(path, row):
    check(path.is_file() and path.stat().st_size <= (12 << 30), 'Required pinned cache file missing or oversized: ' + row['name'])
    check(('bytes' not in row or path.stat().st_size == row['bytes']) and digest(path) == row['sha256'], 'Model/source hash differs: ' + row['name'])


def check_node_tree(path, pins):
    for name, version in pins['nodeDirectVersions'].items():
        package = read_json(path / name / 'package.json')
        check(package.get('name') == name and package.get('version') == version, 'Node package differs from retained lock: ' + name)


def seal(args):
    global _SEAL_BUDGET
    repo = Path(args.repo).resolve(strict=True)
    pins = pins_from(HERE / 'input-pins.json')
    check_pinned_sources(repo, pins)
    python_receipt = read_json(args.python_receipt)
    verify_python_receipt(python_receipt, repo / 'infra/transcription/requirements-author.txt')
    node_archive = Path(args.node_archive)
    check(node_archive.is_file() and node_archive.stat().st_size <= (64 << 20) and digest(node_archive) == NODE_SHA, 'Official Node archive missing or hash differs')
    check_node_tree(Path(args.node_modules), pins)
    cache = Path(args.model_cache).resolve(strict=True)
    # Check every large required input before allocating a partial build context.
    for model in pins['models']:
        for row in model_rows(repo, model):
            path = cache / snapshot_path(model) / row['name']
            check(path.resolve(strict=True).is_relative_to(cache), 'Model cache symlink escapes supplied cache')
            check_model_file(path, row)
    output = Path(args.output).absolute()
    check(not output.exists(), 'Output already exists; use a new seal directory')
    check(not output.is_relative_to(repo) or output.is_relative_to(HERE), 'Use an ignored worker-image sealed-context directory or a directory outside the checkout')
    for input_path in (Path(args.python_site_packages), Path(args.node_modules), cache):
        check(not output.is_relative_to(input_path.resolve()), 'Output must not be inside an input tree')
    output.mkdir(parents=True, mode=0o755)
    output.chmod(0o755)
    _SEAL_BUDGET = dict(files=0, bytes=0)
    for name in ('Dockerfile', 'sealed_bundle.py', 'input-pins.json'):
        copy_file(HERE / name, output / name, executable=False)
    payload = output / 'payload'
    source = payload / 'opt/service-road'
    for name in SOURCE_FILES:
        copy_file(repo / 'infra/transcription' / name, source / 'infra/transcription' / name, executable=False)
    for name in WORKER_FILES:
        copy_file(repo / 'infra/transcription/worker-image' / name, source / 'infra/transcription/worker-image' / name, executable=False)
    for name in ('package.json', 'pnpm-lock.yaml'):
        copy_file(repo / name, source / name, executable=False)
    copy_file(repo / 'services/control-plane/package.json', source / 'services/control-plane/package.json', executable=False)
    for path in sorted((repo / 'services/control-plane/src').rglob('*.mjs')):
        check(not path.is_symlink(), 'Source symlink is not allowed')
        copy_file(path, source / path.relative_to(repo), executable=False)
    copy_tree(args.node_modules, source / 'services/control-plane/node_modules', node_package_code=True)
    copy_tree(args.python_site_packages, output / 'python-site-packages')
    write_json(output / 'python-receipt.json', python_receipt)
    if args.acquisition_receipt:
        copy_file(args.acquisition_receipt, output / 'acquisition-receipt.json', executable=False)
    if args.acquisition_evidence:
        copy_tree(args.acquisition_evidence, output / 'acquisition-evidence')
    for model in pins['models']:
        for row in model_rows(repo, model):
            destination = payload / 'opt/author-cache' / snapshot_path(model) / row['name']
            copy_file(cache / snapshot_path(model) / row['name'], destination, executable=False)
    copy_file(node_archive, output / 'inputs' / pins['node']['archive'], executable=False)
    with tarfile.open(node_archive, 'r:xz') as archive:
        member = archive.getmember('node-v24.19.0-linux-x64/bin/node')
        check(member.isfile() and member.size <= (256 << 20), 'Official archive lacks bounded regular Node executable')
        account_copy(member.size)
        node = payload / 'opt/node/bin/node'
        mkdir(node.parent)
        with archive.extractfile(member) as src, node.open('xb') as dst:
            shutil.copyfileobj(src, dst, 8 << 20)
        node.chmod(0o755)
    _SEAL_BUDGET = None
    rows = inventory(output, node_package_prefix=NODE_PACKAGE_PREFIX)
    write_json(output / 'bundle.json', dict(schemaVersion=1, baseImage=BASE, platform='linux/amd64',
        files=rows, directories=directory_inventory(output), limits=dict(maxFiles=MAX_FILES, maxBytes=MAX_BYTES),
        status=dict(dependenciesResolvedByThisTool=False, modelDownloadedByThisTool=False,
                    imageBuilt=False, gpuQualified=False, ownerAccepted=False)))
    hashes = {**{name: row['sha256'] for name, row in rows.items()}, 'bundle.json': digest(output / 'bundle.json')}
    (output / 'SHA256SUMS').write_text(''.join(f'{hashes[name]}  {name}\n' for name in sorted(hashes)))
    (output / 'SHA256SUMS').chmod(0o644)
    expected = digest(output / 'SHA256SUMS')
    verify(output, expected)
    print(json.dumps(dict(sealedContext=str(output), sealedContextSha256=expected,
                          files=len(hashes), imageBuilt=False, gpuQualified=False), sort_keys=True))


def verify(context, expected):
    context = Path(context)
    check(re.fullmatch(r'[a-f0-9]{64}', expected or '') is not None, 'An externally retained seal SHA256 is required')
    check(context.is_dir() and not context.is_symlink(), 'Context must be a nonsymlink directory')
    sums = context / 'SHA256SUMS'
    check(sums.is_file() and not sums.is_symlink() and sums.stat().st_size <= (32 << 20) and digest(sums) == expected, 'Sealed checksum-list hash differs')
    hashes = {}
    for line in sums.read_text().splitlines():
        match = re.fullmatch(r'([a-f0-9]{64})  (.+)', line)
        check(match is not None, 'Malformed sealed checksum list')
        checksum, name = match.groups()
        safe_name(name)
        check(name not in hashes and name != 'SHA256SUMS', 'Duplicate or recursive checksum entry')
        hashes[name] = checksum
    actual = inventory(context, node_package_prefix=NODE_PACKAGE_PREFIX)
    check(set(actual) == set(hashes) | {'SHA256SUMS'}, 'Extra or missing context file')
    check(all(actual[name]['sha256'] == checksum for name, checksum in hashes.items()), 'Sealed context byte hash differs')
    meta = read_json(context / 'bundle.json')
    check(meta.get('schemaVersion') == 1 and meta.get('baseImage') == BASE and meta.get('platform') == 'linux/amd64', 'Invalid bundle metadata')
    check(meta.get('files') == {k: v for k, v in actual.items() if k not in RESERVED}, 'Sealed file size, mode or inventory differs')
    check(meta.get('directories') == directory_inventory(context), 'Extra or missing context directory')
    pins = pins_from(context / 'input-pins.json')
    source = context / 'payload/opt/service-road'
    check_pinned_sources(source, pins)
    verify_python_receipt(read_json(context / 'python-receipt.json'), source / 'infra/transcription/requirements-author.txt')
    check_node_tree(source / 'services/control-plane/node_modules', pins)
    check(digest(context / 'inputs' / pins['node']['archive']) == NODE_SHA, 'Official Node archive differs')
    model_files = set()
    for model in pins['models']:
        for row in model_rows(source, model):
            path = context / 'payload/opt/author-cache' / snapshot_path(model) / row['name']
            check_model_file(path, row)
            model_files.add(path.relative_to(context).as_posix())
    check({name for name in actual if name.startswith('payload/opt/author-cache/')} == model_files, 'Unpinned model cache content')
    # The executable must actually come from the pinned official archive.
    with tarfile.open(context / 'inputs' / pins['node']['archive'], 'r:xz') as archive:
        member = archive.getmember('node-v24.19.0-linux-x64/bin/node')
        check(member.isfile(), 'Node archive member is not regular')
        h = hashlib.sha256()
        with archive.extractfile(member) as stream:
            for block in iter(lambda: stream.read(8 << 20), b''):
                h.update(block)
        check(h.hexdigest() == digest(context / 'payload/opt/node/bin/node'), 'Node binary differs from official archive')
    return meta


def run(command, seconds=120, **kwargs):
    completed = subprocess.run(command, check=True, timeout=seconds, **kwargs)
    return completed


def install(args):
    """Only invoked in the digest-pinned Docker stage with --network=none."""
    context = Path(args.context)
    verify(context, args.expected_sha256)
    check(sys.platform == 'linux' and platform.machine() == 'x86_64' and sys.version_info[:2] in ((3, 10), (3, 11)), 'Wrong base Python/platform')
    check(sys.prefix == '/opt/conda', 'Wrong base Python prefix')
    for name in ('author', 'node', 'service-road', 'author-cache', 'worker-build'):
        check(not (Path('/opt') / name).exists(), 'Refusing to overwrite existing /opt/' + name)
    os.environ.update(PIP_NO_INDEX='1', PIP_DISABLE_PIP_VERSION_CHECK='1', PYTHONNOUSERSITE='1',
                      PYTHONDONTWRITEBYTECODE='1', HF_HUB_OFFLINE='1', TRANSFORMERS_OFFLINE='1',
                      HF_HUB_DISABLE_IMPLICIT_TOKEN='1', HF_HUB_DISABLE_TELEMETRY='1', NODE_ENV='production')
    # stdlib venv only: no ensurepip, download, resolver, build backend or installer.
    run([sys.executable, '-I', '-m', 'venv', '--system-site-packages', '--without-pip', '/opt/author'], 30)
    site_packages = Path('/opt/author/lib') / f'python{sys.version_info.major}.{sys.version_info.minor}' / 'site-packages'
    shutil.copytree(context / 'python-site-packages', site_packages, dirs_exist_ok=True)
    for directory in (context / 'payload/opt').iterdir():
        shutil.copytree(directory, Path('/opt') / directory.name)
    py = '/opt/author/bin/python'
    requirement_path = '/opt/service-road/infra/transcription/requirements-author.txt'
    # The whole effective environment, including inherited base distributions,
    # must match the supplied matching-base receipt, not just top-level pins.
    result = run([py, '-I', str(context / 'sealed_bundle.py'), 'capture-python', '--requirements', requirement_path],
                 capture_output=True, text=True)
    actual = json.loads(result.stdout)
    check(actual == read_json(context / 'python-receipt.json'), 'Installed effective Python dependency inventory differs')
    run([py, '-I', '-m', 'pip', 'check'])
    run([py, '-I', '-c', 'import torch, torchaudio, transformers, huggingface_hub, safetensors, numpy, scipy, mir_eval, pretty_midi, mido'])
    run(['/opt/node/bin/node', '--input-type=module', '-e',
         "import { createRequire } from 'node:module'; const require = createRequire('/opt/service-road/services/control-plane/package.json');"
         "if(process.version!=='v24.19.0') throw Error('Node version differs');"
         "for(const name of ['@azure/identity','@azure/storage-blob','mssql','undici']) require(name);"
         "await import('/opt/service-road/services/control-plane/src/audio-transcription-job-worker.mjs');"
         "await import('/opt/service-road/infra/transcription/worker-image/runtime.mjs');"])
    for name in ('runtime.mjs', 'blob-store.mjs'):
        run(['/opt/node/bin/node', '--check', '/opt/service-road/infra/transcription/worker-image/' + name], 30)
    run([py, '-I', '-c', "import ast,pathlib; ast.parse(pathlib.Path('/opt/service-road/infra/transcription/worker-image/supervisor.py').read_text())"], 30)
    proof = Path('/opt/worker-build')
    proof.mkdir(mode=0o755)
    for name in ('bundle.json', 'SHA256SUMS', 'input-pins.json', 'python-receipt.json'):
        shutil.copyfile(context / name, proof / name)
    if (context / 'acquisition-receipt.json').exists():
        shutil.copyfile(context / 'acquisition-receipt.json', proof / 'acquisition-receipt.json')
    if (context / 'acquisition-evidence').exists():
        shutil.copytree(context / 'acquisition-evidence', proof / 'acquisition-evidence')
    write_json(proof / 'verification.json', dict(schemaVersion=1, sealedContextSha256=args.expected_sha256,
        baseImage=BASE, offlineBuildChecksPassed=True, modelInitialized=False,
        gpuQualified=False, ownerAccepted=False))
    # All installed material is root-owned and read-only to the runtime UID.
    # Do not chmod symlinked venv executables into inherited base locations.
    for root in (Path('/opt/author'), Path('/opt/node'), Path('/opt/service-road'), Path('/opt/author-cache'), proof):
        for current, dirs, files in os.walk(root, followlinks=False):
            Path(current).chmod(0o755)
            for name in files:
                path = Path(current) / name
                if not path.is_symlink():
                    path.chmod(0o755 if path.stat().st_mode & 0o111 else 0o644)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest='command', required=True)
    capture = commands.add_parser('capture-python', help='Record an already prepared matching-base /opt/author environment, without installing anything')
    capture.add_argument('--requirements', required=True)
    capture.add_argument('--output')
    sealer = commands.add_parser('seal', help='Copy/hash preexisting offline inputs into a new dedicated context; no network or dependency resolution')
    for name in ('repo', 'python-site-packages', 'python-receipt', 'node-modules', 'node-archive', 'model-cache', 'output'):
        sealer.add_argument('--' + name, required=True)
    sealer.add_argument('--acquisition-receipt')
    sealer.add_argument('--acquisition-evidence')
    for name in ('verify', 'install'):
        command = commands.add_parser(name)
        command.add_argument('--context', required=True)
        command.add_argument('--expected-sha256', required=True)
    args = parser.parse_args()
    try:
        if args.command == 'capture-python':
            receipt = capture_python(args.requirements)
            if args.output:
                check(not Path(args.output).exists(), 'Receipt already exists')
                write_json(args.output, receipt)
            else:
                print(json.dumps(receipt, sort_keys=True))
        elif args.command == 'seal':
            seal(args)
        elif args.command == 'verify':
            verify(args.context, args.expected_sha256)
            print(json.dumps(dict(sealedContextVerified=True, imageBuilt=False, gpuQualified=False)))
        else:
            install(args)
    except (BundleError, FileNotFoundError, PermissionError, OSError, ValueError, KeyError, subprocess.SubprocessError) as exc:
        print('Build preparation refused: ' + str(exc), file=sys.stderr)
        return 2
    return 0


if __name__ == '__main__':
    sys.exit(main())
