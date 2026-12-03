import io
import os
from pathlib import Path
import tempfile
import subprocess
import sys
import unittest
from unittest.mock import patch
import zipfile

import upload_budget


class UploadBudgetTests(unittest.TestCase):
    def test_caps_and_zip_reserve_cover_complete_payload(self):
        self.assertEqual(upload_budget.LIMITS, {key: size * 1024**2 for key, size in
                         [('cpu', 4096), ('pages', 32), ('browser', 256), ('sampled', 128), ('receipt', 2)]})
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / 'image').write_bytes(bytes(range(256)) * 1000)
            (root / 'manifest').write_text('{}')
            result = upload_budget.inspect(root, 'cpu')
            self.assertEqual(result['files'], 2)
            self.assertEqual(result['payload_bytes'], 256002)
            archive = io.BytesIO()
            with zipfile.ZipFile(archive, 'w', compression=zipfile.ZIP_DEFLATED, compresslevel=0) as output:
                for file in root.iterdir():
                    output.write(file, file.name)
            self.assertLess(len(archive.getvalue()), result['archive_bound_bytes'])

    def test_whole_directory_oversize_fails_without_truncating(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / 'image').write_bytes(b'a' * 100)
            (root / 'manifest').write_bytes(b'b' * 100)
            bound = upload_budget.inspect(root, 'cpu')['archive_bound_bytes']
            with patch.dict(upload_budget.LIMITS, {'cpu': bound - 1}), self.assertRaisesRegex(ValueError, 'byte limit'):
                upload_budget.inspect(root, 'cpu')
            self.assertEqual((root / 'image').stat().st_size, 100)

    def test_missing_optional_evidence_skips_upload_and_required_fails(self):
        with tempfile.TemporaryDirectory() as directory:
            missing = Path(directory) / 'missing'
            self.assertFalse(upload_budget.inspect(missing, 'browser', True)['upload'])
            with self.assertRaisesRegex(ValueError, 'missing'):
                upload_budget.inspect(missing, 'cpu')
            with self.assertRaisesRegex(ValueError, 'empty'):
                upload_budget.inspect(directory, 'pages')

    def test_symlink_count_and_path_limits_reject(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / 'target').write_text('evidence')
            (root / 'link').symlink_to(root / 'target')
            with self.assertRaisesRegex(ValueError, 'symlink'):
                upload_budget.inspect(root, 'browser')
            (root / 'link').unlink()
            with patch.object(upload_budget, 'MAX_FILES', 0), self.assertRaisesRegex(ValueError, 'entry count'):
                upload_budget.inspect(root, 'browser')
            with patch.object(upload_budget, 'MAX_PATH_BYTES', 1), self.assertRaisesRegex(ValueError, 'path'):
                upload_budget.inspect(root, 'browser')

    def test_failed_cli_cannot_authorize_an_always_upload(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            source, output = root / 'pages.json', root / 'step-output'
            with source.open('wb') as file:
                file.truncate(upload_budget.LIMITS['pages'])
            result = subprocess.run([sys.executable, upload_budget.__file__, 'pages', str(source)],
                                    env={**os.environ, 'GITHUB_OUTPUT': str(output)}, capture_output=True)
            self.assertNotEqual(result.returncode, 0)
            self.assertFalse(output.exists())

    def test_every_retained_upload_has_a_preceding_cap_and_failure_evidence_is_gated(self):
        root = Path(__file__).resolve().parents[2]
        ci = (root / '.github/workflows/ci.yml').read_text()
        deploy = (root / '.github/workflows/deploy-azure.yml').read_text()
        diagnostic = (root / '.github/workflows/browser-diagnostics.yml').read_text()
        for source, caps in [(ci, ['pages', 'sampled', 'cpu']), (diagnostic, ['browser']), (deploy, ['receipt', 'receipt'])]:
            sections = source.split('- uses: actions/upload-artifact@')
            self.assertEqual(len(sections) - 1, len(caps))
            for prefix, suffix, cap in zip(sections, sections[1:], caps):
                self.assertIn('scripts/release/upload_budget.py ' + cap + ' ', prefix)
                self.assertIn('compression-level: 0', suffix.split('\n      - ')[0])
        self.assertIn("steps.browser-budget.outcome == 'success' && steps.browser-budget.outputs.upload == 'true'", diagnostic)
        self.assertIn("steps.promotion-budget.outcome == 'success' && steps.promotion-budget.outputs.upload == 'true'", deploy)


if __name__ == '__main__':
    unittest.main()
