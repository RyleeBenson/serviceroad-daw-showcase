"""Credential-free packaging; strict, non-executing promotion of Pages artifacts."""
import base64
import hashlib
import json
import os
from pathlib import Path, PurePosixPath
import re
import stat
import subprocess
import sys
import zipfile

MAX_FILE = 25 * 1024 * 1024
MAX_TOTAL = 100 * 1024 * 1024
MAX_JSON = 140 * 1024 * 1024
SHA = re.compile(r"[0-9a-f]{40}")
REPO = "SelfMadeSE/ServiceRoadDAW"
ROOT = Path(__file__).resolve().parents[2]
FRONTEND_INPUTS = ("package.json", "pnpm-lock.yaml", "pnpm-workspace.yaml",
                   ".github/workflows/ci.yml", "scripts/pages/artifact.py")
FRONTEND_SOURCE_KEYS = ("source_commit", "source_tree", "web_tree", "build_inputs")
BUILD_DIAGNOSTICS = {"offline_source_suites": "not_run", "offline_browser": "not_run",
                     "sampled_audio": "not_run", "live_studio": "not_run"}


def frontend_source():
    def git(*args):
        return subprocess.check_output(["git", *args], cwd=ROOT)
    require(not git("diff", "--name-only", "HEAD").strip(), "tracked frontend checkout changed")
    # git objects also work from the trusted sparse promotion checkout.
    return {"source_commit": git("rev-parse", "HEAD").decode().strip(),
            "source_tree": git("rev-parse", "HEAD^{tree}").decode().strip(),
            "web_tree": git("rev-parse", "HEAD:apps/web").decode().strip(),
            "build_inputs": {name: hashlib.sha256(git("show", "HEAD:" + name)).hexdigest()
                             for name in FRONTEND_INPUTS}}


def built_identity(artifact_id, artifact_digest, run_id, run_attempt, source=None):
    require(type(artifact_id) is int and artifact_id > 0 and
            re.fullmatch(r"sha256:[0-9a-f]{64}", artifact_digest or "") is not None,
            "invalid built frontend artifact identity")
    require(type(run_id) is int and run_id > 0 and run_attempt == 1, "invalid frontend build run")
    source = source or frontend_source()
    return {"artifact_id": artifact_id, "artifact_digest": artifact_digest,
            "repository": REPO, "run_id": run_id, "run_attempt": run_attempt,
            "event": "workflow_dispatch", "tested_commit": source["source_commit"],
            "pull_request": None, "mode": "built-frontend", **source}


def require(condition, message):
    if not condition:
        raise ValueError(message)


def safe_path(value):
    require(isinstance(value, str) and len(value) <= 512, "invalid asset path")
    require(re.fullmatch(r"[A-Za-z0-9_./@+~-]+", value) is not None, "unsafe asset path")
    p = PurePosixPath(value)
    require(not p.is_absolute() and str(p) == value, "noncanonical asset path")
    require(all(part not in ("", ".", "..") and not part.startswith(".") for part in p.parts), "hidden or traversing asset path")
    require(value in ("index.html", "_headers", "_redirects", "_routes.json") or
            value.startswith("_app/") or value == "_worker.js/index.js", "unexpected asset or tooling")
    require(p.suffix.lower() not in (".sh", ".py", ".exe", ".wasm", ".node"), "unexpected executable tooling")
    return value


def pack(site, output, env=os.environ):
    event = json.loads(Path(env["GITHUB_EVENT_PATH"]).read_text())
    kind = env["GITHUB_EVENT_NAME"]
    commit = env["RELEASE_COMMIT"]
    require(SHA.fullmatch(commit) is not None, "invalid tested commit")
    # Reusable CPU CI also emits an artifact, but its workflow path/event are not eligible for Pages.
    pr = event.get("pull_request") if kind == "pull_request" else None
    source = pr["head"]["sha"] if pr else commit
    metadata = {"format": 1, "repository": env["GITHUB_REPOSITORY"],
                "run_id": int(env["GITHUB_RUN_ID"]), "run_attempt": int(env["GITHUB_RUN_ATTEMPT"]),
                "event": kind, "tested_commit": commit, "source_commit": source,
                "pull_request": pr["number"] if pr else None,
                "node": "22.22.0", "pnpm": "11.19.0", "wrangler": "4.145.0", "compatibility_date": "2026-10-01"}
    require(metadata["repository"] == REPO, "noncanonical repository")
    if env.get("FRONTEND_MODE") == "build-frontend":
        frontend = frontend_source()
        require(kind == "workflow_dispatch" and env.get("GITHUB_REF") == "refs/heads/main" and
                commit == frontend["source_commit"] == env.get("GITHUB_SHA") == env.get("GITHUB_WORKFLOW_SHA") and
                env.get("GITHUB_WORKFLOW_REF") == REPO + "/.github/workflows/ci.yml@refs/heads/main" and
                metadata["run_attempt"] == 1, "changed frontend requires its exact approved build")
        metadata.update({"mode": "built-frontend", "frontend_source": frontend,
                         "release_policy": "deploy-first-test-live-v1", "diagnostics": BUILD_DIAGNOSTICS})
    assets = []
    total = 0
    for p in sorted(Path(site).rglob("*")):
        require(not p.is_symlink(), "symlink in site")
        if p.is_dir():
            continue
        require(p.is_file() and not (p.stat().st_mode & 0o111), "nonregular/executable site file")
        name = safe_path(p.relative_to(site).as_posix())
        data = p.read_bytes()
        total += len(data)
        require(len(data) <= MAX_FILE and total <= MAX_TOTAL, "artifact too large")
        assets.append({"path": name, "sha256": hashlib.sha256(data).hexdigest(), "content": base64.b64encode(data).decode("ascii")})
    require({"index.html", "_routes.json", "_worker.js/index.js"}.issubset({a["path"] for a in assets}), "missing Pages output")
    metadata["files"] = assets
    Path(output).write_text(json.dumps(metadata, sort_keys=True, separators=(",", ":")))


def read_zip(path, digest):
    require(re.fullmatch(r"sha256:[0-9a-f]{64}", digest) is not None, "missing GitHub artifact digest")
    data = Path(path).read_bytes()
    require(len(data) <= MAX_JSON, "oversize archive")
    require("sha256:" + hashlib.sha256(data).hexdigest() == digest, "GitHub artifact digest mismatch")
    with zipfile.ZipFile(path) as archive:
        entries = archive.infolist()
        require(len(entries) == 1 and entries[0].filename == "pages-release.json", "unexpected archive paths")
        info = entries[0]
        mode = info.external_attr >> 16
        require(not info.is_dir() and not stat.S_ISLNK(mode) and not (mode & 0o111), "unsafe archive entry")
        require(stat.S_IFMT(mode) in (0, stat.S_IFREG), "nonregular archive entry")
        require(not (info.flag_bits & 1) and info.file_size <= MAX_JSON, "unsafe archive size/encryption")
        # Read the one allowlisted entry directly: no ZIP extract/extractall calls.
        return json.loads(archive.read(info))


def unpack(bundle, expected, output):
    for key in ("repository", "run_id", "run_attempt", "event", "tested_commit", "source_commit", "pull_request"):
        require(bundle.get(key) == expected[key], "artifact identity mismatch: " + key)
    for key, value in {"format": 1, "node": "22.22.0", "pnpm": "11.19.0", "wrangler": "4.145.0", "compatibility_date": "2026-10-01"}.items():
        require(bundle.get(key) == value, "artifact tooling mismatch")
    if expected.get("mode") == "built-frontend":
        require(bundle.get("mode") == "built-frontend" and
                bundle.get("frontend_source") == {key: expected[key] for key in FRONTEND_SOURCE_KEYS} and
                bundle.get("release_policy") == "deploy-first-test-live-v1" and
                bundle.get("diagnostics") == BUILD_DIAGNOSTICS and "frontend_only" not in bundle,
                "frontend build/source provenance mismatch")
    require(isinstance(bundle.get("files"), list) and 0 < len(bundle["files"]) < 10000, "invalid files")
    assets = {}
    total = 0
    for item in bundle["files"]:
        require(isinstance(item, dict) and set(item) == {"path", "sha256", "content"}, "unexpected file metadata")
        name = safe_path(item["path"])
        require(name not in assets, "duplicate asset path")
        require(isinstance(item["content"], str) and len(item["content"]) <= MAX_FILE * 4 // 3 + 4, "oversize asset")
        data = base64.b64decode(item["content"], validate=True)
        total += len(data)
        require(len(data) <= MAX_FILE and total <= MAX_TOTAL, "artifact too large")
        require(hashlib.sha256(data).hexdigest() == item["sha256"], "asset checksum mismatch")
        assets[name] = data
    require({"index.html", "_routes.json", "_worker.js/index.js"}.issubset(assets), "missing Pages output")
    routes = json.loads(assets["_routes.json"])
    require(routes == {"version": 1, "include": ["/control", "/control/*"], "exclude": []}, "unexpected Functions routes")
    root = Path(output)
    require(not root.exists() and not root.is_symlink(), "output must be new isolated directory")
    root.mkdir(mode=0o700)
    for name, data in assets.items():
        target = root / name
        target.parent.mkdir(parents=True, exist_ok=True)
        require(target.resolve().is_relative_to(root.resolve()), "asset escaped root")
        with target.open("xb") as stream:
            stream.write(data)
        target.chmod(0o600)


if __name__ == "__main__":
    if sys.argv[1] == "pack":
        pack(sys.argv[2], sys.argv[3])
    elif sys.argv[1] == "identity":
        require(os.environ.get("FRONTEND_MODE") == "build-frontend", "frontend build mode required")
        value = built_identity(int(os.environ["PAGES_ARTIFACT_ID"]), os.environ["PAGES_ARTIFACT_DIGEST"],
                               int(os.environ["GITHUB_RUN_ID"]), int(os.environ["GITHUB_RUN_ATTEMPT"]))
        require(value["source_commit"] == os.environ["RELEASE_COMMIT"] == os.environ["GITHUB_SHA"],
                "frontend build source drift")
        Path(sys.argv[2]).write_text(json.dumps(value, sort_keys=True) + "\n")
        with open(os.environ["GITHUB_OUTPUT"], "a") as output:
            output.write("pages_identity=" + json.dumps(value, sort_keys=True) + "\n")
    elif sys.argv[1] == "unpack":
        expected = json.loads(Path(sys.argv[3]).read_text())
        unpack(read_zip(sys.argv[2], expected["artifact_digest"]), expected, sys.argv[4])
    else:
        raise SystemExit("expected pack, identity or unpack")
