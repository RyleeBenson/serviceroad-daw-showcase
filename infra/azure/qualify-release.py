"""Read-only CPU release qualification, matching the Pages owner/admin boundary."""
import json
import os
from pathlib import Path
import re
import sys
import urllib.error
import urllib.request

REPO = "SelfMadeSE/ServiceRoadDAW"
OWNER = "SelfMadeSE"
OWNER_ID = 273175456
ENVIRONMENT = "cpu-production"
API = "https://api.github.com/repos/" + REPO


def require(condition, message):
    if not condition:
        raise ValueError(message)


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def api(path):
    # Fixed read-only metadata paths; never redirect the repository token.
    require(path in ("/collaborators/" + OWNER + "/permission", "/branches/main", "/environments/" + ENVIRONMENT, "/environments/" + ENVIRONMENT + "/deployment-branch-policies?per_page=100"), "unexpected qualification request")
    req = urllib.request.Request(API + path, headers={
        "Accept": "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
        "Authorization": "Bearer " + os.environ["GH_TOKEN"],
    })
    try:
        with urllib.request.build_opener(NoRedirect).open(req, timeout=45) as response:
            require(response.status == 200, "GitHub metadata did not return 200")
            data = response.read(2 * 1024 * 1024 + 1)
            require(len(data) <= 2 * 1024 * 1024, "oversize qualification response")
            return json.loads(data)
    except urllib.error.HTTPError as error:
        raise ValueError("GitHub qualification request failed, HTTP " + str(error.code)) from None


def qualify(event, env, get=api):
    require(env.get("GITHUB_EVENT_NAME") == "workflow_dispatch", "only explicit owner dispatch may release")
    require(env.get("GITHUB_REPOSITORY") == REPO and event.get("repository", {}).get("full_name") == REPO, "foreign repository")
    sender = event.get("sender", {})
    require(sender.get("login") == OWNER and sender.get("id") == OWNER_ID, "only the verified owner may dispatch")
    require(env.get("GITHUB_ACTOR") == OWNER and env.get("GITHUB_ACTOR_ID") == str(OWNER_ID), "foreign dispatcher")
    require(env.get("GITHUB_TRIGGERING_ACTOR") == OWNER, "foreign rerun actor")
    require(env.get("GITHUB_REF") == "refs/heads/main", "dispatch workflow must run from trusted main")
    inputs = event.get("inputs", {})
    commit = inputs.get("commit", "")
    require(isinstance(commit, str) and re.fullmatch(r"[0-9a-f]{40}", commit) is not None, "full exact commit SHA required")
    require(inputs.get("mode") in ("bootstrap", "update", "qualify-oidc"), "invalid CPU deployment mode")
    permission = get("/collaborators/" + OWNER + "/permission")
    require(permission.get("permission") == "admin" and permission.get("user", {}).get("id") == OWNER_ID, "owner repository administration not verified")
    current = get("/branches/main")["commit"]["sha"]
    require(env.get("GITHUB_SHA") == current == commit, "trusted main changed or selected commit is not current main; dispatch again after review")
    environment = get("/environments/" + ENVIRONMENT)
    require(environment.get("name") == ENVIRONMENT and type(environment.get("id")) is int, "approved environment must already exist; never auto-create it by running this job")
    require(environment.get("deployment_branch_policy") == {"protected_branches": False, "custom_branch_policies": True}, "environment must enforce the approved selected-branch policy")
    policies = get("/environments/" + ENVIRONMENT + "/deployment-branch-policies?per_page=100")
    rows = policies.get("branch_policies", [])
    require(policies.get("total_count") == 1 and len(rows) == 1 and rows[0].get("name") == "main" and rows[0].get("type") == "branch", "environment must allow exactly the main branch, with no tag or wildcard policy")
    return {"repository": REPO, "commit": commit, "mode": inputs["mode"]}


if __name__ == "__main__":
    try:
        result = qualify(json.loads(Path(os.environ["GITHUB_EVENT_PATH"]).read_text()), os.environ)
        print("Qualified owner-dispatched CPU release: " + result["commit"] + " (" + result["mode"] + ")")
    except (ValueError, KeyError, TypeError, OSError):
        sys.exit("CPU release qualification failed. Verify owner/admin dispatch, exact current main, and GitHub metadata availability.")
