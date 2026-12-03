"""Offline qualification tests. No cloud credentials or network calls."""
from copy import deepcopy
import importlib.util
from pathlib import Path
import unittest

spec = importlib.util.spec_from_file_location("cpu_release", Path(__file__).with_name("qualify-release.py"))
release = importlib.util.module_from_spec(spec)
spec.loader.exec_module(release)


class QualificationTests(unittest.TestCase):
    def setUp(self):
        self.sha = "a" * 40
        self.event = {"repository": {"full_name": release.REPO},
                      "sender": {"login": release.OWNER, "id": release.OWNER_ID},
                      "inputs": {"commit": self.sha, "mode": "bootstrap"}}
        self.env = {"GITHUB_EVENT_NAME": "workflow_dispatch", "GITHUB_REPOSITORY": release.REPO,
                    "GITHUB_ACTOR": release.OWNER, "GITHUB_ACTOR_ID": str(release.OWNER_ID),
                    "GITHUB_TRIGGERING_ACTOR": release.OWNER, "GITHUB_REF": "refs/heads/main", "GITHUB_SHA": self.sha}
        self.responses = {"/collaborators/SelfMadeSE/permission": {"permission": "admin", "user": {"id": release.OWNER_ID}},
                          "/branches/main": {"commit": {"sha": self.sha}},
                          "/environments/cpu-production": {"name":"cpu-production","id":1,"deployment_branch_policy":{"protected_branches":False,"custom_branch_policies":True}},
                          "/environments/cpu-production/deployment-branch-policies?per_page=100": {"total_count":1,"branch_policies":[{"name":"main","type":"branch"}]}}

    def qualify(self):
        return release.qualify(self.event, self.env, lambda path: deepcopy(self.responses[path]))

    def test_approved_bootstrap_and_update(self):
        for mode in ("bootstrap", "update", "qualify-oidc"):
            self.event["inputs"]["mode"] = mode
            self.assertEqual(self.qualify(), {"repository": release.REPO, "commit": self.sha, "mode": mode})

    def test_only_manual_dispatch(self):
        for event in ("push", "pull_request", "workflow_run", "", "pull_request_target"):
            with self.subTest(event=event):
                self.env["GITHUB_EVENT_NAME"] = event
                with self.assertRaises(ValueError):
                    self.qualify()

    def test_exact_repository(self):
        for target in (self.env, self.event["repository"]):
            key = "GITHUB_REPOSITORY" if target is self.env else "full_name"
            for foreign in ("SelfMadeSE/service-road", "someone/ServiceRoadDAW", ""):
                with self.subTest(key=key, foreign=foreign):
                    target[key] = foreign
                    with self.assertRaises(ValueError):
                        self.qualify()
            target[key] = release.REPO

    def test_owner_id_sender_and_rerun_actor(self):
        changes = [(self.env, "GITHUB_ACTOR", "other"), (self.env, "GITHUB_ACTOR_ID", "1"),
                   (self.env, "GITHUB_TRIGGERING_ACTOR", "other"),
                   (self.event["sender"], "login", "other"), (self.event["sender"], "id", 1)]
        for target, key, value in changes:
            with self.subTest(key=key):
                old = target[key]
                target[key] = value
                with self.assertRaises(ValueError):
                    self.qualify()
                target[key] = old

    def test_exact_main_workflow(self):
        for ref in ("refs/heads/review/service-road-consolidation", "refs/tags/main", ""):
            with self.subTest(ref=ref):
                self.env["GITHUB_REF"] = ref
                with self.assertRaises(ValueError):
                    self.qualify()

    def test_full_sha_and_explicit_mode(self):
        for sha in ("a" * 39, "A" * 40, "main", "", None):
            with self.subTest(sha=sha):
                self.event["inputs"]["commit"] = sha
                with self.assertRaises(ValueError):
                    self.qualify()
        self.event["inputs"]["commit"] = self.sha
        for mode in ("", None, "upsert", "Bootstrap"):
            with self.subTest(mode=mode):
                self.event["inputs"]["mode"] = mode
                with self.assertRaises(ValueError):
                    self.qualify()

    def test_live_admin_permission_and_identity(self):
        for permission in ({"permission": "write", "user": {"id": release.OWNER_ID}},
                           {"permission": "admin", "user": {"id": 1}}, {}):
            with self.subTest(permission=permission):
                self.responses["/collaborators/SelfMadeSE/permission"] = permission
                with self.assertRaises(ValueError):
                    self.qualify()

    def test_current_selected_and_workflow_sha(self):
        for target, key in ((self.event["inputs"], "commit"), (self.env, "GITHUB_SHA")):
            with self.subTest(key=key):
                target[key] = "b" * 40
                with self.assertRaises(ValueError):
                    self.qualify()
                target[key] = self.sha

    def test_requalification_rejects_main_or_permission_change(self):
        self.qualify()
        self.responses["/branches/main"]["commit"]["sha"] = "b" * 40
        with self.assertRaises(ValueError):
            self.qualify()
        self.responses["/branches/main"]["commit"]["sha"] = self.sha
        self.responses["/collaborators/SelfMadeSE/permission"]["permission"] = "write"
        with self.assertRaises(ValueError):
            self.qualify()

    def test_preexisting_environment_and_exact_main_branch_policy(self):
        changes = [("/environments/cpu-production", {}),
                   ("/environments/cpu-production", {"name":"cpu-production","id":1,"deployment_branch_policy":None}),
                   ("/environments/cpu-production/deployment-branch-policies?per_page=100", {"total_count":1,"branch_policies":[{"name":"main","type":"tag"}]}),
                   ("/environments/cpu-production/deployment-branch-policies?per_page=100", {"total_count":1,"branch_policies":[{"name":"*","type":"branch"}]}),
                   ("/environments/cpu-production/deployment-branch-policies?per_page=100", {"total_count":2,"branch_policies":[{"name":"main","type":"branch"}]})]
        for path, value in changes:
            with self.subTest(path=path, value=value):
                old=self.responses[path];self.responses[path]=value
                with self.assertRaises(ValueError):self.qualify()
                self.responses[path]=old

    def test_fail_closed_metadata_and_destination(self):
        with self.assertRaises(ValueError):
            release.qualify(self.event, self.env, lambda path: {})
        self.responses["/branches/main"] = {}
        with self.assertRaises(KeyError):
            self.qualify()
        with self.assertRaises(ValueError):
            release.api("/actions/runs/1")
        self.assertIsNone(release.NoRedirect().redirect_request(None, None, 302, "Found", {}, "https://elsewhere.invalid"))


if __name__ == "__main__":
    unittest.main()
