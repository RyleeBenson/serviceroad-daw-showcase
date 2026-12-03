import unittest
import release


def jobs(cpu_steps, built_steps):
    run = {'id': 7, 'run_attempt': 1, 'head_sha': 'a' * 40}
    row = lambda name, conclusion, steps: {'name': name, 'run_id': 7, 'run_attempt': 1, 'head_sha': 'a' * 40,
                                          'status': 'completed', 'conclusion': conclusion, 'steps': steps}
    body = {'total_count': 3, 'jobs': [row('Retained Frontend Identity', 'skipped', []),
                                       row('Frontend Build & Package', 'success', built_steps),
                                       row('CPU Image Package', 'success', cpu_steps)]}
    return run, (lambda _path: body)


class BuildJobs(unittest.TestCase):
    def test_github_omitting_steps_does_not_block_a_successful_build(self):
        run, get = jobs([], [])
        self.assertEqual(release.qualify_build_jobs(run, get), 'built-frontend')

    def test_post_run_cleanup_left_pending_does_not_block(self):
        pending = [{'name': 'Build', 'status': 'completed', 'conclusion': 'success'},
                   {'name': 'Post Run actions/checkout', 'status': 'pending', 'conclusion': None}]
        run, get = jobs(pending, pending)
        self.assertEqual(release.qualify_build_jobs(run, get), 'built-frontend')

    def test_a_failed_step_is_still_rejected(self):
        run, get = jobs([{'name': 'Package', 'status': 'completed', 'conclusion': 'failure'}], [])
        with self.assertRaises(Exception):
            release.qualify_build_jobs(run, get)


if __name__ == '__main__':
    unittest.main()
