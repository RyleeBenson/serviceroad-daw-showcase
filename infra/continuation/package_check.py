#!/usr/bin/env python3
"""Offline image content receipt; does not execute the native binary or infer."""
import argparse
import hashlib
import importlib.metadata
import json
from pathlib import Path


def sha(path):
    if path.is_symlink() or not path.is_file():
        raise ValueError('expected regular non-symlink file: ' + str(path))
    h = hashlib.sha256()
    with path.open('rb') as stream:
        for block in iter(lambda: stream.read(8*1024*1024), b''):
            h.update(block)
    return h.hexdigest()


def inspect(root):
    context = json.loads((root/'build-context.json').read_text())
    for name in ('runner.py', 'blob_worker.py', 'package_check.py', 'models-manifest.json',
                 'runtime-provenance.json', 'source-pins.json', 'retained-source-archive.json',
                 'continuation-prefix-budget.patch.json'):
        if sha(root/name) != context['files'][name]:
            raise ValueError('packaged file identity mismatch: ' + name)
    inherited = Path('/opt/waveform')
    originals = {'runner.py': '2f66a1c401cdbd477e683c6a879afe2e9b62b31c92fb8d831b35d1768599b64b',
                 'transport.py': '3ea8c46f347006567c47e0388585fb1e0fd0c23099f5be7d12546c1d554ba471',
                 'bin/yue2-waveform': 'cc645b1cac885851382c98bc662f469710768a594c7c5398c099696ff3791d43'}
    for name, expected in originals.items():
        if sha(inherited/name) != expected:
            raise ValueError('inherited reconstruction identity mismatch: ' + name)
    models = json.loads((root/'models-manifest.json').read_text())['files']
    for name, expected in models.items():
        path = inherited/'models'/name
        if path.stat().st_size != expected['byteCount'] or sha(path) != expected['sha256']:
            raise ValueError('inherited pinned model identity mismatch: ' + name)
    dependencies = {'azure-identity': '1.26.0', 'azure-core': '1.41.0', 'requests': '2.34.2', 'numpy': '2.2.6'}
    for name, expected in dependencies.items():
        if importlib.metadata.version(name) != expected:
            raise ValueError('inherited Python dependency identity mismatch: ' + name)
    binary = root/'bin/yue2-continue'
    build_files = {p.name: sha(p) for p in sorted((root/'bin').iterdir()) if p.is_file()}
    return {'schemaVersion': 'serviceroad.continuation.package-receipt.v1',
            'buildContextSha256': sha(root/'build-context.json'), 'buildContext': context,
            'executableSha256': sha(binary), 'executableByteCount': binary.stat().st_size,
            'runnerSha256': sha(root/'runner.py'), 'blobWorkerSha256': sha(root/'blob_worker.py'),
            'runtimeProvenanceSha256': sha(root/'runtime-provenance.json'),
            'modelManifestSha256': sha(root/'models-manifest.json'), 'models': models,
            'preservedReconstruction': originals, 'pythonPackages': dependencies,
            'buildArtifacts': build_files, 'nativeExecuted': False, 'runtimeQualified': False}


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--root', type=Path, required=True)
    parser.add_argument('--check-only', action='store_true', help='validate and print receipt; no file writes')
    args = parser.parse_args()
    print(json.dumps(inspect(args.root), indent=2))
