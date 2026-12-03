"""Read-only GitHub release qualification. Never execute artifact/app code."""
import hashlib
from datetime import datetime, timezone
import json
import os
from pathlib import Path
import re
import sys
import urllib.error
import urllib.request

REPO = "SelfMadeSE/ServiceRoadDAW"
API = "https://api.github.com/repos/" + REPO


def require(condition, message):
    if not condition:
        raise ValueError(message)


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def request(url, *, token=False, limit=2 * 1024 * 1024):
    require(url.startswith(API + "/") if token else url.startswith("https://"), "unexpected request destination")
    headers = {"Accept": "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28"}
    if token:
        headers["Authorization"] = "Bearer " + os.environ["GH_TOKEN"]
    req = urllib.request.Request(url, headers=headers)
    try:
        with urllib.request.build_opener(NoRedirect).open(req, timeout=45) as response:
            data = response.read(limit + 1)
            require(len(data) <= limit, "oversize response")
            return response.status, response.headers, data
    except urllib.error.HTTPError as error:
        if error.code in (301, 302, 303, 307, 308):
            return error.code, error.headers, b""
        raise RuntimeError("GitHub qualification request failed, HTTP " + str(error.code)) from None


def api(path):
    status, _, data = request(API + path, token=True)
    require(status == 200, "GitHub metadata did not return 200")
    return json.loads(data)


def qualify_build_jobs(run, get=api):
    """Require one successful frontend mode and the successful paired CPU package."""
    run_id, attempt = run['id'], run['run_attempt']
    jobs = get(f'/actions/runs/{run_id}/attempts/{attempt}/jobs?per_page=100')
    rows = jobs.get('jobs', [])
    names = [row.get('name') for row in rows]
    retained, built, cpu = 'Retained Frontend Identity', 'Frontend Build & Package', 'CPU Image Package'
    require(jobs.get('total_count') == len(rows) == 3 and
            sorted(names) == sorted((retained, built, cpu)), 'partial or unexpected changed-component jobs')
    by_name = {row['name']: row for row in rows}
    mode = 'built-frontend' if by_name[built].get('conclusion') == 'success' else 'retained-frontend-unchanged'
    selected, unselected = (built, retained) if mode == 'built-frontend' else (retained, built)
    for job in rows:
        require(job.get('run_id') == run_id and job.get('run_attempt') == attempt and
                job.get('head_sha') == run['head_sha'] and job.get('status') == 'completed',
                'job identity differs from the exact build attempt')
        if job['name'] == unselected:
            require(job.get('conclusion') == 'skipped' and not job.get('steps'),
                    'unselected frontend mode must be skipped, never executed or failed')
        else:
            # The job conclusion is authoritative. GitHub's step list is unreliable: it can be
            # empty or leave post-run cleanup steps "pending" after a successful job.
            require(job['name'] in (selected, cpu) and job.get('conclusion') == 'success' and
                    not any(step.get('conclusion') in ('failure', 'cancelled', 'timed_out')
                            for step in job.get('steps') or []), 'incomplete required build/package job')
    return mode


def qualify_main_image(run, artifact_rows, get=api, *, reused_frontend=False):
    """Production Pages must come from the same successful retained CPU qualification."""
    run_id, attempt = run['id'], run['run_attempt']
    if run['event'] == 'workflow_dispatch':
        require(qualify_build_jobs(run, get) == ('retained-frontend-unchanged' if reused_frontend else 'built-frontend'),
                'Pages promotion must match the qualified frontend mode')
    else:
        jobs = get(f'/actions/runs/{run_id}/attempts/{attempt}/jobs?per_page=100')
        require(jobs.get('total_count') == len(jobs.get('jobs', [])) == 2, 'incomplete main release gates')
        require(sorted(j['name'] for j in jobs['jobs']) == ['CPU Image Qualification', 'Test & Build'], 'missing main image/source gate')
        for job in jobs['jobs']:
            require(job.get('run_id') == run_id and job.get('run_attempt') == attempt and job.get('head_sha') == run['head_sha'] and
                    job.get('status') == 'completed' and job.get('conclusion') == 'success', 'unsuccessful exact main gate')
            require(job.get('steps') and all(s.get('status') == 'completed' and s.get('conclusion') == 'success' for s in job['steps']),
                    'incomplete/skipped main qualification')
    matches = [a for a in artifact_rows if a['name'] == f'tested-cpu-image-{run_id}-{attempt}']
    require(len(matches) == 1, 'missing/ambiguous paired CPU artifact')
    item = matches[0]
    require(item.get('expired') is False and datetime.fromisoformat(item['expires_at'].replace('Z', '+00:00')) > datetime.now(timezone.utc),
            'expired paired CPU artifact')
    require(re.fullmatch(r'sha256:[0-9a-f]{64}', item.get('digest') or '') is not None, 'missing CPU artifact digest')
    binding = item.get('workflow_run', {})
    require(type(run['repository'].get('id')) is int and run['repository']['id'] > 0 and
            run['repository']['id'] == run['head_repository'].get('id') and
            binding.get('repository_id') == binding.get('head_repository_id') == run['repository']['id'] and
            binding.get('id') == run_id and binding.get('head_sha') == run['head_sha'] and binding.get('head_branch') == 'main',
            'paired CPU run/repository identity mismatch')
    return {'cpu_artifact_id': item['id'], 'cpu_artifact_digest': item['digest']}


# This repair changes only promotion plumbing, never either built component.
PROMOTION_BASE = 'd4e1b88151c0df905d8120b7bd6c2709686672ad'
PROMOTION_BASE_TREE = 'f75f1a10745b17ebe31fcefe91561d8ba02d56d4'
PROMOTION_CI = 37965810117
PROMOTION_CPU = {'cpu_artifact_id': 11633606701,
                 'cpu_artifact_digest': 'sha256:09c1bd8a57d04d584ee11ca3259aea41fe436713f1262d6257b5a0d117722689'}
PROMOTION_PATHS = {'.github/workflows/deploy-pages.yml', 'scripts/pages/release.py'}


def promotion_only_advancement(run, current, env, get):
    require(run['id'] == PROMOTION_CI and run['run_attempt'] == 1 and run['head_sha'] == PROMOTION_BASE and
            env.get('GITHUB_SHA') == env.get('GITHUB_WORKFLOW_SHA') == current and
            env.get('GITHUB_WORKFLOW_REF') == REPO + '/.github/workflows/deploy-pages.yml@refs/heads/main',
            'Only the fixed successful CPU release may survive this promotion-only repair')
    commit = get('/git/commits/' + current)
    require(commit.get('sha') == current and
            [p.get('sha') for p in commit.get('parents', [])] == [PROMOTION_BASE],
            'Promotion repair must directly follow the exact deployed CPU source')
    base = get('/git/commits/' + PROMOTION_BASE)
    require(base.get('sha') == PROMOTION_BASE and base.get('tree', {}).get('sha') == PROMOTION_BASE_TREE,
            'Original CPU source tree differs')
    comparison = get('/compare/' + PROMOTION_BASE + '...' + current)
    files = comparison.get('files', [])
    require(comparison.get('status') == 'ahead' and comparison.get('ahead_by') == 1 and
            comparison.get('behind_by') == 0 and comparison.get('total_commits') == 1 and
            comparison.get('base_commit', {}).get('sha') == PROMOTION_BASE and
            comparison.get('merge_base_commit', {}).get('sha') == PROMOTION_BASE and
            len(files) == 2 and {f.get('filename') for f in files} == PROMOTION_PATHS and
            all(f.get('status') == 'modified' and 'previous_filename' not in f for f in files),
            'Promotion repair changed component source or effective build inputs')
    return {'workflow_commit': current, 'component_source_commit': PROMOTION_BASE,
            'component_source_tree': PROMOTION_BASE_TREE, 'changed_paths': sorted(PROMOTION_PATHS)}


def retained_backend_deployment(frontend, partner, env, get):
    from frontend_release import artifact_metadata, receipt
    require(partner == PROMOTION_CPU, 'Pinned successful CPU artifact differs')
    run_id = 37967093379
    run = get('/actions/runs/' + str(run_id))
    require(run.get('id') == run_id and run.get('run_attempt') == 1 and
            run.get('status') == 'completed' and run.get('conclusion') == 'success' and
            run.get('head_sha') == PROMOTION_BASE and run.get('head_branch') == 'main' and
            run.get('event') == 'workflow_dispatch' and run.get('path') == '.github/workflows/deploy-azure.yml' and
            run.get('name') == 'Deploy CPU Control Plane to Azure' and run.get('workflow_id') == 372733828,
            'Fixed successful Azure deployment differs')
    for key in ('repository', 'head_repository'):
        require(run.get(key, {}).get('full_name') == REPO and run[key].get('id') == int(env['GITHUB_REPOSITORY_ID']),
                'Foreign Azure deployment repository')
    for key in ('actor', 'triggering_actor'):
        require(run.get(key, {}).get('login') == 'SelfMadeSE' and run[key].get('id') == 273175456,
                'Unverified Azure deployment owner')
    latest = get('/actions/workflows/deploy-azure.yml/runs?branch=main&per_page=1').get('workflow_runs', [])
    require(len(latest) == 1 and latest[0].get('id') == run_id,
            'Newer Azure operation requires backend-state reconciliation')
    records = {}
    for prefix, filename, artifact_id, digest in (
        ('qualified-cpu-runtime', 'cpu-runtime.json', 11634735779,
         'sha256:299a1211159fb554e9195d744bf00013b84792a63a9ec395c83ef026d51554d1'),
        ('cpu-promotion', 'cpu-promotion.json', 11634830547,
         'sha256:075e6b9b5e3b2d2910e3e107a459b0d08b791150d296e86bfd0e1498dceb9e98')):
        identity = artifact_metadata(run_id, 1, PROMOTION_BASE, f'{prefix}-{run_id}-1', 2 * 1024**2)
        require(identity['artifact_id'] == artifact_id and identity['artifact_digest'] == digest,
                'Pinned Azure receipt differs')
        records[prefix] = receipt(identity, filename)
    runtime, promotion = records['qualified-cpu-runtime'], records['cpu-promotion']
    require(runtime.get('schemaVersion') == 1 and runtime.get('armQualified') is True and
            runtime.get('repository') == REPO and runtime.get('sourceCommit') == PROMOTION_BASE and
            runtime.get('githubRunId') == run_id and runtime.get('githubRunAttempt') == 1 and
            runtime.get('readyRevision') == 'ca-serviceroad-control-api--0000045',
            'Retained Azure runtime receipt differs')
    selected = promotion.get('selection', {})
    require(promotion.get('format') == 1 and selected.get('run_id') == PROMOTION_CI and
            selected.get('run_attempt') == 1 and selected.get('artifact_id') == PROMOTION_CPU['cpu_artifact_id'] and
            selected.get('artifact_digest') == PROMOTION_CPU['cpu_artifact_digest'] and
            promotion.get('source') == selected.get('source') and
            selected.get('source', {}).get('commit') == PROMOTION_BASE and
            selected['source'].get('tree') == PROMOTION_BASE_TREE and
            promotion.get('pages') == selected.get('pages') == frontend and
            promotion.get('image_id') == 'sha256:b09f734558b7c0882724bc0c41ec30fb13ffab97c79437e3dd51cb9127182ce9',
            'Live backend receipt is not paired with these exact CPU and frontend artifacts')
    return {'run_id': run_id, 'run_attempt': 1, 'source_commit': PROMOTION_BASE,
            'ready_revision': runtime['readyRevision'], 'registry_reference': promotion['registry_reference'],
            'image_id': promotion['image_id'], 'runtime_artifact_id': 11634735779,
            'promotion_artifact_id': 11634830547,
            'evidence_scope': 'Pinned successful Azure deployment receipts; no backend rebuild, redeployment or fresh ARM readback'}


def qualify(event, env, get=api):
    sender = event.get("sender", {})
    require(sender.get("login") == "SelfMadeSE" and sender.get("id") == 273175456, "only the verified owner may dispatch")
    require(env.get("GITHUB_ACTOR") == "SelfMadeSE" and env.get("GITHUB_TRIGGERING_ACTOR") == "SelfMadeSE", "foreign dispatcher or rerun actor")
    require(env.get("GITHUB_REF") == "refs/heads/main", "dispatch workflow must run from trusted main")
    permission = get("/collaborators/SelfMadeSE/permission")
    require(permission.get("permission") == "admin" and permission.get("user", {}).get("id") == 273175456, "owner repository administration not verified")
    inputs = event["inputs"]
    require(re.fullmatch(r"[1-9][0-9]*", inputs["ci_run_id"]) is not None and re.fullmatch(r"[1-9][0-9]*", inputs["ci_run_attempt"]) is not None, "invalid CI run identity")
    for key in ("tested_commit", "source_commit"):
        require(re.fullmatch(r"[0-9a-f]{40}", inputs[key]) is not None, "full exact commit SHA required")
    run = get("/actions/runs/" + inputs["ci_run_id"])
    require(run.get('id') == int(inputs['ci_run_id']), 'CI run identity mismatch')
    require(run["run_attempt"] == int(inputs["ci_run_attempt"]), "superseded CI attempt")
    require(run["status"] == "completed" and run["conclusion"] == "success", "CI not successful")
    require(run["repository"]["full_name"] == REPO and run["head_repository"]["full_name"] == REPO, "foreign run/repository")
    build_only = run["event"] == "workflow_dispatch"
    workflow_name = "CI Backend Build & Package" if build_only else "CI Test & Build"
    require(run["path"] == ".github/workflows/ci.yml" and run["name"] == workflow_name, "wrong CI workflow")
    workflow = get('/actions/workflows/ci.yml')
    require(type(workflow.get('id')) is int and workflow['id'] > 0 and run.get('workflow_id') == workflow['id'] and
            workflow.get('path') == run['path'] and workflow.get('name') == run['name'], 'untrusted CI workflow identity')
    require(re.fullmatch(r"[0-9a-f]{40}", run["head_sha"]) is not None, "invalid CI SHA")
    repository = get("/branches/main")
    advancement = None
    if build_only:
        require(env.get("GITHUB_EVENT_NAME") == "workflow_dispatch" and run["run_attempt"] == 1,
                "only the first owner-approved build attempt qualifies")
        for key in ("actor", "triggering_actor"):
            require(run.get(key, {}).get("login") == "SelfMadeSE" and run[key].get("id") == 273175456,
                    "unverified build dispatcher")
        require(run["head_branch"] == "main", "not a main build")
        if repository["commit"]["sha"] != run["head_sha"]:
            advancement = promotion_only_advancement(run, repository["commit"]["sha"], env, get)
        lane, branch, pr_number, tested = "PRODUCTION", "main", None, run["head_sha"]
    elif run["event"] == "push":
        require(run["head_branch"] == "main" and repository["commit"]["sha"] == run["head_sha"], "not current main")
        lane, branch, pr_number, tested = "PRODUCTION", "main", None, run["head_sha"]
    elif run["event"] == "pull_request":
        require(len(run["pull_requests"]) == 1, "expected exactly one PR")
        pr = get("/pulls/" + str(int(run["pull_requests"][0]["number"])))
        require(pr["state"] == "open" and not pr["draft"], "PR closed or draft")
        require(pr["base"]["repo"]["full_name"] == REPO and pr["base"]["ref"] == "main", "wrong PR base")
        require(pr["head"]["repo"]["full_name"] == REPO and pr["head"]["sha"] == run["head_sha"], "fork or superseded PR")
        require(pr["head"]["ref"] == run["head_branch"] and pr["head"]["ref"] != "main", "PR branch mismatch")
        require(pr["mergeable"] is True and re.fullmatch(r"[0-9a-f]{40}", pr.get("merge_commit_sha") or "") is not None, "unverified PR merge SHA")
        lane, branch, pr_number, tested = "PREVIEW", "pr-" + str(pr["number"]), pr["number"], pr["merge_commit_sha"]
    else:
        raise ValueError("only owner-dispatched current-main builds or qualified legacy CI are eligible")
    for gate in ("DEPLOY_ENABLED", "ACCESS_VERIFIED", "RUNTIME_VERIFIED"):
        require(env.get("PAGES_" + lane + "_" + gate) == "true", "Pages " + lane.lower() + " gate disabled: " + gate)
    require(env.get("GITHUB_SHA") == repository["commit"]["sha"], "trusted workflow main changed; dispatch again after review")
    reused = None
    if build_only and qualify_build_jobs(run, get) == 'retained-frontend-unchanged':
        from retained_frontend import select as select_retained_frontend
        reused = select_retained_frontend()
        require(reused.get('mode') == 'reused-built-frontend' and
                reused['source_commit'] != run['head_sha'],
                'Only the fixed successful, not-yet-deployed frontend package qualifies for reuse')
        tested = reused['tested_commit']
    require(inputs["source_commit"] == run["head_sha"] and inputs["tested_commit"] == tested, "owner-approved SHA does not match live CI/PR identity")
    artifacts = get("/actions/runs/" + str(run["id"]) + "/artifacts?per_page=100")
    require(artifacts.get('total_count') == len(artifacts.get('artifacts', [])) <= 100, 'partial artifact metadata')
    partner = qualify_main_image(run, artifacts['artifacts'], get, reused_frontend=reused is not None) if lane == 'PRODUCTION' else {}
    require(advancement is None or reused is not None, 'Promotion-only repair requires the fixed reused frontend')
    preserved = {}
    if advancement is not None:
        preserved = {'promotion_only_advancement': advancement,
                     'retained_backend_deployment': retained_backend_deployment(reused, partner, env, get)}
    if reused is not None:
        # Keep the package's true original source/run. The repaired CPU identity
        # is separate; the existing unpacker verifies original build provenance.
        return {**reused, 'mode': 'built-frontend', 'release_mode': 'reused-built-frontend',
                'branch': branch, 'paired_cpu': {'run_id': run['id'], 'run_attempt': run['run_attempt'],
                                                'source_commit': run['head_sha'], **partner}, **partner, **preserved}
    expected_name = "tested-pages-" + str(run["id"]) + "-" + str(run["run_attempt"])
    matches = [a for a in artifacts["artifacts"] if a["name"] == expected_name and not a["expired"]]
    require(len(matches) == 1, "missing/ambiguous tested Pages artifact")
    artifact = matches[0]
    require(re.fullmatch(r"sha256:[0-9a-f]{64}", artifact.get("digest") or "") is not None, "missing GitHub artifact digest")
    require(type(artifact.get('id')) is int and artifact['id'] > 0 and
            artifact.get('expired') is False and datetime.fromisoformat(artifact['expires_at'].replace('Z', '+00:00')) > datetime.now(timezone.utc),
            'invalid or expired Pages artifact')
    binding = artifact.get('workflow_run', {})
    require(type(run['repository'].get('id')) is int and run['repository']['id'] > 0 and
            run['repository']['id'] == run['head_repository'].get('id') and
            binding.get('repository_id') == binding.get('head_repository_id') == run['repository']['id'] and
            binding.get('id') == run['id'] and binding.get('head_sha') == run['head_sha'] and binding.get('head_branch') == run['head_branch'],
            'Pages artifact run/repository identity mismatch')
    frontend = {}
    if build_only:
        from artifact import built_identity
        frontend = built_identity(artifact["id"], artifact["digest"], run["id"], run["run_attempt"])
        require(frontend["source_commit"] == tested, "frontend trusted-source identity differs")
    return {**frontend, "repository": REPO, "run_id": run["id"], "run_attempt": run["run_attempt"], "event": run["event"],
            "source_commit": run["head_sha"], "tested_commit": tested, "pull_request": pr_number,
            "branch": branch, "artifact_id": artifact["id"], "artifact_digest": artifact["digest"], **partner}


def download(selection, output):
    status, headers, _ = request(API + "/actions/artifacts/" + str(selection["artifact_id"]) + "/zip", token=True)
    require(status == 302, "expected artifact download redirect")
    # Never send the repository token to the signed blob destination, or log that URL.
    status, _, data = request(headers["Location"], limit=140 * 1024 * 1024)
    require(status == 200, "artifact download failed")
    require("sha256:" + hashlib.sha256(data).hexdigest() == selection["artifact_digest"], "download digest mismatch")
    Path(output).write_bytes(data)


if __name__ == "__main__":
    if sys.argv[1] == "select":
        result = qualify(json.loads(Path(os.environ["GITHUB_EVENT_PATH"]).read_text()), os.environ)
        Path(sys.argv[2]).write_text(json.dumps(result, sort_keys=True))
        if os.environ.get("GITHUB_OUTPUT"):
            with open(os.environ["GITHUB_OUTPUT"], "a") as output:
                for key in ("branch", "tested_commit"):
                    output.write(key + "=" + result[key] + "\n")
    elif sys.argv[1] == "download":
        download(json.loads(Path(sys.argv[2]).read_text()), sys.argv[3])
    else:
        raise SystemExit("expected select or download")
