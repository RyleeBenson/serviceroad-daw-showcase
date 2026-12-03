"""Reuse the exact frontend artifact from successful 2a15b9bb CI run 40407148747.

The package keeps its original source/run identity and exact built bytes.
No frontend rebuild, Pages upload, credentials change or product test occurs here.
"""
import base64
import hashlib
import json
import os
import re
from pathlib import Path
import subprocess
import sys
import tempfile

import artifact
from frontend_release import artifact_metadata, download_bytes, git
from release import REPO, api, require

ROOT = Path(__file__).resolve().parents[2]
COMMIT = '2a15b9bb0713ed6bc48195d3aa62d7e254bf0035'
TREE = '0077a5b0159ebe29fa74f3f77f38d2708ac56ee0'
RUN, ATTEMPT = 40407148747, 1
FRONTEND_JOB, CPU_JOB = 121867734310, 121868217343
RETAINED_FRONTEND_JOB = 121867736586
ARTIFACT_ID = 12691935755
ARTIFACT_DIGEST = 'sha256:fd30cf6a35f4bd383588c619b3e9fd5d4c3d020b18260be6fbcea46f61804194'
WORKFLOW = '.github/workflows/ci.yml'
INPUTS = {
    'package.json': '04bf009ce4704163efac795bf2a08bb6adcad50c024cf6e8e9ba23db759091d5',
    'pnpm-lock.yaml': '4279793ef942941aaa173433545289e5f057b69d12a9127e735e8f2eb8160383',
    'pnpm-workspace.yaml': '3e8933442cf953640a14314052e75512ecd0b792e6a25ffb54674c70c94ccf48',
    WORKFLOW: '9e17de68d14ce4f6e3a7cdbbc600ae8ef24db28ddeb5f9dbacff7596f5a48e5b',
    'scripts/pages/artifact.py': '30003e070cccdaa62b4b0ef26a1f3608c513ce8e555d063786603b48524c23c2',
}
WORKSPACE_PACKAGE_SHA256 = 'c7a6340d60d4366d3f7806a16e783bcc33646a70baba25a67a8e32644f236e69'
FRONTEND_SECTIONS_SHA256 = '544bda061be8967e85c9bca9b74026b5f748db6cf45e8c86145293487ee82da1'


def frontend_workflow_sections(data):
    """Extract only the exact supported workflow layout; do not parse loose YAML.

    The protected prefix includes all global configuration and both frontend
    jobs. The sole mutable job must be last, with no later global configuration
    or sibling job. Reject unfamiliar layouts instead of normalizing YAML or
    silently ignoring another effective frontend input.
    """
    require(0 < len(data) <= 256 * 1024 and data.endswith(b'\n') and
            not any(value in data for value in (b'\t', b'\r', b'\0')),
            'Unsupported frontend reuse workflow bytes')
    lines = data.splitlines(keepends=True)
    require(lines.count(b'jobs:\n') == 1, 'Ambiguous frontend reuse jobs mapping')
    start = lines.index(b'jobs:\n')
    jobs = []
    for index in range(start + 1, len(lines)):
        line = lines[index]
        if not line.strip() or line.lstrip().startswith(b'#'):
            continue
        require(line.startswith(b'  '), 'Global workflow configuration follows jobs')
        if not line.startswith(b'   '):
            match = re.fullmatch(rb'  ([a-z][a-z0-9-]*):\n', line)
            require(match is not None, 'Unsupported frontend reuse job declaration')
            jobs.append((match.group(1), index))
    require([name for name, _ in jobs] ==
            [b'frontend-identity', b'frontend-build', b'cpu-image'],
            'Frontend reuse requires the exact three-job layout')
    return b''.join(lines[:jobs[-1][1]])


def workflow_verification(current):
    # Checkout can be sparse/shallow at promotion. Read the original immutable
    # source through its pinned commit, never a moving branch or artifact code.
    item = api('/contents/' + WORKFLOW + '?ref=' + COMMIT)
    require(item.get('type') == 'file' and item.get('path') == WORKFLOW and
            item.get('encoding') == 'base64' and isinstance(item.get('content'), str) and
            type(item.get('size')) is int and 0 < item['size'] <= 256 * 1024 and
            re.fullmatch(r'[0-9a-f]{40}', item.get('sha', '')) is not None,
            'Original frontend workflow source is incomplete')
    original = base64.b64decode(''.join(item['content'].splitlines()), validate=True)
    require(len(original) == item['size'] and
            hashlib.sha1(b'blob ' + str(len(original)).encode() + b'\0' + original).hexdigest() == item['sha'] and
            hashlib.sha256(original).hexdigest() == INPUTS[WORKFLOW],
            'Original frontend workflow differs from the pinned build input')
    protected = frontend_workflow_sections(original)
    require(frontend_workflow_sections(current) == protected and
            hashlib.sha256(protected).hexdigest() == FRONTEND_SECTIONS_SHA256,
            'Frontend jobs or global build configuration changed; retained package is ineligible')
    return {'original_sha256': INPUTS[WORKFLOW],
            'current_sha256': hashlib.sha256(current).hexdigest(),
            'frontend_sections_sha256': FRONTEND_SECTIONS_SHA256,
            'unchanged_jobs': ['frontend-identity', 'frontend-build'], 'mutable_job': 'cpu-image'}


def original_build_evidence():
    run = api('/actions/runs/' + str(RUN))
    require(run.get('id') == RUN and run.get('run_attempt') == ATTEMPT and
            run.get('status') == 'completed' and run.get('conclusion') == 'success' and
            run.get('head_sha') == COMMIT and run.get('head_branch') == 'main' and
            run.get('event') == 'workflow_dispatch' and run.get('path') == '.github/workflows/ci.yml' and
            run.get('name') == 'CI Backend Build & Package', 'Pinned frontend source run identity differs')
    workflow = api('/actions/workflows/ci.yml')
    require(type(workflow.get('id')) is int and workflow['id'] > 0 and
            run.get('workflow_id') == workflow['id'] and workflow.get('path') == run['path'] and
            workflow.get('name') == run['name'], 'Untrusted original build workflow')
    for key in ('repository', 'head_repository'):
        require(run.get(key, {}).get('full_name') == REPO and run[key].get('id') == int(os.environ['GITHUB_REPOSITORY_ID']),
                'Foreign retained frontend repository')
    for key in ('actor', 'triggering_actor'):
        require(run.get(key, {}).get('login') == 'SelfMadeSE' and run[key].get('id') == 273175456,
                'Unverified retained frontend owner')
    listing = api(f'/actions/runs/{RUN}/attempts/{ATTEMPT}/jobs?per_page=100')
    jobs = listing.get('jobs', [])
    require(listing.get('total_count') == len(jobs) == 3 and
            sorted(job.get('name') for job in jobs) ==
            ['CPU Image Package', 'Frontend Build & Package', 'Retained Frontend Identity'],
            'Pinned original build jobs differ')
    for job in jobs:
        require(job.get('run_id') == RUN and job.get('run_attempt') == ATTEMPT and
                job.get('head_sha') == COMMIT and job.get('status') == 'completed',
                'Original job identity differs')
        if job['name'] == 'Frontend Build & Package':
            require(job.get('id') == FRONTEND_JOB and job.get('conclusion') == 'success' and
                    job.get('steps') and all(step.get('status') == 'completed' and step.get('conclusion') == 'success'
                                             for step in job['steps']),
                    'Exact frontend build/package job did not succeed')
        elif job['name'] == 'CPU Image Package':
            require(job.get('id') == CPU_JOB and job.get('conclusion') == 'success',
                    'Original successful CPU job identity differs')
        else:
            require(job.get('id') == RETAINED_FRONTEND_JOB and
                    job.get('conclusion') == 'skipped' and not job.get('steps'),
                    'Original retained-frontend mode unexpectedly ran')
    return {'workflow': '.github/workflows/ci.yml', 'run_id': RUN, 'run_attempt': ATTEMPT,
            'source_commit': COMMIT, 'job_id': FRONTEND_JOB, 'job_conclusion': 'success',
            'run_conclusion': 'success', 'cpu_job_id': CPU_JOB, 'cpu_job_conclusion': 'success',
            'evidence_kind': 'successful-fixed-ci-and-frontend-artifact'}


def original_web_tree():
    commit = api('/git/commits/' + COMMIT)
    require(commit.get('sha') == COMMIT and commit.get('tree', {}).get('sha') == TREE,
            'Original frontend commit/root tree differs')
    tree_sha = TREE
    for name in ('apps', 'web'):
        tree = api('/git/trees/' + tree_sha)
        require(tree.get('sha') == tree_sha and tree.get('truncated') is False and
                isinstance(tree.get('tree'), list), 'Incomplete original source tree')
        rows = [row for row in tree['tree'] if row.get('path') == name]
        require(len(rows) == 1 and rows[0].get('type') == 'tree' and rows[0].get('mode') == '040000' and
                re.fullmatch(r'[0-9a-f]{40}', rows[0].get('sha', '')) is not None,
                'Original frontend subtree identity missing')
        tree_sha = rows[0]['sha']
    return tree_sha


def select():
    require(not git('diff', '--name-only', 'HEAD'), 'Tracked source changed')
    web_tree = original_web_tree()
    require(git('rev-parse', 'HEAD:apps/web') == web_tree, 'Frontend source changed; retained package is ineligible')
    def current_bytes(name):
        # git objects also work in the existing sparse Pages promotion checkout.
        return subprocess.check_output(['git', 'show', 'HEAD:' + name], cwd=ROOT)
    workflow = workflow_verification(current_bytes(WORKFLOW))
    for name, expected_hash in INPUTS.items():
        if name == WORKFLOW:
            continue
        require(hashlib.sha256(current_bytes(name)).hexdigest() == expected_hash,
                'Frontend effective build input changed: ' + name)
    require(hashlib.sha256(current_bytes('services/control-plane/package.json')).hexdigest() == WORKSPACE_PACKAGE_SHA256,
            'Workspace dependency input changed')
    evidence = original_build_evidence()
    package = artifact_metadata(RUN, ATTEMPT, COMMIT, f'tested-pages-{RUN}-{ATTEMPT}', 32 * 1024**2)
    require(package['artifact_id'] == ARTIFACT_ID and package['artifact_digest'] == ARTIFACT_DIGEST,
            'Retained frontend artifact differs from the successful fixed job')
    expected = artifact.built_identity(ARTIFACT_ID, ARTIFACT_DIGEST, RUN, ATTEMPT,
                                      {'source_commit': COMMIT, 'source_tree': TREE,
                                       'web_tree': web_tree, 'build_inputs': INPUTS})
    with tempfile.TemporaryDirectory(prefix='retained-pages-') as directory:
        archive = Path(directory) / 'pages.zip'
        archive.write_bytes(download_bytes(package, 32 * 1024**2))
        site = Path(directory) / 'site'
        artifact.unpack(artifact.read_zip(archive, ARTIFACT_DIGEST), expected, site)
        worker_sha256 = hashlib.sha256((site / '_worker.js/index.js').read_bytes()).hexdigest()
    return {**expected, 'worker_sha256': worker_sha256, 'mode': 'reused-built-frontend',
            'build_receipt': evidence,
            'reuse_verification': {'web_tree': web_tree, 'build_inputs': INPUTS,
                                   'workspace_package_sha256': WORKSPACE_PACKAGE_SHA256,
                                   'workflow_delta': 'cpu-image-job-only',
                                   'workflow_verification': workflow},
            'evidence_scope': 'Verified original successful CI and frontend job with exact artifact bytes; no frontend rebuild, fresh deployment or live acceptance is claimed'}


if __name__ == '__main__':
    try:
        value = select()
        Path(sys.argv[1]).write_text(json.dumps(value, sort_keys=True) + '\n')
        if os.environ.get('GITHUB_OUTPUT'):
            with open(os.environ['GITHUB_OUTPUT'], 'a') as output:
                output.write('pages_identity=' + json.dumps(value, sort_keys=True) + '\n')
    except Exception as error:
        message = str(error) if isinstance(error, ValueError) else type(error).__name__
        sys.exit('Retained frontend identity stopped: ' + message)
