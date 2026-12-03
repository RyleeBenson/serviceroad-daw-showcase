"""Local stdlib packaging checks; no Docker/network/models or native execution."""
import hashlib
import io
import json
from pathlib import Path
import sys
import tarfile
import tempfile
import unittest
from unittest.mock import patch
import zipfile

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import assemble_context as package


class PackagingTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name)
        self.runtime = 'fixture.invalid/waveform@sha256:' + package.RUNTIME_DIGEST
    def tearDown(self):
        self.temp.cleanup()
    def fixture(self, extra=False):
        source = b'cmake_minimum_required(VERSION 3.20)\n'
        archive_bytes = io.BytesIO()
        with tarfile.open(fileobj=archive_bytes, mode='w:gz') as tar:
            for name in ['src/yuey.cpp/CMakeLists.txt'] + (['src/yuey.cpp/extra.cu'] if extra else []):
                item = tarfile.TarInfo(name); item.size = len(source)
                tar.addfile(item, io.BytesIO(source))
        data = archive_bytes.getvalue()
        pins = {'archiveSha256': package.digest(data), 'files': {'CMakeLists.txt': package.digest(source)}}
        files = self.root/'files'; files.mkdir()
        for name in package.FILES:
            (files/name).write_text(json.dumps(pins) if name == 'source-pins.json' else 'fixture\n')
        (files/'Dockerfile.in').write_text('FROM @WAVEFORM_RUNTIME_IMAGE@\n')
        archive = self.root/'archive.zip'
        with zipfile.ZipFile(archive, 'w') as z:
            z.writestr(package.ARCHIVE_MEMBER, data)
        wheel = self.root/'cmake.whl'; wheel.write_bytes(b'fixture-wheel')
        return files, archive, wheel
    def test_actual_derivation_binds_retained_base_and_effective_pins(self):
        pins=json.loads((package.HERE/'source-pins.json').read_text())
        changes,base_hash=package.native_derivation(pins)
        retained=json.loads((package.HERE/'retained-source-archive.json').read_text())
        self.assertEqual(base_hash,retained['sourcePinsSha256'])
        self.assertEqual(len(changes),4)
        for name,item in changes.items():self.assertEqual(item['afterSha256'],pins['files'][name])
    def test_derivation_rejects_changed_patch_pin(self):
        pins=json.loads((package.HERE/'source-pins.json').read_text())
        pins['appliedPatches']['continuation-prefix-budget.patch.json']='0'*64
        with self.assertRaisesRegex(ValueError,'patch identity'):package.native_derivation(pins)
    def test_exact_overlay_rejects_changed_base_or_nonunique_replacement(self):
        name='src/fixture.cpp';before=b'old\n';after=b'new\n'
        item=dict(beforeSha256=package.digest(before),afterSha256=package.digest(after),
            replacements=[dict(before='old',after='new')])
        native={name:before};package.apply_native_derivation(native,{name:item});self.assertEqual(native[name],after)
        with self.assertRaisesRegex(ValueError,'base content'):package.apply_native_derivation(native,{name:item})
        item['replacements']=[dict(before='missing',after='new')]
        with self.assertRaisesRegex(ValueError,'exact and unique'):package.apply_native_derivation({name:before},{name:item})
    def test_mutable_or_wrong_runtime_denied(self):
        for image in ('fixture.invalid/waveform:latest', 'fixture.invalid/waveform@sha256:'+'0'*64, self.runtime+'\n'):
            with self.assertRaises(ValueError): package.immutable_runtime(image)
        self.assertEqual(package.immutable_runtime(self.runtime), self.runtime)
    def test_wrong_wheel_hash_denied_before_archive_access(self):
        wheel = self.root/'wheel'; wheel.write_bytes(b'wrong')
        with self.assertRaisesRegex(ValueError, 'wheel hash'):
            package.assemble(self.root/'absent.zip', wheel, self.root/'out', self.runtime)
        self.assertFalse((self.root/'out').exists())
    def test_exact_local_context_and_no_overwrite(self):
        files, archive, wheel = self.fixture()
        with patch.object(package, 'HERE', files), patch.object(package, 'WHEEL_SHA', package.digest(wheel.read_bytes())):
            result = package.assemble(archive, wheel, self.root/'out', self.runtime)
            self.assertFalse(result['built'])
            output = self.root/'out'
            self.assertEqual((output/'Dockerfile').read_text(), 'FROM '+self.runtime+'\n')
            for line in (output/'BUILD-SHA256SUMS').read_text().splitlines():
                expected, name = line.split('  ', 1)
                self.assertEqual(hashlib.sha256((output/name).read_bytes()).hexdigest(), expected)
            with self.assertRaises(FileExistsError): package.assemble(archive, wheel, output, self.runtime)
    def test_unpinned_archive_member_denied(self):
        files, archive, wheel = self.fixture(extra=True)
        with patch.object(package, 'HERE', files), patch.object(package, 'WHEEL_SHA', package.digest(wheel.read_bytes())):
            with self.assertRaisesRegex(ValueError, 'unpinned'):
                package.assemble(archive, wheel, self.root/'out', self.runtime)
        self.assertFalse((self.root/'out').exists())
    def test_altered_archive_denied_before_writes(self):
        files, archive, wheel = self.fixture()
        pins = json.loads((files/'source-pins.json').read_text()); pins['archiveSha256'] = '0'*64
        (files/'source-pins.json').write_text(json.dumps(pins))
        with patch.object(package, 'HERE', files), patch.object(package, 'WHEEL_SHA', package.digest(wheel.read_bytes())):
            with self.assertRaisesRegex(ValueError, 'archive hash'):
                package.assemble(archive, wheel, self.root/'out', self.runtime)
        self.assertFalse((self.root/'out').exists())
    def test_standalone_source_archive_validates_and_binds_pins(self):
        files, archive, wheel = self.fixture()
        with zipfile.ZipFile(archive) as z: payload = z.read(package.ARCHIVE_MEMBER)
        standalone = self.root/'native.tar.gz'; standalone.write_bytes(payload)
        record = {'sha256': package.digest(payload),
                  'sourcePinsSha256': package.digest((files/'source-pins.json').read_bytes())}
        (files/'retained-source-archive.json').write_text(json.dumps(record))
        with patch.object(package, 'HERE', files), patch.object(package, 'WHEEL_SHA', package.digest(wheel.read_bytes())):
            result = package.assemble(standalone, wheel, self.root/'out', self.runtime, source_only=True)
            self.assertFalse(result['built'])
            record['sourcePinsSha256'] = '0'*64
            (files/'retained-source-archive.json').write_text(json.dumps(record))
            with self.assertRaisesRegex(ValueError, 'current source pins'):
                package.assemble(standalone, wheel, self.root/'other', self.runtime, source_only=True)


if __name__ == '__main__': unittest.main()
