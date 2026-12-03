# Bounded private transcription worker

## Artist result and evidence boundary

This packaging increment serves selected recording → retained exact prepared WAV →
original-author transcription → durable raw response → reviewable ABC in the same
Song. It reuses the existing `runTranscriptionJob`, HTTP provider and strict author
parser. It does not change preparation, attempt claims, API/UI review or musical
acceptance. It does not add an inference service accessible outside the job.

**Local implementation and offline tests only.** The earlier exact-WAV T4 → Node
CLI qualification is separate. The synthetic HTTP test below exercises the real
unmodified Python HTTP handler and real Node HTTP client, with deliberately fake
model output. No model, GPU, Azure Blob, Docker build, dedicated job, new identity,
permission, push, deployment or paid execution was used for this increment.

See [README.md](README.md) for immutable input sealing/build instructions. A sealed
context, successful local Docker build, registry digest and live qualification are
four distinct receipts. None follows merely from a Dockerfile or passing tests.

## Runtime identity and server-owned configuration

Microsoft documents the job name and execution name as the built-in variables
`CONTAINER_APP_JOB_NAME` and `CONTAINER_APP_JOB_EXECUTION_NAME` in
[Container Apps environment variables](https://learn.microsoft.com/en-us/azure/container-apps/environment-variables#built-in-environment-variables)
(checked October 5, 2026). This worker requires both, matches the job name to the
approved resource ID, and requires the execution-name prefix to match that job.
There is no guessed name, ARM history lookup, CLI fallback or request override.
The deployment review must confirm these platform variables are not manually
shadowed in the job template or Start overrides. Reading metadata variables is
not independent image attestation.

The only per-execution inputs are the server-written `TRANSCRIPTION_MANIFEST_NAME`
and `TRANSCRIPTION_MANIFEST_SHA256`. The first must be exactly
`transcription-dispatch/<song UUID>/<request UUID>/manifest.json`; no URL, SAS,
arbitrary file, source-audio locator or command is accepted. SHA256 and canonical
manifest validation happen before contents supply further object names.

The reviewed dedicated job template supplies:

| Variable | Required value or bound |
| --- | --- |
| `TRANSCRIPTION_JOB_RESOURCE_ID` | Exact dedicated approved job resource |
| `TRANSCRIPTION_IMAGE_DIGEST` | Actual reviewed image `sha256:<64 lowercase hex>` |
| `TRANSCRIPTION_RUNTIME_COMMIT` | Exact 40-character reviewed source commit |
| `TRANSCRIPTION_STORAGE_ACCOUNT` | Exact approved Azure public-cloud account name |
| `TRANSCRIPTION_STORAGE_CONTAINER` | Exact approved private container name |
| `TRANSCRIPTION_MANAGED_IDENTITY_CLIENT_ID` | Explicit user-assigned job identity client UUID |
| `TRANSCRIPTION_HARD_TIMEOUT_SECONDS` | 60–1800, default 600 |
| `TRANSCRIPTION_RETENTION_GRACE_SECONDS` | 15–120, default 75; must cover six storage operations plus five seconds |
| `TRANSCRIPTION_STARTUP_TIMEOUT_SECONDS` | 1–300, default 180; must fit before retention reserve |
| `TRANSCRIPTION_MAX_SELECTED_SECONDS` | 1–300, default 30; same reviewed API duration cap |
| `TRANSCRIPTION_STORAGE_TIMEOUT_MS` | 100–10000, default 10000 |

The default soft deadline is 525 seconds from supervisor startup, with 75 seconds
reserved for retention and cleanup before the 600-second hard bound. Actual author
initialization must fit the 180-second startup bound. The job's Azure
`replicaTimeout` must be at least the internal hard bound (so Azure does not kill
it before its reserve), and no greater than the API's reviewed timeout cap.
`replicaRetryLimit=0`, `parallelism=1`, `replicaCompletionCount=1` remain required;
the durable global admission and worker claims provide the stronger one-inference
barriers. A failed or unknown execution is never automatic permission to retry.

The fixed provider origin is `http://127.0.0.1:8791`. The manifest must carry that
exact origin, source commit, job and image digest. The original author manifests,
model revisions, parent weights and adapter weight digests are unchanged. There
is no CPU/GPU fallback, model download, runtime package installation or new model
configuration. The model loader independently enforces Python 3.10/3.11,
T4 capability 7.5, FP32 and the existing author dependency/source checks.

## Lifecycle and privacy

1. PID 1 is the standard-library Python supervisor. It accepts no command-line
   overrides, establishes Linux child reaping and spawns one fixed Node entrypoint
   in a new owned session/process group. Its independent monotonic deadline
   continues even if the Node event loop stalls. It replaces the internal budget
   variable rather than trusting a supplied one.
2. Node constructs only an explicit `ManagedIdentityCredential({clientId})` and
   fixed HTTPS `BlobServiceClient`. The worker-only store has no default/CLI
   credential, key, SAS, public URL, local-directory fallback, list or delete path.
   SDK retries are disabled; each read/write and stream is bounded. Conditional
   creates use `If-None-Match: *`. A duplicate may return 409/`BlobAlreadyExists`,
   412/`ConditionNotMet`, or the observed add-only response
   403/`UnauthorizedBlobOverwrite`. Only these exact status/code pairs following
   that fixed conditional create allow a bounded read of the same object. Equal,
   complete bytes return `{created:false}`; missing, different, denied, truncated
   or timed-out readback fails. Other 403s fail without this recovery read. Equal
   readback may resolve an evidence-write acknowledgement; it never proves
   ownership of an uncertain inference claim and never returns `{created:true}`.
3. After validating the hash-bound manifest, the store permits exactly its
   prepared WAV, cancellation marker and job-evidence objects. The existing worker
   validates the WAV and wins `worker_started.json` before author initialization.
   Duplicate/restarted executions return retained state without loading a model.
   Before a confirmed winning claim, an abort stops subsequent reads/claim work;
   after ownership is confirmed, bounded retention remains available.
4. The exact unmodified `author_adapter.py serve --initialize-model` command
   initializes the offline cache and binds 127.0.0.1 only. The model subprocess
   does not receive managed-identity headers, tokens, client secrets, arbitrary
   Python paths or command payloads. Output directories are private, temporary
   and scoped to this execution.
5. Readiness requires the exact adapter readiness marker from the owned child,
   followed by one bounded loopback HEAD request to a non-inference path. The
   existing handler returns 501 for unsupported HEAD. No warmup inference,
   `/v1/tasks/run` probe, retry, model substitution or public ingress is used.
6. The existing worker rechecks cancellation, posts the exact retained WAV once
   through the existing provider, retains the bounded raw HTTP envelope before
   parsing, and retains its terminal record. A runtime barrier awaits any already
   started raw-persistence callback, including exact readback, before a provider
   timeout can reach terminal retention. Late callbacks are rejected. A complete provider envelope with
   failed inference/notation is a durably completed provider result and exits 0;
   it does not claim usable ABC or musical approval.
7. Node awaits evidence writes and author shutdown, then conditionally retains
   `runtime_<SHA256 execution name>.json`. This supplemental record binds the
   manifest/claim/job/image/execution, records only bounded status codes, and
   distinguishes a recovered worker outcome from the current wrapper execution.
   It is not a replacement for `terminal.json`, raw bytes or ARM terminal state.
8. On soft deadline or termination, author work is stopped and the worker is
   allowed to retain terminal evidence within the reserve. SIGTERM during startup
   or inference cannot initiate a replacement inference. At the hard deadline,
   PID 1 sends SIGKILL to the owned process group. It also cleans the group on
   ordinary Node exit so orphaned author descendants cannot survive success. The
   author stdout pipe is explicitly closed during stop; a descendant inheriting
   it cannot keep Node alive and delay group cleanup. A SIGTERM racing Popen is
   forwarded immediately to the newly assigned child group.

All Node, adapter and model stdout/stderr are suppressed by PID 1. Only fixed
supervisor stage and exit codes enter container logs. Private audio, raw envelopes,
source paths, command payloads, model tokens, signed URLs, credentials and exception
stacks are never deliberately logged. Raw and terminal evidence live in private
Blob. Local author output remains private ephemeral storage until container
removal; the image must use execution-scoped `/work` and `/tmp`, not a shared mount.

### Failure and durability limits

No implementation can promise a durable terminal write after storage becomes
unreachable, credentials fail, the host crashes, OOM occurs or the platform sends
SIGKILL. This worker fails the execution when evidence cannot be confirmed. Before
manifest validation there may be no trusted attempt binding with which to write a
terminal record. After a durable worker claim, startup failures produce the
existing sanitized worker terminal when storage is available. Unknown partial
outputs remain unknown; they are not fabricated, silently retried or logged as an
escape hatch. Durable claims and the global slot remain for explicit reconciliation.

The worker's `cancelled` record can reflect a deadline or infrastructure abort;
the supplemental runtime code distinguishes that cause. A response racing
cancellation may remain a valid retained result. A worker terminal, successful
exit, runtime summary or stop acknowledgement alone does not release global
admission; exact ARM terminal-state verification remains required by the transport.

Private Blob authorization is not evidence of Private Link. The actual data-plane
permissions/network rules must be separately checked, including no original/crop
access, no account keys/SAS, no SQL/Foundry, and no delete/list beyond reviewed need.

## Exact offline check procedure

From the repository root using existing local dependencies:

```sh
node --test infra/transcription/worker-image/tests/*.test.mjs
python -m unittest discover -s infra/transcription/worker-image/tests -p 'test_*.py' -v
node --test services/control-plane/test/audio-transcription-job-worker.test.mjs
python -I -S infra/transcription/run_stdlib_contract_tests.py
```

The Node tests cover strict metadata/config, claim-before-startup, restart without
inference, failed startup, cancellation, hard-deadline reserve, immutable evidence
ordering, uncertain storage, output suppression, non-inference readiness and the
real Python HTTP handler with synthetic output. Blob SDK boundaries are synthetic;
there are no Azure requests. POSIX tests create only owned local processes and
verify hard deadline, child/grandchild/orphan cleanup and private-output suppression.
The build-integrity tests exercise bounded synthetic inputs; they do not substitute
fake model hashes for the real required cache or claim an image was built.

## Required separately authorized qualification, in order

1. Seal the exact source plus approved matching-base dependency closure and pinned
   public model cache; retain the seal SHA256 outside the context. Build offline
   using `build.sh`; retain its local build receipt. Verify final nonroot user,
   fixed entrypoint, image layers, package inventory and no exposed ports. Local
   image IDs are not registry manifest digests.
2. In an isolated approved T4 environment, qualify the exact image's offline
   author initialization/readiness without an inference request. Verify no model
   network downloads and no public listener. Measure startup against the bound.
3. After separate image publication/resource/identity/cost approval, inspect the
   deployed immutable image digest, exact job template and platform metadata. Use
   the dedicated job, never the historical probe job. Verify narrowly scoped job
   identity Blob permissions, registry pull identity, no ingress, hard timeout,
   retry/parallelism settings and storage access/retention policy.
4. Admit one specifically authorized exact-WAV request through the CPU transport.
   Retain prepared byte receipt, canonical manifest/hash, one dispatch winner/ARM
   acknowledgement, exact runtime execution name, worker claim, raw HTTP envelope,
   terminal, supplemental runtime summary and exact ARM terminal status. Verify
   raw-before-parse and byte-identical WAV binding in the author response. Do not
   export private bytes or tokens in container logs for qualification.
5. GET/recover the same durable request through the API; confirm Node parser and
   reference review lineage. Recover or repeat observation without another Start
   or inference. Verify the raw remains present on known failed notation. A
   usable ABC fixture, if one exists, is not owner listening acceptance.
6. With distinct separately authorized bounded attempts, establish startup-failure,
   cancellation before/during inference, process termination, storage interruption
   and API replacement/recovery behavior. Confirm unknown acknowledgements do not
   resubmit and only verified exact ARM terminal state releases global admission.
   Do not deliberately destroy private evidence or broaden permissions as a test.
7. Complete authenticated private Studio attach/correct/confirm, stale Song
   revision, save/reopen and owner listening separately. This image is only the
   transcription connection, not proof of the whole music-generation journey.

Stop on any mismatch, uncertain action or missing permission. Preserve evidence
and reconcile the specific attempt; do not start a second inference to diagnose
or repair the first.

## Add-only duplicate response repair, October 5, 2026

The ds4 no-model IAM execution `sr-transcription-t4-tkp64gj` passed actual identity,
prepared/manifest/cancel reads and initial conditional evidence creation, then
failed W03 because the service returned 403 `UnauthorizedBlobOverwrite` for the
repeat conditional create. Root retained its failed ARM terminal observation;
that run did not initialize the model or qualify the remaining cases.

Microsoft's [Blob error-code reference](https://learn.microsoft.com/en-us/rest/api/storageservices/blob-service-error-codes)
identifies that exact code as an overwrite authorization denial. [Put Blob permissions](https://learn.microsoft.com/en-us/rest/api/storageservices/put-blob#permissions)
distinguish new block-blob creation with add/action from create-or-overwrite with
write. Documentation supplies the code/action meanings; the retained execution
supplies this exact conditional-request behavior.

The repair keeps the add-only grant and every path/read/deadline constraint. It
only lets that exact response reach the already required exact-byte duplicate
readback. It does not retry the upload, remove the precondition, grant overwrite,
accept a generic 403, or claim inference ownership from an existing claim.

This changes a sealed worker file. A new reviewed source commit, sealed build
context, registry image digest and separately authorized qualification are required.
Keep ds4's source/image pins and failed evidence unchanged; do not relabel the old
image or hot-patch a running container. The existing image recipe includes this
file automatically. No runtime model/package download or dependency change is
part of the repair. The old source-only acquisition recipe may lose build-cache
hits when source changes; cached acquisition reuse is not asserted without an
actual build receipt.
