"""Model-free tests for the pre-load and executed-code integrity boundary."""
import hashlib
import json
import os
from pathlib import Path
import stat
import sys
import tempfile
import types
import unittest

HERE = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(HERE))
from author_integrity import IntegrityError, fresh_modules_cache, confirm_modules_cache, verify_source_set, verify_dynamic_modules


def row(name, content):
    return dict(name=name, bytes=len(content), sha256=hashlib.sha256(content).hexdigest(), url='https://example.invalid/pinned/' + name)


class IntegrityTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)

    def tearDown(self):
        self.tmp.cleanup()

    def test_fresh_private_cache_replaces_environment_before_import(self):
        env = {'HF_MODULES_CACHE':'/old/untrusted/cache'}
        cache = fresh_modules_cache(parent=self.root, modules={}, environ=env)
        self.assertEqual(env['HF_MODULES_CACHE'], str(cache))
        self.assertEqual(stat.S_IMODE(cache.stat().st_mode), 0o700)
        self.assertEqual(list(cache.iterdir()), [])
        other = fresh_modules_cache(parent=self.root, modules={}, environ=env)
        self.assertNotEqual(cache, other)
        confirm_modules_cache(other, hub_cache=str(other), dynamic_cache=str(other))

    def test_preimported_transformers_or_dynamic_modules_are_rejected(self):
        for name in ('transformers', 'transformers.utils.hub', 'transformers.dynamic_module_utils', 'transformers_modules', 'transformers_modules.repo.model'):
            env = {'HF_MODULES_CACHE':'unchanged'}
            with self.subTest(name=name), self.assertRaisesRegex(IntegrityError, 'already imported'):
                fresh_modules_cache(parent=self.root, modules={name:object()}, environ=env)
            self.assertEqual(env['HF_MODULES_CACHE'], 'unchanged')
        self.assertEqual(list(self.root.iterdir()), [])

    def test_transformers_constants_must_capture_the_new_cache(self):
        cache = fresh_modules_cache(parent=self.root, modules={}, environ={})
        for old in ('hub', 'dynamic'):
            with self.subTest(old=old), self.assertRaisesRegex(IntegrityError, 'different HF_MODULES_CACHE'):
                confirm_modules_cache(cache, hub_cache='/stale' if old == 'hub' else cache,
                                      dynamic_cache='/stale' if old == 'dynamic' else cache)

    def source_fixture(self, extra_import=False):
        folder = self.root / 'snapshot'; folder.mkdir()
        files = {'modeling.py':b'from .configuration import Config\n\ndef lazy():\n    from .helper import function\n',
                 'configuration.py':b'class Config: pass\n', 'helper.py':b'def function(): pass\n'}
        if extra_import:
            files['modeling.py'] += b'from .unexpected import payload\n'
        rows = []
        for name, content in files.items():
            (folder / name).write_bytes(content); rows.append(row(name, content))
        return folder, rows

    def test_complete_relative_dependency_set_is_verified_without_execution(self):
        folder, rows = self.source_fixture()
        found = verify_source_set([folder], rows)
        self.assertEqual(set(found), {'modeling.py','configuration.py','helper.py'})
        self.assertNotIn('configuration', sys.modules)

    def test_unlisted_lazy_dependency_rejected_before_model_loading(self):
        folder, rows = self.source_fixture()
        with self.assertRaisesRegex(IntegrityError, 'Unverified executable dependency helper'):
            verify_source_set([folder], [r for r in rows if r['name'] != 'helper.py'])

    def test_unexpected_dependency_and_changed_source_rejected(self):
        folder, rows = self.source_fixture(extra_import=True)
        with self.assertRaisesRegex(IntegrityError, 'unexpected'):
            verify_source_set([folder], rows)
        (folder / 'modeling.py').write_text('raise RuntimeError("must never run")')
        with self.assertRaisesRegex(IntegrityError, 'missing or changed'):
            verify_source_set([folder], rows)

    def dynamic_fixture(self):
        cache = fresh_modules_cache(parent=self.root, modules={}, environ={})
        repository, revision = 'test-org/Author', 'a' * 40
        relative = Path('transformers_modules') / repository / revision / 'modeling.py'
        path = cache / relative; path.parent.mkdir(parents=True)
        content = b'VALUE = 1\n'; path.write_bytes(content)
        module_name = 'transformers_modules.test-org.Author.' + revision + '.modeling'
        modules = {module_name:types.SimpleNamespace(__file__=str(path))}
        manifests = [dict(repository=repository, revision=revision, files=[row('modeling.py', content)])]
        return cache, path, module_name, modules, manifests

    def test_copied_and_executed_modules_record_actual_paths_hashes(self):
        cache, path, name, modules, manifests = self.dynamic_fixture()
        result = verify_dynamic_modules(cache, manifests, modules=modules, required_modules=[name])
        self.assertEqual(result['cachePath'], str(cache))
        self.assertEqual(len(result['copiedSources']), 1)
        self.assertEqual(result['executedModules'][0]['path'], str(path))
        self.assertEqual(result['executedModules'][0]['sha256'], hashlib.sha256(path.read_bytes()).hexdigest())
        self.assertEqual(result['executedModules'][0]['module'], name)

    def test_tampered_executed_module_is_rejected(self):
        cache, path, name, modules, manifests = self.dynamic_fixture()
        path.write_bytes(b'VALUE = 2\n')
        with self.assertRaisesRegex(IntegrityError, 'tampered'):
            verify_dynamic_modules(cache, manifests, modules=modules)

    def test_unexpected_copied_module_is_rejected_even_if_not_yet_imported(self):
        cache, path, name, modules, manifests = self.dynamic_fixture()
        (path.parent / 'unexpected.py').write_text('VALUE = 9\n')
        with self.assertRaisesRegex(IntegrityError, 'Unexpected'):
            verify_dynamic_modules(cache, manifests, modules=modules)

    def test_old_cache_executed_module_is_rejected_even_if_bytes_match(self):
        cache, path, name, modules, manifests = self.dynamic_fixture()
        stale = self.root / 'stale.py'; stale.write_bytes(path.read_bytes())
        modules[name].__file__ = str(stale)
        with self.assertRaisesRegex(IntegrityError, 'outside the fresh'):
            verify_dynamic_modules(cache, manifests, modules=modules)

    def test_nonempty_package_initializer_is_rejected(self):
        cache, path, name, modules, manifests = self.dynamic_fixture()
        init = path.parent / '__init__.py'; init.write_bytes(b'')
        verify_dynamic_modules(cache, manifests, modules=modules)
        init.write_text('raise RuntimeError("injected")')
        with self.assertRaisesRegex(IntegrityError, 'tampered'):
            verify_dynamic_modules(cache, manifests, modules=modules)

    def test_symlink_and_missing_required_module_rejected(self):
        cache, path, name, modules, manifests = self.dynamic_fixture()
        with self.assertRaisesRegex(IntegrityError, 'Required author modules'):
            verify_dynamic_modules(cache, manifests, modules=modules, required_modules=[name+'.missing'])
        (path.parent / 'injected.py').symlink_to(path)
        with self.assertRaisesRegex(IntegrityError, 'symlink'):
            verify_dynamic_modules(cache, manifests, modules=modules)

    def test_manifest_contains_all_inspected_author_loader_dependencies(self):
        rows = json.loads((HERE / 'author-sources.json').read_text())
        names = {r['name'] for r in rows}
        self.assertTrue({'configuration_sheetsage2.py','configuration_mert2.py','modeling_mert2.py',
                         'modeling_sheetsage2.py','processing_sheetsage2.py','rendering_sheetsage2.py',
                         'tensors_sheetsage2.py','pipeline_sheetsage2.py','generation_sheetsage2.py'} <= names)
        parent = json.loads((HERE / 'parent-sources.json').read_text())
        author = {r['name']:r['sha256'] for r in rows}
        for item in parent:
            if item['name'].endswith('.py'):
                self.assertEqual(item['sha256'], author[item['name']])


if __name__ == '__main__':
    unittest.main()
