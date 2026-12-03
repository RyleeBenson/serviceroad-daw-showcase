# CPU workstation production gates

Status: local source proposal, not a deployment or data-plane acceptance receipt.
No roles, identities, credentials, resources, network rules, SQL rows/migrations,
Access applications, DNS records, Pages configuration or GPU workloads were changed
by preparing this patch. The original renderer digest and owner /32 stay unchanged.

## Isolated infrastructure boundary

The single target is target.v1.json. Follow bootstrap/README.md: first approve only
new dedicated resource creation, then separately approve verified network/IAM/data
changes, then first app creation and ordinary releases. No shared GPU environment,
registry or pull identity is reused. No live gates or OIDC subject are guessed.

## Required verified configuration

- `CONTROL_RUNTIME_MODE=production` and `NODE_ENV=production` explicitly select the
  authenticated boundary. Development remains loopback-only; the worker notify
  listener remains loopback-only in both modes. All API routes, including health
  and asset content, require valid owner Access authentication in production.
- `CONTROL_PUBLIC_ORIGIN`: exact verified HTTPS workstation origin, without path.
- `CONTROL_ACCESS_ISSUER`: existing verified Access team HTTPS origin.
- `CONTROL_ACCESS_AUDIENCE`: existing application's actual JWT audience, not its
  application UUID or a guessed hostname.
- `CONTROL_ACCESS_ALLOWED_EMAILS`: verified exact owner identities, comma-separated,
  no wildcard. The backend verifies RS256 signature with the configured issuer's
  JWKS, issuer, audience, exp, iat/nbf, subject and signed email. Untrusted identity
  headers alone do not authenticate. Valid authorized JWT direct calls remain
  valid; missing/forged direct Azure calls fail. Mutations also require exact Origin.
- `CONTROL_AZURE_CLIENT_ID` plus deployment-only
  `CONTROL_AZURE_IDENTITY_RESOURCE_ID`: an approved application user-assigned
  identity. Do not infer this from `id-serviceroad-music-pull`; only its AcrPull grant
  was observed. The manifest attaches the pull and application identities separately.
- `CONTROL_COPRODUCER_DEPLOYMENT_RESOURCE_ID`: verified ARM deployment resource ID,
  matching `CONTROL_COPRODUCER_DEPLOYMENT`, the configured inference endpoint, and
  the pinned approved account/subscription/resource group. Mismatches are rejected
  before token acquisition. Production verifies model identity via
  managed-identity ARM GET rather than requiring a workstation Azure CLI login.
- Pages bindings `CONTROL_API_ORIGIN` (actual exact HTTPS Azure app origin) and
  `CONTROL_PUBLIC_ORIGIN` must be configured after the actual CPU app exists.
  Preview and pages.dev hosts are not automatically authorized API origins.

## Permissions and network: review and approve separately

No grant commands are included in the release workflow. Verify the approved
identity has only required permissions, and obtain approval before new or expanded
persistent access:

1. Registry pull uses only the new CPU pull identity and dedicated CPU Basic ACR
   in target.v1.json. Do not attach id-serviceroad-music-pull or grant CPU release
   access to the shared GPU registry. Bootstrap creates no grants. See
   bootstrap/README.md and permission-plan.v1.json for exact staged approvals.
2. Blob: private service-road-assets blob read/write only, plus a separate delete-only
   grant constrained to assets/* for the existing orphan cleanup paths. No receipt
   deletion, account keys or container-wide Data Contributor grant. Validate the
   condition and inherited grants; cleanup can be irreversible. See the exact plan.
   ARM Reader/AcrPull is not Blob data authorization.
3. SQL: an Entra database principal for the intended identity and bounded permissions
   on the application schema. Separate runtime privileges from migration DDL
   privileges. Verify identity auth, server firewall and actual TCP1433 connectivity.
   Repository migrations must be reviewed and applied explicitly before enablement;
   workflow does not run them automatically or claim they are current.
4. Foundry: verify data-plane inference authorization for the intended deployment and
   a scoped `Microsoft.CognitiveServices/accounts/deployments/read` ARM permission
   for model verification. No account-wide Contributor grant is assumed necessary.
5. CPU-to-renderer: establish an explicitly approved narrow network/authentication
   path. The observed renderer allows only the owner's /32, so this path is currently
   unproved. Do not broaden that rule, change renderer identity/image/profile, or
   request `/health`, `/v1/models` or inference merely to test this patch.
6. Pages custom hostname, Access policies, preview protection, DNS, and public Azure
   ingress must be reviewed. Existing Access application settings were not verified
   by this patch; historical README IDs are not deployment authority.

## Worker availability and cost approval

The target remains one Consumption CPU Container App with API and worker sidecars
(1 CPU/2Gi each), localhost notify port8788 and only API8787 ingress. It is not the
unused dedicated E8 profile and never replaces the T4 renderer.

**Recovery assumption:** this API is the sole production enqueue writer and failed
API/worker processes eventually restart under the min-one deployment. A committed
enqueue followed by permanent API disappearance cannot be detected by an otherwise
idle worker without another wake source. No exactly-once delivery or scale-to-zero
reliability is claimed. Another enqueue writer needs its own explicit wake contract.

The API schedules a checked localhost notification after a queue persistence attempt
(including an uncertain COMMIT acknowledgment), before readback, and at startup.
Failed/time-out/non-202/malformed acknowledgements remain pending and retry with
capped exponential delay while that API process lives. Health exposes pending/retrying
wake delivery, enqueue responses retain queued status, and failures are logged. An ACK
means a worker pump was scheduled, not that inference began or succeeded. A worker
restart scans SQL when dispatch is enabled. SQL errors/lease contention keep recovery
retries active; an uncertain claim COMMIT forces fenced lease reacquisition before
another empty scan; only a successful empty scan and released fenced lease enter idle.
Notifications arriving during idle lease release trigger another scan. There is no
15-second idle SQL poll. Active work still renews its SQL lease, and ambiguous expired
renderer attempts become outcome_unknown rather than automatically resubmitting.

CONTROL_PROVIDER_DISPATCH_ENABLED accepts only exact true/false. Omitted production
settings disable dispatch; malformed settings fail startup. Development retains its
previous enabled default unless explicitly disabled. When disabled, new provider
admissions and direct queue writes are rejected before enqueue, existing worker queue
rows/leases are not claimed or reconciled, and Foundry/renderer calls are denied at
call boundaries. API/worker health is SQL/provider-free. Reads, ordinary local edits
and authenticated zero-call saved-response recovery remain available. A configuration
change affects the new process only: an enabled old revision must be drained/disabled
before replacement. Enabling is a separate approved queue/network/spend decision.

The existing SQL pool closes after five idle seconds only when no database operation
or transaction remains active; token refresh and failed-connect recovery keep that
guard. UI status requests must also stop when no work is pending. Offline mocks and
process tests cover fault handling, not an observed Azure auto-pause result; verify
actual SQL Paused through ARM/metrics without sending a SQL query that wakes it.

minReplicas 1 / maxReplicas 1 remains deliberate because there is no external durable
scale-from-zero trigger. CPU still incurs recurring cost. Active work, pending SQL
recovery and deliberate user reads can keep SQL online; the observed free allowance
was exhausted with overage billing enabled. Require explicit budget approval
(CONTROL_CPU_COST_APPROVED=true). No billing/resource/network change was applied.
See services/control-plane/docs/ON_DEMAND_WORKER.md for the precise wake contract.

## Release/bootstrap procedure

The October 7 trusted-main foundation below supersedes the earlier reusable-CI
release procedure. It is source and local-fixture verified; it does not itself
record a new image build or deployment. See the complete
[artifact and qualification contract](../../scripts/release/README.md).

1. Review and merge the source. PRs retain parity, all web/control tests, contract
   tests, typecheck, web build and offline browser checks in `Test & Build`.
   Only a current canonical main push runs the dependent `CPU Image Qualification`
   job: one CPU build with resolved immutable base references, runtime/sampled
   checks, archive/reload and mandatory exact-byte retention. This deliberately
   shifts image qualification after merge. A failed image gate never deploys.
2. Use explicit owner/admin `workflow_dispatch` from current trusted `main`; pushes
   never deploy. The workflow verifies owner `SelfMadeSE` (immutable user ID
   `273175456`), the rerun actor and current repository administrator permission,
   and requires the selected SHA and workflow SHA to equal current main. It repeats
   qualification against the selected successful current-main CI run and attempt
   before Azure authentication and immediately before image promotion and apply.
   The current private-repository plan has no required-reviewer guarantee. Retain
   `cpu-production` as the future OIDC environment boundary and verify any supported
   branch restrictions, but do not treat its YAML name as an approval. Verify actual
   repository OIDC subject settings before approving Azure federated trust; GitHub
   repositories using immutable subjects include owner/repository IDs. Do not guess
   the legacy subject or silently switch to branch-scoped trust. Identity creation,
   persistent grants, credentials, cost and networking need their own approvals.
   All release gates remain disabled until their evidence is verified. Action
   revisions are commit-pinned.
3. Prepare CPU identity/data/network/Access gates and explicit SQL migration acceptance;
   only after review set `CONTROL_CPU_BOOTSTRAP_GATES_VERIFIED=true`. This does not
   certify provider/GPU connectivity. Provider dispatch defaults to `false`; enabling
   it later requires both `CONTROL_PROVIDER_DISPATCH_ENABLED=true` and separately
   reviewed `CONTROL_PROVIDER_GATES_VERIFIED=true` (identity, network, queue review,
   and bounded inference spend). Review the rendered manifest; its required
   placeholders intentionally cannot deploy as-is.
4. For the first, currently unobserved CPU app, use manual release with `mode=bootstrap`
   and full reviewed main commit SHA. Bootstrap rejects enabled provider dispatch.
   The update path refuses a missing app. Both paths additionally require exact
   `ci_run_id` and `ci_run_attempt` inputs; neither reruns CI or rebuilds. The
   credential-free verifier requires both successful source/image jobs, the exact
   unexpired CPU and Pages artifact identities, matching source/workflow/build
   manifests, raw GitHub ZIP digest checks, safe archive integrity and Docker
   config/image identity. The deployment runner repeats CPU validation and load
   before Azure login. It pushes the loaded qualified image once, pulls the
   immutable registry reference, verifies the config/source linkage and records
   `cpu-promotion-<run>-<attempt>` separately from the runtime receipt. Only the
   resolved registry digest is applied. No `latest` or artifact-provided scripts.
   Release installs Azure CLI `2.90.0` in an isolated virtual environment and disables
   extension auto-installation; no Container Apps extension is used. Read-only core
   Container Apps commands and the exact-resource ARM PUT/PATCH use API `2025-07-01`.
   Direct apply preserves identitySettings without granting CLI secret-list or
   automatic provider-registration permissions; PATCH cannot create a missing app.
   The ACR-pull identity has lifecycle `None`; only the isolated runtime identity
   has lifecycle `Main`. Deployment readback verifies these settings and the exact
   provider-dispatch flag in both containers, not just their image digests.
5. Use GitHub Actions → Pages Direct Upload as the sole web delivery owner. The
   existing `serviceroad-daw` project has no Git integration. Its owner-dispatched
   workflow promotes immutable CI-tested static/Functions artifacts without a
   credentialed application rebuild. See `docs/CLOUDFLARE.md` for production/preview
   gates and the separately approved, account-scoped Pages credential handoff.
   Configure and verify Access interception and exact runtime bindings before
   enabling either production or preview deployments; a created Access policy
   alone is not proof that Pages routes are protected. Production selection now
   also requires the retained same-attempt CPU qualification; PR preview rules
   remain separate and unchanged.
6. Separately authorize deployed acceptance: owner login, direct-origin rejection,
   cross-origin rejection, stream/upload/range behavior, SQL/Blob identity checks,
   queued-worker wake-up and recovery. GPU/provider acceptance requires explicit
   bounded authorization and the established NAT /32 HTTPS path. Local unit mocks
   cannot establish any of these live outcomes.

The Docker image pins Node22.22.0, pnpm11.19.0 and Python3.12.12; librosa1.0.0 requires
Python>=3.12 (bookworm system Python3.11 is insufficient). The original Python requirements
remain the input; `requirements-reference-analysis.lock` pins all27 resolved packages
and release SHA256 hashes, resolved for Python3.12/x86_64-manylinux_2_28. This is a
resolution target, not an installation wheel-platform constraint: the lock contains
hashes for multiple release wheels, and pip selects any compatible hashed wheel
for the actual Docker platform. An amd64 bookworm image (glibc2.36) may therefore
select a compatible newer-manylinux wheel. This lock is not evidence that a
manylinux_2_28 wheel was installed or that arm64 was verified. The image installs this
lock with `--require-hashes --only-binary=:all:` in `/opt/reference-analysis`.
Regenerate deliberately using the uv command recorded in the lock header (generated
with uv0.12.19). No source builds are silently substituted for unavailable wheels.
Base references are resolved and pinned before each qualifying build; installed
OS/Python package versions and runtime tools are recorded with the source and
lockfile hashes. OS resolution can still change on a later replacement build, so
identical source trees do not establish identical image bytes. The CPU archive is
retained for two days, with paired Pages bytes retained for seven. Missing, expired
or corrupted bytes block release; a necessary authorized replacement must be
disclosed as a new build identity. A prior image receipt alone is not a supported
rollback or database/in-flight-job compatibility strategy. No branch protection,
repository visibility, OIDC or security settings are changed by this procedure.
Historical CI run36942003177 built and smoke-tested a CPU image but did not retain
a promotion archive; it remains historical evidence, not a new-policy release.

Primary implementation references:
- https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/authorization-cookie/validating-json/
- https://developers.cloudflare.com/pages/functions/routing/
- https://developers.cloudflare.com/pages/functions/wrangler-configuration/
- https://learn.microsoft.com/en-us/azure/container-apps/containers
- https://learn.microsoft.com/en-us/azure/developer/javascript/sdk/authentication/user-assigned-managed-identity
- https://learn.microsoft.com/en-us/rest/api/aiservices/accountmanagement/deployments/get?view=rest-aiservices-accountmanagement-2024-10-01
- https://pypi.org/project/librosa/1.0.0/
- https://docs.github.com/en/actions/how-tos/secure-your-work/security-harden-deployments/oidc-in-azure
- https://docs.github.com/en/actions/reference/security/oidc
- https://docs.github.com/en/actions/reference/workflows-and-actions/deployments-and-environments

Authenticated PR preview delivery remains required but blocked until actual Access
route interception, hostname/audience coverage and a reviewed preview runtime are
verified. GitHub Actions → Pages Direct Upload is the only web delivery path; its
production and preview settings require the separate approval/setup described in
docs/CLOUDFLARE.md. No public preview or new Access credential is automatically
created. CI run36942003177 passed, including offline browser scenarios and CPU image
smoke checks; no Azure CPU or Pages deployment was performed. Parsed YAML, a bundle
and offline contract tests are not live platform acceptance.

## Provider receipt durability

Production composition and planning receipts use the existing private Blob container,
under `composition-provider-evidence/<run>/<attempt>/<event>.json` and
`planning-provider-evidence/<song>/<request>/<event>.json`. Writes use conditional
create (`If-None-Match: *`), identical retries compare the original bytes, and reads
verify the unchanged version-1 envelope and payload SHA-256 with a 64 MiB cap.
Production never falls back to container-local files. Development retains its
existing local receipt directories; no Azure Files mount was added.

Before release, verify the assigned managed identity can create and read these exact
prefixes in the intended private account/container, that public access remains
blocked, and that lifecycle/retention rules will not delete recovery evidence.
Verify replacement-instance recovery with an empty local filesystem, including a
completion saved while the SQL candidate/event write is unavailable. Test conditional
creation and duplicate/conflict rejection against the deployed permissions. Local
mock tests establish application contracts only, not Azure RBAC, retention or actual
durability. New provider dispatch is blocked if its durable started receipt cannot
be saved. If Blob completion persistence fails after a response, the existing SQL
history is used for salvage and composition holds rather than dispatching more work.
Historical composition hydration authenticates immutable SQL attempt events and
publishes any validation-failure tombstone before completion; historical planning
continues to prefer its existing SQL candidate notices. No new schema is required.

### Existing enabled revision maintenance boundary

The release workflow reads every existing CPU revision and its replica list before
an update. Any active or still-replicated revision whose API/worker lacks an exact
`CONTROL_PROVIDER_DISPATCH_ENABLED=false` blocks the update. Traffic weight zero
is not sufficient: a worker may still run. A separately approved operator may
stop the CPU app through the documented ARM `POST .../stop?api-version=2025-07-01`
operation after a safe drain; CI has no automatic stop operation or added stop
permission. Wait for app `runningStatus=Stopped`, terminal provisioning, and empty
replica lists before rerunning the update. A stopped app may need a separately
approved start; an update is not assumed to start it. Stopping is not proof that
in-flight provider outcomes are known: quarantine/reconcile them without blind
resubmission before any later dispatch enablement.

After applying a release, bounded qualification requires the reviewed attached
identities and lifecycles, exact desired container configuration, terminal running
state, `latestRevisionName == latestReadyRevisionName`, one healthy/provisioned/
running active revision with the exact images and dispatch setting, and no residual
replicas in older revisions. Failure remains a failed release; it must not trigger
Pages cutover or provider enablement. ARM readback still does not substitute for
application-level authentication, durability, or GPU acceptance.

The CPU execution boundary rejects init containers, volume mounts/volumes and service
bindings outside the reviewed API/worker pair. Dapr must be absent or explicitly
disabled; runtime/dev-service features and app secrets are not configured. These
checks apply before PATCH and to desired/app/active-revision readback; live prior
revisions also fail the update guard if they contain unreviewed executable paths.
This prevents JSON Merge Patch omissions from silently retaining such configuration.

Sources: [managed identity lifecycle](https://learn.microsoft.com/en-us/azure/container-apps/managed-identity),
[CPU app Stop API](https://learn.microsoft.com/en-us/rest/api/resource-manager/containerapps/container-apps/stop?view=rest-resource-manager-containerapps-2025-07-01).

### Composer-only qualification

`CONTROL_COPRODUCER_MODEL_VERSION` is the exact reviewed ARM deployment model
version, supplied through the same-named trusted GitHub release variable. It is
propagated to API and worker and checked by the existing exact environment
readback. No current value is guessed or inferred from the model family. Empty
remains permitted for a code release but blocks new producer wire-profile
admission. A configured version still requires the final managed deployment
verification to match it immediately before inference; setting it enables no
dispatch flag and establishes no live provider qualification by itself.

`CONTROL_COMPOSER_DISPATCH_ENABLED` is an independent exact true/false inference
switch. The release manifest defaults it to false and requires
`CONTROL_COMPOSER_GATES_VERIFIED=true` before enabling it in an update (never
bootstrap). Confirm the existing model/identity/endpoint and an approved bounded
inference budget before setting those variables. Code release approval does not
constitute inference spending approval.

`CONTROL_PROVIDER_DISPATCH_ENABLED` continues to gate every renderer admission,
queue claim, worker wake and provider execution. Keep it false for composer-only
qualification; existing queued jobs remain untouched. Both flags appear in the
ARM-qualified receipt. Existing active revisions with either effective switch on
must be drained/stopped before a code update; a new manifest does not cancel old
in-flight calls. Legacy revisions without the composer flag inherit their verified
false global switch. Runtime configuration without an explicit composer override
retains the old global setting for compatibility; the production manifest always
sets both explicitly.


### Optional sampled-performance allocation

The original two-container baseline remains 2 vCPU / 4 GiB. After separate
sampled qualification and owner-approved activation, the reviewed manifest adds
one sampled-worker at 1 vCPU / 2 GiB: total 3 vCPU / 6 GiB with min1/max1.
This is a 50% increase in configured CPU and memory, not a prediction of the
billed cost. Confirm the existing workload-profile Consumption environment before
activation and continue cost observation. The sampler does not invoke the GPU
renderer. Existing provider/composer gates remain independent.

### Private selected-audio transcription

See [the transcription release contract](TRANSCRIPTION-RELEASE.md). The default
manifest is disabled/unconfigured; the committed dedicated target is explicitly
unprovisioned. Every release now requires a fresh read-only global admission
check and complete terminal execution history for all retained/desired configured
jobs, before promotion and immediately before mutation. Read denial is a blocker;
no permissions are expanded by this workflow. Old enabled active/replicated
transcription revisions, owned/unknown admission or unresolved executions block
release and pin changes. CPU stopping, worker output, or an old stop acknowledgement
is insufficient. Restore/reconcile the exact old contract through separately
approved maintenance before proceeding. Existing provider/composer/performance
rules remain independent. No live readiness receipt is created by these sources.
