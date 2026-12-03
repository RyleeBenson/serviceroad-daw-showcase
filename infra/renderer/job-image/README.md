# Renderer Job runtime, local unqualified candidate

This directory is a renderer-only implementation. It does not change the existing
transcription supervisor, store, or manifest validators. Imports are inert; tests
use local POSIX children, in-memory stores, and stubbed Azure SDKs. No image was
imported or built, and no cloud execution, inference, role change, or publication
was performed to implement or test these files.

## Fixed execution contract

- Future image entrypoint: `/usr/bin/python3 /opt/service-road/infra/renderer/job-image/supervisor.py`.
- Supervisor child: `/opt/node/bin/node /opt/service-road/infra/renderer/job-image/runtime.mjs --supervised`.
- Both executable paths are future build-owned installation locations, not claims
  about the currently pinned renderer image's runtime inventory.
- Production wall-clock hard deadline is exactly 1800 seconds, including startup
  and a 75-second evidence-retention reserve. Readiness uses at most 180 seconds
  inside that deadline, never an additional budget.
- Python overwrites `RENDERER_INTERNAL_BUDGET_MS` and
  `RENDERER_INTERNAL_SOFT_DEADLINE_NS`. Node uses the same qualified Linux monotonic
  clock, subtracting process startup time and retaining supervisor signal versus
  deadline cause. Platform 1800-second termination is independent and may cut off
  best-effort evidence retention earlier.
- The child and engine are one supervisor-owned process group; fixed engine
  qualification must establish that neither engine nor descendants daemonize or
  change process group. Normal exit, external signals and deadline all clean the
  owned group. No unrelated process or job is stopped.

## Claim and evidence

The worker validates the canonical immutable `service-road-yue2-job-v1` manifest
and exact source/request/image/template/storage bindings before writing anything.
Only acknowledged create-only ownership of `worker_started.json`, followed by
exact readback, permits engine startup. An existing or uncertain claim never
starts a second engine. Unknown writes can be reconciled using exact original
bytes but are never repeated. Generic authorization denial is not reconciliation.

The engine receives exactly one loopback POST to
`http://127.0.0.1:8080/v1/tasks/run`, using the original `providerRequestBody`
string unchanged. Readiness can only use the verified launch module's health/model
probe. No external inference origin, argv override, model download, inference
retry, shortened prompt, token reduction, or truncated-success path exists.

Response bytes are bounded at 96 MiB, hashed while reading, stored directly with
one conditional Put Blob, and exactly read back before success evidence. Other
objects are capped at 1 MiB. Non-audio metadata is capped at 8 MiB. The worker
retains typed progress and outcome; the controller must still validate complete
WAV/score/receipt/settings/execution evidence before marking normal assets ready.
A worker success is not musical acceptance, provider completion, admission release,
or proof that billing stopped.

Storage uses only the existing managed identity, exact account/container, exact
manifest/cancel paths, and the four same-request evidence leaves. There is no
listing, prepared/original audio read, output.wav write, staged upload, overwrite,
SAS, key, CLI credential fallback, new path, or new grant. Cancellation records
match all controller identity fields before being honored.

## Qualification blockers

`engine-launch.mjs` contains the verified fixed executable and arguments, but
requires a fully qualified model-access manifest and exact expected model hash.
Every launch also checks the actual read-only mount, streams both file hashes
before spawning, and rechecks file/mount identity after readiness and the response.
No missing file is downloaded. Do not promote this directory as a deployable image
without the remaining model/inheritance/runtime/TLS qualification below.
The integration owner's read-only OCI/layer inventory reports these known facts:
Ubuntu 24.04, CUDA 12.9, installed Python 3, Linux/amd64, working directory `/app`,
user `ubuntu`, entrypoint `/app/entrypoint.sh`, and the executable
`/app/audiocpp_server` with SHA256
`cc1fca205dfbc067c0e62352a13c413f58587ed7f57cfb44dbc17cf1e33687d7`.
The entrypoint executes that binary with its arguments under `/app`.

The required model is absent from the pinned image. The owner approved the exact
existing read-only Azure Files route on October 21, 2026; actual shared Job mount
mutation and inherited-mount qualification belong to the integration owner, not
this local implementation. The per-execution override has no volumes. The exact
model SHA256 and runtime/TLS qualification must be supplied from actual evidence,
not the synthetic test hashes. No launch was enabled or model initialized here.

Per-render mount checks require `/models/Yue2-3B-Q4_0`, mount root
`/Yue2-3B-Q4_0`, filesystem `cifs`, source
`//stmediagen788794672fc6.file.core.windows.net/models`, and effective mount options
containing `ro` and not `rw`. Alternate provider representations fail closed until
separately verified and narrowly reviewed. Raw mount options/credentials are never
emitted. A read-only client mount is not a guarantee that an external storage
writer cannot change the share; file identity/timestamp changes reject success.

Required evidence before qualifying the derivative:

1. Exact pinned image entrypoint contents, executable and fixed argv; loopback/no-UI
   configuration preserving the original engine/model/backend/session settings.
2. Actual model file hash/readability and exact inherited read-only mount proof
   for the approved existing route. Do not infer them from the image name, invent
   a model hash, create a model download, or expand the approved mount scope.
3. Compatible pinned Python/Node/SDK installation and complete source/dependency
   receipt. Do not copy binary runtimes between incompatible base layers.
4. Distribution-specific CA remediation and per-client positive/negative TLS
   checks, including the exact managed-identity/Azure SDK path. No trust bypass,
   new root, NODE_OPTIONS override, or insecure option is introduced here.
5. Actual immutable derivative digest and full execution-template readback,
   shared-admission financial gate and existing independent platform timeout.

## Offline checks

From the candidate source root:

    python3 -m unittest discover -s infra/renderer/job-image/test -p 'test_*.py'
    node --test infra/renderer/job-image/test/*.test.mjs

Tests prove local process containment, Python/Node clock basis, soft retention,
fixed argv, signal races, no duplicate inference, cancellation bindings, complete
raw retention, exact SDK single-Put behavior, response/storage bounds, asynchronous
file verification, mount drift and exact health/model readiness checks. They do
not establish Azure authorization, source-image runtime compatibility, GPU/model
readiness, TLS remediation, live billing bounds, or listening acceptance.
