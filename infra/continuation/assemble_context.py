#!/usr/bin/env python3
"""Assemble a fresh, pinned local Docker context. Never build/fetch/run/deploy."""
import argparse
import hashlib
import io
import json
from pathlib import Path, PurePosixPath
import re
import tarfile
import zipfile

HERE = Path(__file__).resolve().parent
ARCHIVE_MEMBER = 'yue2-waveform-cuda-build-context-v2.tar.gz'
RUNTIME_DIGEST = '81a9d571cc0de34366f9d7c2afc247d8b3d6fcbab765c69edbfe89c2d9f1c2a3'
WHEEL_SHA = '3c17bb24dba15f8ecc3fd706afe04264410ef88796f4115c119327c961d5dc57'
FILES = ('CMakeLists.txt', 'continuation.cpp', 'runner.py', 'blob_worker.py',
         'package_check.py', 'models-manifest.json', 'runtime-provenance.json', 'source-pins.json',
         'retained-source-archive.json', 'continuation-prefix-budget.patch.json', 'acr-task.yaml')


def digest(data):
    return hashlib.sha256(data).hexdigest()


def immutable_runtime(value):
    if not re.fullmatch(r'[a-z0-9][a-z0-9./:_-]*@sha256:' + RUNTIME_DIGEST, value):
        raise ValueError('supply the verified waveform repository@retained SHA256; mutable images are forbidden')
    return value


def native_derivation(pins):
    """Validate one exact, reviewable overlay; no fuzzy patching or commands."""
    declared = pins.get('appliedPatches', {})
    if not declared:
        return {}, digest((HERE/'source-pins.json').read_bytes())
    name = 'continuation-prefix-budget.patch.json'
    payload = (HERE/name).read_bytes()
    if len(payload) > 1024 * 1024 or declared != {name: digest(payload)}:
        raise ValueError('native patch identity mismatch')
    patch = json.loads(payload)
    if patch.get('schemaVersion') != 'serviceroad.continuation.exact-native-patch.v1':
        raise ValueError('unknown native patch schema')
    expected = {'include/yue2/generation.h', 'include/yue2/generation_pipeline.h',
                'src/generation.cpp', 'src/generation_pipeline.cpp'}
    changes = {}
    original = dict(pins, files=dict(pins['files'])); del original['appliedPatches']
    for item in patch['files']:
        path = item['path']
        if path not in expected or path in changes or item['afterSha256'] != pins['files'].get(path):
            raise ValueError('native patch file/pin mismatch')
        if not re.fullmatch(r'[a-f0-9]{64}', item['beforeSha256']):
            raise ValueError('invalid native patch base hash')
        original['files'][path] = item['beforeSha256']; changes[path] = item
    base_hash = digest((json.dumps(original, indent=2)+'\n').encode())
    if set(changes) != expected or base_hash != patch['baseSourcePinsSha256']:
        raise ValueError('native patch does not bind the retained base pins')
    return changes, base_hash


def apply_native_derivation(native, changes):
    for name, item in changes.items():
        data = native[name]
        if digest(data) != item['beforeSha256']:
            raise ValueError('native patch base content mismatch')
        text = data.decode('utf-8')
        replacements = item['replacements']
        if not isinstance(replacements, list) or not 1 <= len(replacements) <= 32:
            raise ValueError('native patch replacement bound exceeded')
        for replacement in replacements:
            before, after = replacement['before'], replacement['after']
            if not isinstance(before, str) or not before or not isinstance(after, str) or text.count(before) != 1:
                raise ValueError('native patch replacement is not exact and unique')
            text = text.replace(before, after)
        data = text.encode('utf-8')
        if digest(data) != item['afterSha256']:
            raise ValueError('native patch output content mismatch')
        native[name] = data


def assemble(archive, wheel, output, runtime_image, source_only=False):
    runtime_image = immutable_runtime(runtime_image)
    pins = json.loads((HERE/'source-pins.json').read_text())
    changes, base_pins_hash = native_derivation(pins)
    wheel_data = wheel.read_bytes()
    if digest(wheel_data) != WHEEL_SHA:
        raise ValueError('official CMake 3.31.10 x86_64 wheel hash mismatch')
    if source_only:
        retained = json.loads((HERE/'retained-source-archive.json').read_text())
        if retained['sourcePinsSha256'] != base_pins_hash:
            raise ValueError('retained source archive does not bind current source pins and exact derivation')
        payload = archive.read_bytes()
        expected_archive = retained['sha256']
    else:
        with zipfile.ZipFile(archive) as z:
            members = [n for n in z.namelist() if n == ARCHIVE_MEMBER]
            if len(members) != 1:
                raise ValueError('retained build archive member missing or duplicated')
            payload = z.read(members[0])
        expected_archive = pins['archiveSha256']
    if digest(payload) != expected_archive:
        raise ValueError('retained native archive hash mismatch')
    # Validate all archive bytes before claiming a new output directory. Never
    # use extractall, archive permissions, links, or archive-authored commands.
    native = {}
    with tarfile.open(fileobj=io.BytesIO(payload), mode='r:gz') as tar:
        for member in tar:
            name = member.name.removeprefix('./')
            if not name.startswith('src/yuey.cpp/') or member.isdir():
                continue
            relative = name[len('src/yuey.cpp/'):]
            path = PurePosixPath(relative)
            if (path.is_absolute() or '..' in path.parts or str(path) != relative or
                    not member.isfile() or relative not in pins['files'] or relative in native):
                raise ValueError('unsafe or unpinned native member: ' + relative)
            data = tar.extractfile(member).read()
            expected = changes[relative]['beforeSha256'] if relative in changes else pins['files'][relative]
            if digest(data) != expected:
                raise ValueError('native source hash mismatch: ' + relative)
            native[relative] = data
    if set(native) != set(pins['files']):
        raise ValueError('incomplete pinned source inventory')
    apply_native_derivation(native, changes)
    package = {name: (HERE/name).read_bytes() for name in FILES}
    package['cmake.whl'] = wheel_data
    package['Dockerfile'] = (HERE/'Dockerfile.in').read_text().replace('@WAVEFORM_RUNTIME_IMAGE@', runtime_image).encode()
    context = {'schemaVersion': 'serviceroad.continuation.build-context.v1',
               'waveformRuntimeImage': runtime_image,
               'cudaDevelImage': 'docker.io/nvidia/cuda@sha256:6617a625f4090c76c545a0e7d63f2e441718ef9af7f4efe7dd1242a29e289fd7',
               'cmakeVersion': '3.31.10', 'cmakeWheelSha256': WHEEL_SHA,
               'sourceArchiveSha256': pins['archiveSha256'],
               'assemblyInputArchiveSha256': expected_archive,
               'assemblyInputKind': 'retained-source-only' if source_only else 'historical-build-context',
               'files': {name: digest(data) for name, data in sorted(package.items())},
               'qualification': 'assembled source artifact; CUDA image not built or runtime-qualified'}
    package['build-context.json'] = (json.dumps(context, indent=2)+'\n').encode()
    package.update({'src/yuey.cpp/'+name: data for name, data in native.items()})
    sums = ''.join(digest(data)+'  '+name+'\n' for name, data in sorted(package.items()))
    package['BUILD-SHA256SUMS'] = sums.encode()
    output.mkdir(mode=0o700, parents=False, exist_ok=False)
    for name, data in package.items():
        target = output/name
        target.parent.mkdir(parents=True, exist_ok=True)
        with target.open('xb') as stream:
            stream.write(data)
    return {'context': str(output), 'fileCount': len(package),
            'manifestSha256': digest(package['build-context.json']),
            'buildSha256sumsSha256': digest(package['BUILD-SHA256SUMS']), 'built': False}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    archives = parser.add_mutually_exclusive_group(required=True)
    archives.add_argument('--archive', type=Path, help='original retained handoff ZIP')
    archives.add_argument('--native-source-archive', type=Path, help='persisted pinned-native-source.tar.gz')
    parser.add_argument('--cmake-wheel', type=Path, required=True)
    parser.add_argument('--output', type=Path, required=True)
    parser.add_argument('--waveform-runtime-image', required=True)
    args = parser.parse_args()
    print(json.dumps(assemble(args.archive or args.native_source_archive, args.cmake_wheel, args.output,
                              args.waveform_runtime_image, source_only=args.native_source_archive is not None), indent=2))


if __name__ == '__main__':
    main()
