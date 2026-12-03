"""Stdlib-only packaging tests. No Docker, downloads, installation or models."""
import argparse
import contextlib
import importlib.util
import io
import json
import os
import re
import hashlib
from pathlib import Path
import tempfile
import subprocess
import sys
import unittest
from unittest.mock import patch

HERE = Path(__file__).resolve().parents[1]
REPO = HERE.parents[2]
spec = importlib.util.spec_from_file_location('private_worker_seal_tests', HERE / 'sealed_bundle.py')
bundle = importlib.util.module_from_spec(spec)
spec.loader.exec_module(bundle)
spec = importlib.util.spec_from_file_location('private_worker_acquire_tests', HERE / 'acquire_inputs.py')
acquisition = importlib.util.module_from_spec(spec)
spec.loader.exec_module(acquisition)


class AcrTaskTests(unittest.TestCase):
    def test_prepared_task_enables_buildkit_and_binds_push_after_build(self):
        source = (HERE / 'acr-task.yaml').read_text()
        self.assertIn('DOCKER_BUILDKIT=1', source)
        self.assertIn('timeout: 5100', source)
        self.assertIn('timeout: 1200', source)
        self.assertIn('stepTimeout: 5400', source)
        self.assertIn('--timeout 5400', (HERE / 'ACQUISITION.md').read_text())
        self.assertEqual(source.count('retries: 0'), 2)
        self.assertNotIn('timeout: 300', source)
        self.assertEqual(source.count('$Registry/service-road-transcription:$ID'), 2)
        self.assertIn('when:\n      - build-private-transcription', source)


class ChecksumGateTests(unittest.TestCase):
    def verifier(self, recipe):
        source = (HERE / recipe).read_text()
        # Inspect the actual RUN chain, then exercise only its checksum portion
        # with fixture bytes. This never starts Docker, Python installation or a
        # model. The following marker stands in for the gated installer.
        chain = next(block for block in re.findall(r'RUN .*?(?=\n\n|\Z)', source, re.S)
                     if 'SHA256SUMS' in block)
        self.assertIn('sha256sum --quiet -c -', chain)
        self.assertIn('sha256sum --strict --quiet -c SHA256SUMS', chain)
        self.assertIn('&& /opt/conda/bin/python -B -I -S sealed_bundle.py install', chain)
        for suppressed in ('||', '--status', '>/dev/null', '2>', '--ignore-missing', ';'):
            self.assertNotIn(suppressed, chain)
        start = chain.index("printf '%s  SHA256SUMS")
        end = chain.index('&& /opt/conda/bin/python')
        return chain[start:end] + "&& printf 'installer reached' > installer-marker"

    def test_quiet_verification_retains_strict_fail_closed_hash_gate(self):
        for recipe in ('Dockerfile', 'Dockerfile.acquire-and-build'):
            command = self.verifier(recipe)
            for case in ('valid', 'wrong-anchor', 'changed-payload', 'missing-payload', 'malformed-list'):
                with self.subTest(recipe=recipe, case=case), tempfile.TemporaryDirectory() as temporary:
                    root = Path(temporary)
                    (root / 'payload').write_bytes(b'checked bytes')
                    sums = hashlib.sha256(b'checked bytes').hexdigest() + '  payload\n'
                    if case == 'malformed-list':
                        sums += 'malformed checksum entry\n'
                    (root / 'SHA256SUMS').write_text(sums)
                    expected = hashlib.sha256(sums.encode()).hexdigest()
                    if case == 'wrong-anchor':
                        expected = '0' * 64
                    elif case == 'changed-payload':
                        (root / 'payload').write_bytes(b'changed bytes')
                    elif case == 'missing-payload':
                        (root / 'payload').unlink()
                    run = subprocess.run(['/bin/sh', '-c', command], cwd=root,
                                         env={'PATH': '/usr/bin:/bin', 'BUNDLE_SHA256': expected, 'expected': expected},
                                         capture_output=True, text=True, timeout=10)
                    if case == 'valid':
                        self.assertEqual(run.returncode, 0, run.stderr)
                        self.assertEqual(run.stdout, '')
                        self.assertTrue((root / 'installer-marker').exists())
                    else:
                        self.assertNotEqual(run.returncode, 0)
                        self.assertTrue(run.stdout or run.stderr, 'Checksum failure must stay visible')
                        self.assertFalse((root / 'installer-marker').exists())


class AcquisitionCommandTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name)
        self.output = self.root / 'node-export.log'

    def tearDown(self):
        self.temp.cleanup()

    def test_bounded_success_preserves_log_without_echoing(self):
        with contextlib.redirect_stderr(io.StringIO()) as stderr:
            result = acquisition.bounded([sys.executable, '-I', '-S', '-c', 'print("success")'],
                                         10, env={}, output=self.output)
        self.assertEqual(result.returncode, 0)
        self.assertEqual(self.output.read_text(), 'success\n')
        self.assertEqual(stderr.getvalue(), '')

    def test_failure_exposes_reason_and_redacts_urls_credentials_and_argv(self):
        payload = ('\x1b[31mERR_PNPM_NO_OFFLINE_META missing package\x1b[0m\n'
                   'Retry https://user:private@example.invalid/package\n'
                   'Download https://example.invalid/file?arbitrary=query-secret#fragment\n'
                   'Authorization: Bearer header-secret\n'
                   'npm_config_\x1b[31m_authToken=registry-secret\n'
                   'password="password-secret"\n'
                   '-----BEGIN PRIVATE KEY-----\n'
                   'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789abcdefghijklmnopqrstuvwxyz\n'
                   '-----END PRIVATE KEY-----\n')
        command = [sys.executable, '-I', '-S', '-c',
                   'import sys; print(' + repr(payload) + '); sys.exit(9)', 'argv-secret']
        with self.assertRaises(acquisition.bundle.BundleError) as raised:
            acquisition.bounded(command, 10, env={}, output=self.output)
        detail = str(raised.exception)
        self.assertIn('ERR_PNPM_NO_OFFLINE_META missing package', detail)
        self.assertIn('"exitCode": 9', detail)
        self.assertIn('node-export.log', detail)
        for private in ('user:private', 'example.invalid', 'query-secret', 'header-secret',
                        'registry-secret', 'password-secret', 'argv-secret',
                        'ABCDEFGHIJKLMNOPQRSTUVWXYZ', '\x1b'):
            self.assertNotIn(private, detail)

    def test_timeout_reports_safe_log_and_budget_without_command(self):
        def time_out(command, **kwargs):
            kwargs['stdout'].write(b'ERR_PACKAGE_TIMEOUT blocked\n')
            raise subprocess.TimeoutExpired(command, kwargs['timeout'])
        with patch.object(acquisition.subprocess, 'run', side_effect=time_out):
            with self.assertRaises(acquisition.bundle.BundleError) as raised:
                acquisition.bounded(['secret-command-argument'], 7, env={}, output=self.output)
        self.assertIn('"timeoutSeconds": 7', str(raised.exception))
        self.assertIn('ERR_PACKAGE_TIMEOUT', str(raised.exception))
        self.assertNotIn('secret-command-argument', str(raised.exception))

    def test_log_tail_is_bounded_and_discards_incomplete_and_overlong_lines(self):
        self.output.write_bytes(b'token=' + b'x' * (acquisition.DIAGNOSTIC_BYTES * 2) +
                                b'partial-secret\n' + b'y' * 401 + b'\n' +
                                b'ERR_FINAL useful failure\n')
        detail = acquisition.failed_command_detail(self.output, subprocess.CalledProcessError(1, ['private']))
        self.assertLess(len(detail), acquisition.DIAGNOSTIC_BYTES)
        self.assertIn('ERR_FINAL useful failure', detail)
        self.assertNotIn('partial-secret', detail)
        self.assertNotIn('yyyy', detail)
        self.output.write_text(''.join('line %s\n' % i for i in range(100)))
        detail = acquisition.failed_command_detail(self.output, subprocess.CalledProcessError(1, ['private']))
        self.assertNotIn('line 0"', detail)
        self.assertIn('line 99', detail)
        self.assertLessEqual(len(json.loads(detail.split(': ', 1)[1])['tail']), acquisition.DIAGNOSTIC_LINES)

    def test_missing_log_does_not_hide_exit_status(self):
        detail = acquisition.failed_command_detail(self.output, subprocess.CalledProcessError(23, ['private']))
        self.assertIn('"exitCode": 23', detail)
        self.assertIn('[log unavailable]', detail)

    def workspace(self, dependencies=None):
        workspace = self.root / 'workspace'
        manifest = workspace / 'services/control-plane/package.json'
        manifest.parent.mkdir(parents=True)
        manifest.write_text(json.dumps(dict(dependencies=dependencies or dict(undici='8.10.2'))))
        lock = workspace / 'pnpm-lock.yaml'; lock.write_text('frozen fixture bytes')
        return workspace, lock, bundle.digest(lock)

    def test_export_uses_offline_shared_frozen_lock_without_legacy_resolution(self):
        workspace, lock, digest = self.workspace()
        with patch.object(acquisition, 'bounded') as run:
            acquisition.export_node('node', 'pnpm', workspace, self.root, self.root,
                                    env={'CI': 'true'}, lock_hash=digest)
        command = run.call_args.args[0]
        for flag in ('--offline', '--ignore-scripts', '--prod', '--trust-lockfile',
                     '--config.inject-workspace-packages=true', '--node-linker=hoisted'):
            self.assertIn(flag, command)
        self.assertNotIn('--legacy', command)
        self.assertEqual(run.call_args.kwargs['cwd'], workspace)
        self.assertEqual(run.call_args.kwargs['output'], self.output)
        self.assertEqual(bundle.digest(lock), digest)

    def test_export_rejects_changed_lock_before_running(self):
        workspace, lock, digest = self.workspace(); lock.write_text('changed')
        with patch.object(acquisition, 'bounded') as run:
            with self.assertRaisesRegex(acquisition.bundle.BundleError, 'before export'):
                acquisition.export_node('node', 'pnpm', workspace, self.root, self.root, env={}, lock_hash=digest)
        run.assert_not_called()

    def test_export_rejects_changed_lock_after_running(self):
        workspace, lock, digest = self.workspace()
        with patch.object(acquisition, 'bounded', side_effect=lambda *a, **k: lock.write_text('changed')):
            with self.assertRaisesRegex(acquisition.bundle.BundleError, 'during export'):
                acquisition.export_node('node', 'pnpm', workspace, self.root, self.root, env={}, lock_hash=digest)

    def test_export_rejects_workspace_dependency_before_enabling_injection(self):
        for protocol in ('workspace:', 'file:', 'link:'):
            with self.subTest(protocol=protocol):
                workspace = self.root / protocol[:-1]
                manifest = workspace / 'services/control-plane/package.json'
                manifest.parent.mkdir(parents=True)
                manifest.write_text(json.dumps(dict(dependencies={'local': protocol + '*'})))
                with patch.object(acquisition, 'bounded') as run:
                    with self.assertRaisesRegex(acquisition.bundle.BundleError, 'registry-only'):
                        acquisition.export_node('node', 'pnpm', workspace, self.root, self.root,
                                                env={}, lock_hash='unused')
                run.assert_not_called()

    def test_online_frozen_install_does_not_use_trust_lockfile(self):
        source = (HERE / 'acquire_inputs.py').read_text()
        install = source.split("'service-road-control-plane...', 'install'", 1)[1].split('export_node(', 1)[0]
        self.assertIn("'--frozen-lockfile'", install)
        self.assertIn("'--ignore-scripts'", install)
        self.assertNotIn('--trust-lockfile', install)


class SealIntegrityTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name)
        bundle._SEAL_BUDGET = None

    def tearDown(self):
        bundle._SEAL_BUDGET = None
        self.temp.cleanup()

    def file(self, name='input', value=b'sealed bytes'):
        path = self.root / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(value); path.chmod(0o644)
        return path

    def test_safe_scoped_node_path(self):
        self.assertEqual(bundle.safe_name('node_modules/@azure/identity/package.json'), 'node_modules/@azure/identity/package.json')

    def test_parent_path_rejected(self):
        with self.assertRaises(bundle.BundleError): bundle.safe_name('../private')

    def test_absolute_path_rejected(self):
        with self.assertRaises(bundle.BundleError): bundle.safe_name('/private')

    def test_embedded_parent_rejected(self):
        with self.assertRaises(bundle.BundleError): bundle.safe_name('a/../private')

    def test_noncanonical_separator_rejected(self):
        for name in ('a//b', 'a\\b', 'a/./b'):
            with self.subTest(name=name), self.assertRaises(bundle.BundleError): bundle.safe_name(name)

    def test_control_character_rejected(self):
        with self.assertRaises(bundle.BundleError): bundle.safe_name('a\nb')

    def test_secret_filenames_rejected(self):
        for name in ('.env', 'x/.env.production', 'x/.npmrc', 'x/.azure/token', 'a/private.key', 'a/private.pem'):
            with self.subTest(name=name), self.assertRaises(bundle.BundleError): bundle.reject_secret_name(name)

    def test_public_certifi_bundle_is_not_a_private_key(self):
        bundle.reject_secret_name('python-site-packages/certifi/cacert.pem')

    def sdk_package(self, package='identity', version='4.13.3', prefix='source/node_modules'):
        path = self.root / prefix / '@azure' / package
        self.file(str((path / 'package.json').relative_to(self.root)),
                  json.dumps(dict(name='@azure/' + package, version=version)).encode())
        return path

    def test_pinned_sdk_credential_implementation_survives_copy_and_inventory(self):
        for package, version in (('identity', '4.13.3'), ('storage-common', '12.5.0')):
            path = self.sdk_package(package, version)
            self.file(str((path / 'dist/commonjs/credentials/exampleCredential.js').relative_to(self.root)), b'export {};')
        path = self.root / 'source/node_modules/@azure/identity/dist/commonjs/credentials/managedIdentityCredential'
        self.file(str((path / 'index.js').relative_to(self.root)), b'export {};')
        bundle.copy_tree(self.root / 'source', self.root / 'copied', node_package_code=True)
        rows = bundle.inventory(self.root / 'copied', node_package_prefix='node_modules')
        self.assertEqual(len(rows), 5)
        self.assertIn('node_modules/@azure/identity/dist/commonjs/credentials/exampleCredential.js', rows)

    def test_sdk_exception_requires_matching_package_metadata_and_version(self):
        path = self.sdk_package(version='0.0.0')
        name = str((path / 'dist/commonjs/credentials/example.js').relative_to(self.root))
        self.file(name, b'export {};')
        with self.assertRaises(bundle.BundleError):
            bundle.reject_secret_name(name, root=self.root, node_package_code=True)
        (path / 'package.json').unlink()
        with self.assertRaises(bundle.BundleError):
            bundle.reject_secret_name(name, root=self.root, node_package_code=True)

    def test_sdk_exception_never_allows_secret_or_config_artifacts(self):
        path = self.sdk_package()
        for suffix in ('token.json', 'secret.txt', '.env', '.npmrc', 'private.key', 'private.pem',
                       'nested/example.js', 'access-pin', '.azure/token.json'):
            name = str((path / 'dist/commonjs/credentials' / suffix).relative_to(self.root))
            with self.subTest(suffix=suffix), self.assertRaises(bundle.BundleError):
                bundle.reject_secret_name(name, root=self.root, node_package_code=True)
        for name in ('credentials/example.js', 'arbitrary/credentials/example.js',
                     '@azure/unrecognized/dist/commonjs/credentials/example.js'):
            with self.subTest(name=name), self.assertRaises(bundle.BundleError):
                bundle.reject_secret_name(name, root=self.root, node_package_code=True)

    def test_sdk_credentials_name_must_be_a_directory_not_a_credential_file(self):
        path = self.sdk_package()
        name = str((path / 'dist/commonjs/credentials').relative_to(self.root))
        self.file(name, b'private bytes')
        with self.assertRaises(bundle.BundleError):
            bundle.reject_secret_name(name, root=self.root, node_package_code=True)

    def test_sdk_exception_is_not_enabled_for_unbound_input_names(self):
        name = 'node_modules/@azure/identity/dist/commonjs/credentials/example.js'
        with self.assertRaises(bundle.BundleError):
            bundle.reject_secret_name(name)

    def test_fake_sdk_metadata_is_not_admission_or_credential_safety_proof(self):
        path = self.sdk_package()
        name = str((path / 'dist/commonjs/credentials/example.js').relative_to(self.root))
        self.file(name, b'not trusted simply because metadata matches')
        with self.assertRaises(bundle.BundleError):
            bundle.reject_secret_name(name, root=self.root)
        with self.assertRaises(bundle.BundleError):
            bundle.copy_tree(self.root / 'source', self.root / 'unadmitted-copy')
        with self.assertRaises(bundle.BundleError):
            bundle.inventory(self.root / 'source')
        with self.assertRaises(bundle.BundleError):
            bundle.inventory(self.root / 'source', node_package_prefix=bundle.NODE_PACKAGE_PREFIX)

    def test_inventory_records_hash_size_and_mode(self):
        path = self.file()
        row = bundle.inventory(self.root)['input']
        self.assertEqual(row, dict(bytes=12, sha256=bundle.digest(path), mode=0o644))

    def test_inventory_rejects_file_symlink(self):
        self.file(); (self.root / 'link').symlink_to('input')
        with self.assertRaises(bundle.BundleError): bundle.inventory(self.root)

    def test_inventory_rejects_directory_symlink(self):
        (self.root / 'dir').mkdir(); (self.root / 'link').symlink_to('dir')
        with self.assertRaises(bundle.BundleError): bundle.inventory(self.root)

    def test_inventory_rejects_special_file(self):
        os.mkfifo(self.root / 'fifo')
        with self.assertRaises(bundle.BundleError): bundle.inventory(self.root)

    def test_inventory_rejects_unsafe_mode(self):
        self.file().chmod(0o666)
        with self.assertRaises(bundle.BundleError): bundle.inventory(self.root)

    def test_copy_flattens_internal_file_symlink(self):
        source = self.file('source/real'); (source.parent / 'link').symlink_to('real')
        bundle.copy_tree(source.parent, self.root / 'out')
        self.assertEqual((self.root / 'out/link').read_bytes(), source.read_bytes())
        self.assertFalse((self.root / 'out/link').is_symlink())

    def test_copy_rejects_external_symlink(self):
        source = self.file('source/real'); outside = self.file('outside')
        (source.parent / 'escape').symlink_to(outside)
        with self.assertRaises(bundle.BundleError): bundle.copy_tree(source.parent, self.root / 'out')

    def test_copy_rejects_cycle(self):
        source = self.file('source/real'); (source.parent / 'cycle').symlink_to('.')
        with self.assertRaises(bundle.BundleError): bundle.copy_tree(source.parent, self.root / 'out')

    def test_private_umask_does_not_break_normalized_inventory(self):
        source = self.file('source/real'); old = os.umask(0o077)
        try: bundle.copy_tree(source.parent, self.root / 'nested/parents/out')
        finally: os.umask(old)
        self.assertEqual(len(bundle.inventory(self.root / 'nested')), 1)

    def test_copy_preserves_bytes_and_executable_bit(self):
        source = self.file(); source.chmod(0o755)
        bundle.copy_file(source, self.root / 'out')
        self.assertEqual((self.root / 'out').read_bytes(), source.read_bytes())
        self.assertEqual((self.root / 'out').stat().st_mode & 0o777, 0o755)

    def test_combined_bound_fails_before_copy(self):
        source = self.file(); bundle._SEAL_BUDGET = dict(files=0, bytes=bundle.MAX_BYTES)
        with self.assertRaises(bundle.BundleError): bundle.copy_file(source, self.root / 'out')
        self.assertFalse((self.root / 'out').exists())

    def test_verification_requires_external_digest(self):
        with self.assertRaises(bundle.BundleError): bundle.verify(self.root, 'not-a-digest')

    def test_verification_rejects_checksum_list_tamper(self):
        self.file('SHA256SUMS', b'changed')
        with self.assertRaisesRegex(bundle.BundleError, 'checksum-list hash differs'): bundle.verify(self.root, '0' * 64)

    def test_verification_rejects_extra_file_before_payload_work(self):
        self.file('SHA256SUMS', b''); self.file('unlisted')
        with self.assertRaisesRegex(bundle.BundleError, 'Extra or missing context file'):
            bundle.verify(self.root, bundle.digest(self.root / 'SHA256SUMS'))

    def test_pins_match_existing_author_manifests(self):
        bundle.check_pinned_sources(REPO, bundle.pins_from(HERE / 'input-pins.json'))

    def test_pin_file_cannot_change_base_or_node(self):
        pins = bundle.pins_from(HERE / 'input-pins.json'); pins['baseImage'] = 'pytorch:latest'
        path = self.file('pins.json', json.dumps(pins).encode())
        with self.assertRaises(bundle.BundleError): bundle.pins_from(path)

    def test_fake_python_receipt_cannot_replace_inventory(self):
        with self.assertRaises(bundle.BundleError): bundle.verify_python_receipt({}, REPO / 'infra/transcription/requirements-author.txt')

    def test_online_acquisition_requires_explicit_flag(self):
        args = argparse.Namespace(allow_online_acquisition=False, repo=str(REPO), output='/prepared')
        with patch.object(acquisition, 'fetch') as fetch, self.assertRaises(acquisition.bundle.BundleError):
            acquisition.acquire(args)
        fetch.assert_not_called()

    def test_source_only_prepare_never_downloads_and_excludes_dependency_trees(self):
        out = self.root / 'source-context'
        with contextlib.redirect_stdout(io.StringIO()), patch.object(acquisition, 'fetch') as fetch:
            acquisition.prepare(argparse.Namespace(repo=str(REPO), output=str(out)))
        fetch.assert_not_called()
        receipt = bundle.read_json(out / 'acquisition-source.json')
        actual = bundle.inventory(out); actual.pop('acquisition-source.json')
        self.assertEqual(receipt['files'], actual)
        self.assertFalse(receipt['onlineAcquisitionExecuted'])
        self.assertTrue((out / 'Dockerfile.acquire-and-build').is_file())
        self.assertTrue((out / 'infra/transcription/worker-image/runtime.mjs').is_file())
        self.assertTrue((out / 'services/control-plane/src/audio-transcription-identity.mjs').is_file())
        self.assertFalse(any('node_modules' in name.split('/') for name in actual))
        ignore = (out / '.dockerignore').read_text()
        self.assertTrue(ignore.startswith('**\n'))
        self.assertIn('!acquisition-source.json\n', ignore)
        self.assertNotIn('!.env', ignore)

    def test_copied_acquisition_helper_does_not_mutate_its_verified_source(self):
        out = self.root / 'copied-source'
        with contextlib.redirect_stdout(io.StringIO()):
            acquisition.prepare(argparse.Namespace(repo=str(REPO), output=str(out)))
        expected = bundle.read_json(out / 'acquisition-source.json')['files']
        # Deliberately no -B: the copied helper itself must suppress bytecode
        # before importing its adjacent sealed_bundle module.
        run = subprocess.run([sys.executable, '-I', '-S',
                              str(out / 'infra/transcription/worker-image/acquire_inputs.py'), '--help'],
                             capture_output=True, text=True, timeout=20)
        self.assertEqual(run.returncode, 0, run.stderr)
        actual = bundle.inventory(out)
        actual.pop('acquisition-source.json')
        self.assertEqual(actual, expected)
        self.assertFalse(any('__pycache__' in path for path in actual))

    def test_recipe_keeps_network_separation_and_final_user(self):
        offline = (HERE / 'Dockerfile').read_text()
        online = (HERE / 'Dockerfile.acquire-and-build').read_text()
        for recipe in (offline, online):
            self.assertNotIn('FROM pytorch:', recipe)
            self.assertIn('USER 10001:10001', recipe)
            self.assertIn('HF_HUB_OFFLINE="1"', recipe)
        self.assertNotIn('pip install', offline)
        self.assertIn('AS acquisition', online)
        self.assertIn('AS offline', online)
        self.assertIn('RUN --network=none', online)
        self.assertIn('ARG ALLOW_ONLINE_ACQUISITION=false', online)


if __name__ == '__main__':
    unittest.main()
