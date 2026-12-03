# Private Studio transcription release boundary

## Artist workflow and present evidence

This wiring preserves selected audio → exact retained prepared WAV → the dedicated
original-author job → retained raw response → ABC review in the same Song. It
changes release configuration and guardrails only. Offline fixtures prove no live
job, inference, authorization, deadline enforcement, private networking, browser
acceptance, or musical accuracy.

**The checked-in target now binds the reviewed dedicated ds5 worker; dispatch
still requires a separate gated update.** `transcription-target.v1.json` contains
the exact immutable worker source/image, dedicated job, fixed template and
original-author model pins. A successful isolated 12-second prepared-WAV run
establishes the bounded input/runtime contract, not artist accuracy or complete
Studio acceptance. This source binding creates no job, identity, credential,
grant, migration or deployment and changes no live flag. See the exact
[ds5 evidence and remaining gates](../../docs/qualification/PRIVATE_TRANSCRIPTION_DS5_2026-10-05.md).

## Configuration contract

Both control-api and control-worker receive explicit transcription settings. The
optional sampled-worker receives the same recovery identity but always has
transcription/provider/composer dispatch false. Existing family flags and grants
remain separate.

| Setting | Production/private Studio contract |
| --- | --- |
| `CONTROL_TRANSCRIPTION_DISPATCH_ENABLED` | Exact `true` or `false`; defaults `false` |
| `CONTROL_TRANSCRIPTION_TRANSPORT` | Default `http` means disabled and unconfigured only; configured releases use `azure-containerapps-job-blob-v1` |
| `CONTROL_TRANSCRIPTION_MAX_SELECTED_SECONDS` | Canonical integer 1–300; default 30, a bounded selection, not a song-length limit |
| `CONTROL_TRANSCRIPTION_JOB_TIMEOUT_SECONDS` | Canonical integer 60–1800; default 600 |
| `CONTROL_TRANSCRIPTION_ARM_TIMEOUT_MS` | Canonical integer 1000–60000; default 30000 |
| `CONTROL_TRANSCRIPTION_PROTOCOL` | `service-road-sheetsage2-author-v1` |
| `CONTROL_TRANSCRIPTION_URL` | Exact HTTP loopback origin with explicit port; no credentials, path, query or fragment |
| `CONTROL_TRANSCRIPTION_MODEL_ID`, `CONTROL_TRANSCRIPTION_MODEL_REPOSITORY` | `m-a-p/SheetSage2` |
| `CONTROL_TRANSCRIPTION_MODEL_REVISION`, `CONTROL_TRANSCRIPTION_MODEL_SHA256` | Existing author-model revision/hash from `.env.example` and the parser contract |
| `CONTROL_TRANSCRIPTION_RUNTIME_COMMIT`, `CONTROL_TRANSCRIPTION_DEPLOYMENT_DIGEST` | Full source SHA and immutable `sha256:` image digest |
| `CONTROL_TRANSCRIPTION_INLINE_WAV_QUALIFIED` | Exact `true` in configured job mode; an explicit qualification assertion |
| `CONTROL_TRANSCRIPTION_LICENSE_STATUS` | Exact `cleared-for-intended-use`; verify for the requested private use |
| `CONTROL_TRANSCRIPTION_JOB_RESOURCE_ID`, `CONTROL_TRANSCRIPTION_JOB_CONTAINER_NAME` | One exact reviewed dedicated resource/container |
| `CONTROL_TRANSCRIPTION_JOB_TEMPLATE_JSON` | Full fixed nonsecret execution template, maximum 64 KiB; pinned images, explicit commands/resources, distinct container/env names, no secrets/references, volumes or reserved manifest overrides |
| `CONTROL_TRANSCRIPTION_GATES_VERIFIED` | Release-only explicit `true` required for activation; never passed to the runtime and never treated as live readiness evidence |

For a later change of the configured release, update the committed target's
`configuration` with the exact string-valued runtime settings above, excluding
`CONTROL_TRANSCRIPTION_DISPATCH_ENABLED` and `CONTROL_TRANSCRIPTION_GATES_VERIFIED`.
Include transport, the three bounds and all provider/job pins. The renderer checks
semantic equality after JSON formatting and the narrowly reviewed ARM empty/default normalization below. The workflow
reads matching values from repository/environment variables; environment-only
retargeting is rejected. Keep credentials, SAS URLs and private audio out of
source, template values, command arguments and logs. The target is nonsecret and
requires source review; schema checks cannot identify every secret hidden in an
arbitrary string.

Configured-but-disabled job mode keeps the approved pins for status/cancellation/
recovery. Production HTTP dispatch is deliberately not enabled by this release
path. This restriction does not change the runtime's development HTTP compatibility.
Only a separately authorized `update`, with a populated matching target and
explicit gates, may render transcription dispatch true. Bootstrap cannot do so.

## ARM template representation boundary

The CPU transport and release validator share the same narrow normalization:
absent/null/empty `initContainers` mean no init containers; absent/null/empty
`volumes` mean no volumes; absent/empty `args` mean no explicit argument override;
and absent/empty-string `resources.ephemeralStorage` mean no explicit ephemeral
storage request. Nonempty init containers and arguments stay significant.
Unknown fields, nonempty volumes, null/nonempty ephemeral storage, changed
commands/images/resources/environment and malformed types remain rejected or
unequal. No extra field is silently removed. Environment/container ordering is
not normalized.

These equivalents were reviewed after Azure returned null init/volume fields,
an empty ephemeral-storage string and omitted empty args for the dedicated job.
This is not raw JSON equality. Retain submitted and observed template hashes plus
the normalized hash in provisioning evidence. Release configuration/template
hashes use the normalized representation. This adjustment changes no admission,
retry, acknowledgement or inference ownership rule; lost-Start-ack recovery
still requires the exact execution identity and equivalent complete template.

Execution readbacks have a separate, narrow normalizer: only an exact
`imageType: "ContainerImage"` extension is removed. Submitted and saved-job
templates still reject this field. ARM 2025-07-01 does not document that field;
it is an explicitly observed Azure representation. Finite numeric CPU values
exclude booleans and strings; Python canonicalizes exactly integral floats such
as 8.0 to 8 without rounding fractional values. Raw/submitted/normalized hashes
retain their separate meanings.

The worker image keeps its own actual source commit/digest. A later CPU-side
transport normalization commit does not relabel or rebuild an unchanged worker.
Source-image evidence must continue to identify the commit that actually matches
the worker's sealed source, including any older unused control-plane files copied
into that image. Do not claim the new CPU source was present in an older image.

## Fail-closed update and pin preservation

Before CPU image promotion and again immediately before PUT/PATCH, the workflow
performs bounded read-only checks:

1. Read `transcription-dispatch/admission.json` in the existing reviewed private
   account/container using `az storage blob ... --auth-mode login`. Only an exact
   `BlobNotFound` is absence. Otherwise require a bounded ETag-matched download,
   valid slot schema, and `owner: null`.
2. Inspect the app, every retained revision including inactive revisions, and the
   desired manifest for exact configured job resources. Read every page of each
   job's execution history at ARM API `2025-07-01`. Only exact bound execution IDs
   with `Succeeded`, `Failed`, or `Stopped` are terminal. Unknown, queued/running,
   missing/malformed, incomplete, timed-out or permission-denied evidence blocks.
3. Read admission again; its state/ETag must not change. The verifier accepts the
   collector's trusted-workflow observation for at most 120 seconds. Temporary
   state contains only noncredential scope/status evidence, never raw source or
   provider output. It is not uploaded as a readiness artifact.
4. Every active or still-replicated old revision must have transcription dispatch
   false; legacy absence means the runtime's documented default false. An enabled
   active transcription revision blocks even when CPU replicas are stopped, since
   restarting that revision is unsafe. Separately authorized maintenance must
   disable/deactivate it and reconcile detached execution before this release.
   Existing provider/composer/performance maintenance policies remain enforced.

An owned global slot blocks **all** CPU release changes, not just activation.
Even a terminal GPU execution does not override an owned/ambiguous slot: use the
existing exact-configuration reconciliation workflow first. A released slot alone
cannot hide a known running execution. No release check clears admission, cancels
jobs, retries Start, changes approved pins, or restores a configuration on its own.
Restoring old approved job/template/provider configuration for reconciliation is
separate authorized maintenance; there is no retired-configuration registry here.

These reads require the release identity's separately verified existing access
and network reachability: read the admission object and read exact-job execution
history. No account-key fallback or role expansion is added. If the identity
cannot read them, the release blocks. Review those read-only permissions before a
future release; do not respond by granting broad Blob/Jobs Contributor access.
Trusted workflow/source and separately controlled operators remain part of the
boundary. A readback is not an atomic lock against an unrelated external operator
starting a job or changing configuration after observation.

## Receipt semantics and remaining live gates

The existing ARM-qualified CPU receipt gains `transcriptionDispatchEnabled` and
`transcriptionConfiguration`: transport, exact job/container, deployment digest,
canonical configuration/template hashes and bounds. It omits raw template content,
provider responses, audio, identities/credentials and signed URLs. A CPU receipt
still attests only the existing CPU ARM/configuration/revision checks. It makes no
new job-ready, GPU-ready, private-network, application or musical-acceptance claim.
Pages first-root setup must reject transcription dispatch true like the other
inference families.

Before a bounded private activation, verify the dedicated image/entrypoint and
offline cache, exact job/managed identity, existing private storage boundary,
least-privilege worker Blob/registry access and applicable inherited/path grants,
the original-author prepared-WAV/raw-before-parse contract, intended-use license
basis, manual trigger/no retries/bounded deadline, and approved bounded usage.
The exact CPU operate and deployment inspect grants must be applied/read back
and tested as the intended identities. Retain the bounded live exact-Stop →
terminal → admission-release evidence; do not substitute a Stop acknowledgement
or offline fixture for actual termination.

At the actual release, the existing collector must freshly verify idle global
admission, all retained/desired job histories and safe old CPU revisions. Exact
matching target variables, update mode, explicit dispatch and operator gate
flags remain machine-enforced requirements; setting flags does not manufacture
their supporting evidence. Neither the target binding nor a prior idle receipt
is permission to skip these checks.

Authenticated Studio source attachment, review/correction, save/reopen and the
complete musical journey are post-deployment acceptance checks: they need the
connected route to exist. Artist accuracy/listening, broad input quality and
deliberate lost-ack/replacement-process failure injection remain separately
tracked acceptance evidence and must not be described as live passes merely
because the positive runtime smoke succeeded. Their absence is not a circular
requirement to prove the deployed interface before deploying it. Local tests,
CPU ARM qualification and the isolated worker smoke prove different boundaries.

Read-only API references: [execution history](https://learn.microsoft.com/en-us/rest/api/resource-manager/containerapps/jobs-executions/list?view=rest-resource-manager-containerapps-2025-07-01)
and [Blob CLI authentication and conditional download](https://learn.microsoft.com/en-us/cli/azure/storage/blob?view=azure-cli-latest).

## YuE2 renderer on its own Job (`sr-yue2-a100`)

The YuE2 renderer reads its Job from `CONTROL_RENDERER_JOB_CONFIG_JSON.jobResourceId`.
It must be a `Microsoft.App/jobs/<name>` id in subscription `a4211249-…` and
resource group `<resource-group>`; `reviewedJob.id` must equal it and
`reviewedJob.environmentId` must be `<container-env>`. Accepted workload
profiles are `music-t4` and `video-a100`. When `jobResourceId` is absent or is
`sr-transcription-t4`, behaviour is unchanged: the renderer shares
`transcription-dispatch/admission.json` with SheetSage2. Any other Job uses its own
CAS-only slot `renderer-dispatch/admission.json`, so YuE2 and SheetSage2 never wait
on each other. Transcription keeps its slot, its Job and its exact inherited model
mount on `sr-transcription-t4`. The release-state collector reads both slots by exact
name (no listing) and refuses to deploy if either one is owned.

Owner steps to switch production (only while both slots are free and no renderer
request is in flight; manifests bound to the old Job do not validate against the
new config):

1. Build and push a renderer job image from a commit containing this change
   (`infra/renderer/job-image/runtime.mjs` now accepts the configured Job name; the
   old image accepts only `sr-transcription-t4`). Update `imageDigest`,
   `runtimeCommit` and the `executionTemplate` image/env pins the usual way.
2. Read the new Job through ARM (the same API the runtime compares against):
   `az rest --method get --url "https://management.azure.com/subscriptions/<SUBSCRIPTION_ID>/resourceGroups/<resource-group>/providers/Microsoft.App/jobs/sr-yue2-a100?api-version=2025-07-01" > job.json`
3. Save the current `CONTROL_RENDERER_JOB_CONFIG_JSON` (with the step-1 pins) as
   `current.json` and run
   `node infra/azure/retarget-renderer-job.mjs current.json job.json > retarget.json`.
   `retarget.json` `.config` is the new `CONTROL_RENDERER_JOB_CONFIG_JSON` (it sets
   `jobResourceId`, `reviewedJob`, `reviewedJobSha256`, and
   `RENDERER_JOB_RESOURCE_ID` inside `executionTemplate`).
4. In the aggregate financial policy's `renderer` section set the three values in
   `retarget.json` `.policyRenderer`: `jobResourceId`, `executionTemplateSha256`,
   `sharedJobReadbackSha256` (plus `imageDigest` / `runtimeCommit` from step 1).
   Re-evaluate `reservationNanoUsd` / `rateEvidenceSha256` for A100 pricing; the
   code does not do that.
5. Azure grants (owner): the CPU runtime identity needs `jobs/read`,
   `jobs/executions/read`, `jobs/execution/read`, `jobs/start/action` and
   `jobs/stop/execution/action` on `sr-yue2-a100`; the deployment identity needs the
   three reads on that Job and a Blob read of exactly
   `renderer-dispatch/admission.json`. The CPU's existing container-wide Blob access
   covers the new slot. The Job runs as the same worker identity, so worker Blob
   paths are unchanged.
6. Validate offline before deploying, from `infra/azure`:
   `python3 -c "import renderer_job_release as r; r.validate_policy_binding(open('policy.json').read(), open('config.json').read())"`.
