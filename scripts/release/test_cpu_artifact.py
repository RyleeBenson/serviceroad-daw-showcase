"""Offline fixtures only: synthetic Docker envelopes, never a real build/load/push."""
import copy
import gzip
import hashlib
import io
import json
from pathlib import Path
import stat
import tarfile
import tempfile
import unittest
import zipfile
from unittest.mock import patch

import cpu_artifact as cpu
import promote_cpu

A = 'a' * 40
H = 'b' * 64
CONFIG = json.dumps({'architecture': 'amd64', 'os': 'linux',
                     'config': {'Labels': {'org.opencontainers.image.revision': A}}}).encode()


def manifest():
    source = {'commit': A, 'tree': 'c' * 40, 'build_context_tree': 'd' * 40,
              'inputs': {name: H for name in cpu.INPUTS}}
    return {'format': 1, 'repository': cpu.REPO, 'repository_id': 12, 'head_repository_id': 12,
            'run_id': 7, 'run_attempt': 2, 'event': 'push', 'ref': 'refs/heads/main',
            'workflow_ref': cpu.REPO + '/' + cpu.WORKFLOW + '@refs/heads/main', 'workflow_sha': A,
            'source': source, 'pages': {'artifact_id': 19, 'artifact_digest': 'sha256:' + H},
            'checks': {'source': 'success', 'runtime_smoke': 'success',
                       'sampled_qualification': 'success', 'archive_reload_smoke': 'success'},
            'image': {'tag': 'service-road-control-ci:' + A,
                      'id': 'sha256:' + hashlib.sha256(CONFIG).hexdigest(), 'archive_sha256': H},
            'build': {'source': source, 'platform': 'linux/amd64', 'profile': 'cpu-api-worker-with-ordinary-v1',
                      'bases': {base: {'reference': base + '@sha256:' + H, 'image_id': 'sha256:' + H}
                                for base in ('debian:bookworm-slim', 'python:3.12.12-slim-bookworm', 'node:22.22.0-bookworm-slim')},
                      'toolchain': {key: 'fixture-only' for key in ('docker', 'node', 'pnpm', 'python', 'packages', 'python_packages')}}}


def tar_bytes(image, extra=None, config=CONFIG):
    buffer = io.BytesIO()
    with tarfile.open(fileobj=buffer, mode='w') as archive:
        records = [('manifest.json', json.dumps([{'Config': 'config.json', 'RepoTags': [image['tag']], 'Layers': ['layer.tar']}]).encode()),
                   ('config.json', config), ('layer.tar', b'fixture layer')]
        for name, data in records:
            entry = tarfile.TarInfo(name)
            entry.size = len(data)
            archive.addfile(entry, io.BytesIO(data))
        if extra:
            archive.addfile(extra)
    return gzip.compress(buffer.getvalue())


def package(path, value=None, raw=None, entries=None):
    value = copy.deepcopy(value or manifest())
    raw = raw if raw is not None else tar_bytes(value['image'])
    value['image']['archive_sha256'] = hashlib.sha256(raw).hexdigest()
    data = {'image.tar.gz': raw, 'image.tar.gz.sha256': value['image']['archive_sha256'] + '  image.tar.gz\n',
            'image-id': value['image']['id'] + '\n', 'commit': A + '\n', 'release-manifest.json': json.dumps(value)}
    if entries:
        data.update(entries)
    with zipfile.ZipFile(path, 'w') as archive:
        for name, content in data.items():
            info = zipfile.ZipInfo(name)
            info.external_attr = (stat.S_IFREG | 0o600) << 16
            archive.writestr(info, content)
    selected = copy.deepcopy(manifest())
    selected['artifact_digest'] = 'sha256:' + cpu.digest(path)
    return selected


class ArtifactTests(unittest.TestCase):
    def test_exact_bytes_roundtrip_without_executing_data(self):
        with tempfile.TemporaryDirectory() as directory:
            archive, output = Path(directory) / 'cpu.zip', Path(directory) / 'output'
            selected = package(archive)
            value = cpu.unpack(archive, selected, output)
            self.assertEqual(set(p.name for p in output.iterdir()), cpu.FILES)
            self.assertEqual(value['image']['archive_sha256'], cpu.digest(output / 'image.tar.gz'))

    def test_raw_github_digest_is_independent_authority(self):
        with tempfile.TemporaryDirectory() as directory:
            archive = Path(directory) / 'cpu.zip'
            selected = package(archive)
            selected['artifact_digest'] = 'sha256:' + '0' * 64
            with self.assertRaisesRegex(ValueError, 'GitHub artifact digest'):
                cpu.unpack(archive, selected, Path(directory) / 'output')

    def test_all_identity_bindings_fail_closed(self):
        for key in ('repository', 'repository_id', 'head_repository_id', 'run_id', 'run_attempt',
                    'event', 'ref', 'workflow_ref', 'workflow_sha', 'source', 'pages'):
            value = manifest()
            value[key] = 'foreign'
            with self.subTest(key=key), tempfile.TemporaryDirectory() as directory:
                archive, output = Path(directory) / 'cpu.zip', Path(directory) / 'output'
                selected = package(archive, value)
                with self.assertRaises(ValueError):
                    cpu.unpack(archive, selected, output)
                self.assertFalse(output.exists(), 'failed validation leaves no promotion directory')

    def test_paths_and_extra_executable_authority_reject(self):
        for path in ('../escape', '/escape', 'release.sh', 'image.tar.gz/extra'):
            with self.subTest(path=path), tempfile.TemporaryDirectory() as directory:
                archive = Path(directory) / 'cpu.zip'
                selected = package(archive, entries={path: 'must never run'})
                with self.assertRaisesRegex(ValueError, 'paths'):
                    cpu.unpack(archive, selected, Path(directory) / 'output')

    def test_corrupt_and_unsafe_inner_archives_reject(self):
        entries = []
        for name, kind in (('../escape', tarfile.REGTYPE), ('/escape', tarfile.REGTYPE),
                           ('symlink', tarfile.SYMTYPE), ('hardlink', tarfile.LNKTYPE),
                           ('device', tarfile.CHRTYPE), ('config.json', tarfile.REGTYPE)):
            info = tarfile.TarInfo(name)
            info.type = kind
            info.linkname = '../outside' if kind in (tarfile.SYMTYPE, tarfile.LNKTYPE) else ''
            entries.append(tar_bytes(manifest()['image'], info))
        entries += [b'not gzip', tar_bytes(manifest()['image'])[:-4],
                    tar_bytes(manifest()['image'], config=b'{"tampered":true}')]
        for index, raw in enumerate(entries):
            with self.subTest(index=index), tempfile.TemporaryDirectory() as directory:
                archive, output = Path(directory) / 'cpu.zip', Path(directory) / 'output'
                selected = package(archive, raw=raw)
                with self.assertRaises((ValueError, OSError, EOFError, tarfile.TarError)):
                    cpu.unpack(archive, selected, output)
                self.assertFalse(output.exists())

    def test_inner_checksum_commit_and_id_mismatches_reject(self):
        for entry, contents in (('image.tar.gz.sha256', 'forged'), ('image-id', 'sha256:' + H + '\n'),
                                ('commit', 'e' * 40 + '\n')):
            with self.subTest(entry=entry), tempfile.TemporaryDirectory() as directory:
                archive = Path(directory) / 'cpu.zip'
                selected = package(archive, entries={entry: contents})
                with self.assertRaises(ValueError):
                    cpu.unpack(archive, selected, Path(directory) / 'output')

    def test_missing_configuration_or_qualification_evidence_rejects(self):
        mutations = [lambda m: m['checks'].update(source='skipped'),
                     lambda m: m['build'].update(platform='linux/arm64'),
                     lambda m: m['build'].update(profile='other'),
                     lambda m: m['build'].update(bases={}),
                     lambda m: m['build'].update(toolchain={}),
                     lambda m: m['build'].update(source={}),
                     lambda m: m['build']['bases']['debian:bookworm-slim'].update(reference='debian:latest')]
        for mutate in mutations:
            value = manifest()
            mutate(value)
            with self.assertRaises(ValueError):
                cpu.validate_manifest(value, manifest())

    def test_actual_runtime_platform_and_source_label_reject_during_preauth_unpack(self):
        changes = [lambda c: c.update(os='windows'), lambda c: c.update(architecture='arm64'),
                   lambda c: c['config']['Labels'].update({'org.opencontainers.image.revision': 'f' * 40}),
                   lambda c: c['config'].update(Labels={}), lambda c: c.update(config=None)]
        for change in changes:
            actual = json.loads(CONFIG)
            change(actual)
            encoded = json.dumps(actual).encode()
            value = manifest()
            value['image']['id'] = 'sha256:' + hashlib.sha256(encoded).hexdigest()
            raw = tar_bytes(value['image'], config=encoded)
            with self.subTest(config=actual), tempfile.TemporaryDirectory() as directory:
                archive, output = Path(directory) / 'cpu.zip', Path(directory) / 'output'
                selected = package(archive, value=value, raw=raw)
                with self.assertRaisesRegex(ValueError, 'Docker (runtime platform|source label) mismatch'):
                    cpu.unpack(archive, selected, output)
                self.assertFalse(output.exists(), 'wrong runtime never reaches image loading or cloud authentication')

    def test_zip_link_and_size_rejection(self):
        with tempfile.TemporaryDirectory() as directory:
            archive = Path(directory) / 'cpu.zip'
            selected = package(archive)
            with patch.object(cpu, 'MAX_ARCHIVE', 1), self.assertRaises(ValueError):
                cpu.unpack(archive, selected, Path(directory) / 'output')
            with zipfile.ZipFile(archive) as original:
                data = [(entry, original.read(entry)) for entry in original.infolist()]
            with zipfile.ZipFile(archive, 'w') as changed:
                for entry, contents in data:
                    if entry.filename == 'commit':
                        entry.external_attr = (stat.S_IFLNK | 0o600) << 16
                    changed.writestr(entry, contents)
            selected['artifact_digest'] = 'sha256:' + cpu.digest(archive)
            with self.assertRaisesRegex(ValueError, 'unsafe'):
                cpu.unpack(archive, selected, Path(directory) / 'output')


class PromotionTests(unittest.TestCase):
    def promote(self, wrong=False):
        value = manifest()
        repository = 'approved.azurecr.io/control'
        reference = repository + '@sha256:' + 'f' * 64
        calls = []
        def command(*args):
            calls.append(args)
            if args[:2] == ('image', 'inspect'):
                return json.dumps([{'Id': 'sha256:' + H if wrong and args[-1] == reference else value['image']['id'],
                                   'Config': {'Labels': {'org.opencontainers.image.revision': A}},
                                   'RepoDigests': [reference]}])
            return ''
        result = promote_cpu.promote(value, value, repository, command)
        return result, calls

    def test_digest_pull_checks_config_and_retains_all_distinct_hashes(self):
        result, calls = self.promote()
        self.assertIn(('pull', result['registry_reference']), calls)
        self.assertEqual(sum(c[0] == 'push' for c in calls), 1)
        self.assertFalse(any(c[0] in ('build', 'run') for c in calls))
        self.assertEqual(result['image_id'], manifest()['image']['id'])
        self.assertNotEqual(result['image_id'], result['registry_reference'].split('@')[1])

    def test_pulled_config_identity_mismatch_rejects(self):
        with self.assertRaisesRegex(ValueError, 'config identity'):
            self.promote(wrong=True)


if __name__ == '__main__':
    unittest.main()
