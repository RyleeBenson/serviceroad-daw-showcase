# Trusted-main release foundation

The source gate remains `Test & Build`: PR, main, recovery and migration runs keep
the unit, contract, parity, type and app build checks. The unchanged 13-fixture
offline browser suite is a separate manual diagnostic workflow, not a deployment
gate. Its failures and unexecuted cases remain unqualified. A separate
`CPU Image Qualification` job depends on it and runs only for a canonical main
push that is still current before image work begins. Image qualification now occurs
after merge. A failed image gate leaves the previous deployment in place.

`build_cpu.py` resolves each external Docker base once, substitutes its immutable
registry reference in a temporary Dockerfile, and performs one image build. Its
record includes the source commit/tree/build-context tree, workflow and script
hashes, lock hashes, base registry/config identities, platform, runtime profile,
and installed Node/pnpm/Python/OS/Python-package versions. CI runs the existing
network-disabled runtime and constrained sampled fixtures, packages/reloads that
image, and retains its actual bytes. These fixtures do not establish musical or
live-runtime acceptance.

Artifacts are `tested-cpu-image-<run>-<attempt>` (two days) and
`tested-pages-<run>-<attempt>` (seven days). The CPU manifest binds the exact Pages
artifact ID and GitHub digest. Mandatory artifact upload failures fail the gate.

All retained outputs pass `upload_budget.py` before the pinned upload action:
CPU 8 GiB, Pages 128 MiB, browser evidence 256 MiB, sampled evidence 512 MiB,
and each release receipt 50 MiB. Caps include a conservative ZIP envelope reserve;
failure evidence cannot bypass a rejected cap through `always()`. Retention remains
two days for CPU and seven days for other artifacts. The dated original proposal and superseding release-only allowance
are in [the milestone budget](../../docs/P11_FIRST_MILESTONE_BUDGET.md). Manual
browser diagnostic dispatches require a separate estimate and approval; none is
part of the remaining first-release allowance.
Missing/expired bytes block release; promotion has no replacement build path.
An authorized replacement is a new disclosed qualification, never an equivalent
rebuild inferred from a matching source tree.

Azure owner dispatch supplies the full current main `commit`, `ci_run_id`, and
`ci_run_attempt`. The last two inputs are unnecessary for `qualify-oidc` mode.
The read-only selector retains the existing owner/admin, main and pre-existing
`cpu-production` environment checks. It additionally requires the exact workflow,
repository IDs, latest successful run attempt, both complete successful jobs and
every successful step, exact unexpired artifact IDs/digests and matching manifests.
No job/step skips are accepted by this release gate; explicitly documented skips
inside the source suites remain bounded fixture limitations.

The credential-free verification job streams the original GitHub ZIPs, hard-fails
their API digest mismatch, allowlists outer paths/types/sizes, validates inner
checksums and the Docker tar/gzip/config identity, loads the image and validates
the paired precompiled Pages package. No artifact-provided release scripts run.
The deployment job repeats CPU byte validation/load before Azure login and matches
the exact verified selection hash. It rechecks live selection before push and
apply. Archive limits are 8 GiB compressed/outer and 24 GiB inner tar data;
exceeding them requires deliberate policy review rather than silent unbounded I/O.

Promotion tags/pushes the loaded qualified image once, resolves the registry digest,
pulls that immutable reference and checks its image config ID/source label.
`cpu-promotion-<release-run>-<attempt>` records source, archive hash, image ID,
registry reference, CI artifact identity and paired Pages identity separately.
The existing `qualified-cpu-runtime-...` receipt and provider/worker-drain/readiness
checks remain in place. Main Pages promotion additionally requires the retained
same-attempt CPU gate; existing same-repository PR preview rules remain intact.

No branch protection, OIDC grants, security settings, repository visibility or
provider enablement is changed. These workflow definitions do not establish that
GitHub enforces required branch checks; release has explicit owner-controlled
qualification. Nor do they establish a supported rollback, database compatibility,
authenticated serving health or the actual Studio journey. The release executor
must retain/read back the deployed CPU/Pages/GPU identities and complete those
applicable qualification steps separately.

Local verification uses synthetic archives, metadata and Docker command stubs:

```sh
python3 -m unittest discover -s scripts/release -p 'test_*.py'
python3 -m unittest discover -s infra/azure -p 'test_*.py'
python3 -m unittest discover -s scripts/pages -p 'test_*.py'
node --test scripts/test/package-tested-cpu.test.mjs
```

GitHub's [artifact API](https://docs.github.com/en/rest/actions/artifacts)
supplies the immutable artifact IDs/digests; its
[attempt jobs API](https://docs.github.com/en/rest/actions/workflow-jobs)
supplies the required job/step outcomes. Both are checked against the selected
attempt rather than inferred from an overall green run or archive-internal hash.
