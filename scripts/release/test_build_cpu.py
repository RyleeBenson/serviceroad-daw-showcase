"""Simulated Docker only: base pinning and one-build input contract."""
import json
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import build_cpu
from test_cpu_artifact import manifest


class BuildTests(unittest.TestCase):
    def test_all_external_bases_are_resolved_before_one_build(self):
        calls = []
        source = manifest()['source']
        def command(*args):
            calls.append(args)
            if args[:3] == ('docker', 'image', 'inspect'):
                return json.dumps([{'RepoDigests': [args[3] + '@sha256:' + 'b' * 64], 'Id': 'sha256:' + 'c' * 64}])
            return 'fixture tool/dependency version'
        with tempfile.TemporaryDirectory() as directory:
            env = {'GITHUB_EVENT_NAME': 'push', 'GITHUB_REF': 'refs/heads/main',
                   'GITHUB_REPOSITORY': 'SelfMadeSE/ServiceRoadDAW', 'GITHUB_SHA': source['commit'],
                   'RELEASE_COMMIT': source['commit'], 'RUNNER_TEMP': directory}
            with patch.dict(os.environ, env), patch.object(build_cpu, 'source_identity', return_value=source), \
                    patch.object(build_cpu, 'command', side_effect=command), \
                    patch.object(build_cpu.subprocess, 'run', side_effect=lambda args, **kwargs: calls.append(tuple(args))):
                build_cpu.build(str(Path(directory) / 'build.json'))
            record = json.loads((Path(directory) / 'build.json').read_text())
            pinned = (Path(directory) / 'cpu-pinned.Dockerfile').read_text()
            for base in record['bases']:
                self.assertIn('FROM ' + record['bases'][base]['reference'] + ' AS ', pinned)
                self.assertNotIn('FROM ' + base + ' AS ', pinned)
            self.assertIn('FROM python-runtime AS instrument-assets', pinned)
            builds = [call for call in calls if call[:2] == ('docker', 'build')]
            self.assertEqual(len(builds), 1)
            self.assertIn('--platform', builds[0])
            self.assertEqual(record['source'], source)
            for call in calls:
                if call[:2] == ('docker', 'run'):
                    self.assertEqual(call[3:5], ('--network', 'none'))

    def test_pr_and_nonmain_cannot_build(self):
        with patch.dict(os.environ, {'GITHUB_EVENT_NAME': 'pull_request', 'GITHUB_REF': 'refs/heads/main'}), \
                patch.object(build_cpu.subprocess, 'run') as docker, self.assertRaises(ValueError):
            build_cpu.build('/unused')
        docker.assert_not_called()


if __name__ == '__main__':
    unittest.main()
