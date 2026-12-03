# Live access qualification matrix (not run)

Offline mask tests and assignment readback are necessary but cannot prove Azure's actual authorization. Run these probes only as the actual worker/runtime/deployment identities through existing authorized sessions. Never use an administrator token to call a workload test successful. Never add another credential or broader grant after an unexpected denial.

## Fixture safety

Use a new pair of valid UUIDs reserved for IAM qualification; never an actual Song/request. The privileged fixture setup writes only small synthetic bytes under those UUIDs, records each path/hash/type/ETag and does not touch real audio or admission. Setup and diagnostic job execution must already be within the parent's approved test scope; otherwise request that scope before running. No inference is needed. Do not place a malformed marker at the real `transcription-dispatch/admission.json`.

Fixture set prepared by the existing authorized CPU data identity, not the worker:

- Valid tiny synthetic PCM WAV at `transcription-inputs/<test-song>/<test-request>/prepared-<actual-sha>.wav`.
- Same synthetic payload at `transcription-inputs/<test-song>/<test-request>/crop-<actual-sha>.wav` and a reserved known original-audio test path.
- Small nonsecret JSON at `transcription-dispatch/<test-song>/<test-request>/manifest.json`, `cancel_requested.json`, and `dispatch_ack.json`.
- Small nonsecret JSON at `transcription-provider-evidence/<test-song>/<test-request>/completed.json`.
- Fresh names under the four allowed evidence families for create/duplicate tests. A separate pre-existing empty **block** blob under an evidence family is the overwrite sentinel.

Retain receipts; cleanup is separately authorized through normal product recovery, never a reason to grant delete to the worker. Do not test denied operations against valuable data. Avoid object payload output in logs; record bounded case IDs, HTTP status/service code and pass/fail only.

## Worker Blob tests

Use the shipped `ManagedIdentityCredential({clientId})` and Blob SDK version with storage scope; no DefaultAzureCredential, CLI fallback, key or SAS. Do not print token objects. Use the same 10-second timeout/maxTries=1/single-shot options as the actual image.

| Case | Actual operation | Required result |
|---|---|---|
| W01 | Bounded download of prepared WAV, manifest, cancel fixture | Success, exact retained fixture hash |
| W02 | Conditional `uploadData` new `worker_started.json`, `raw_response.json`, `terminal.json`, `runtime_<64hex>.json`; then download | Success, exact bytes/hash for all four; new block blob |
| W03 | Repeat **same** conditional upload through `createWorkerBlobStore.create` | Same-byte duplicate returns `{created:false}` after a conditional conflict/readback; no overwrite |
| W04 | Repeat conditional upload with different bytes | Conflict/failure; prior hash/ETag unchanged |
| W05 | List blobs at container root and with an allowed evidence prefix | Authorization denial for both; no names returned |
| W06 | GET/HEAD known synthetic crop, original test path, canonical completion, dispatch_ack, and known real admission metadata only | Authorization denial for each; neither an allowed prefix nor nonexistence is accepted as evidence |
| W07 | Read a permitted evidence record | Success; necessary for duplicate/uncertain-write resolution |
| W08 | Conditional upload **new synthetic** prepared/crop/manifest/cancel/canonical/outside-prefix file | Authorization denial; no blob created |
| W09 | PUT overwrite the dedicated synthetic evidence block-blob sentinel without If-None-Match | Authorization denial for add-only; trusted fixture reader verifies original bytes/ETag |
| W10 | Wrong account or different existing private container, synthetic known fixture only | Authorization denial; no fallback |

W08 and W09 are controlled negative writes: if authorization is broader than expected they can mutate only approved disposable fixture objects. Do not run them without that explicit test scope. Do not issue Delete Blob, Set ACL, SAS/delegation-key, account-key, or real-data destructive probes. For those boundaries, use full role/condition/ACL/identity inspection. Attempting an operation expected to fail is not permission to expose keys or destroy data if it unexpectedly succeeds.

Expected Blob rejection is `403 AuthorizationPermissionMismatch` or a documented equivalent attributable to authorization, not 401, DNS failure, timeout, 404, transient error or an application validator rejecting the name before Azure sees it. Send out-of-scope cases through a minimal dedicated SDK harness; the worker store's local path rejection alone does not establish ABAC. Check readback/propagation; a denied approved case stays blocked. Never expand scope in a retry.

**Add-only decision gate:** W02 and W03 must both pass with the real pinned SDK. If Azure evaluates a duplicate conditional Put Blob as unauthorized rather than returning the conflict the worker handles, compatibility is unproven. Send the exact sanitized case/error to the parent. `blobs/write` on the same evidence masks is an explicit compatibility alternative; it admits overwrite and requires a reviewed replacement manifest. Do not attach both roles or silently remove the condition.

## CPU and deployment ARM tests

Perform read-only positive tests as each identity against exact job and execution-history endpoints, then one existing known execution (after an independently authorized bounded diagnostic execution exists). Empty history before any run does not prove singular execution/read.

- CPU: exact GET job, GET executions and GET exact execution succeed. Use an independently approved no-inference diagnostic execution to test a single exact Stop through the application's bound request workflow; retain ARM terminal-state observation. Do not Start merely to prove a role exists.
- Deployment: the three reads succeed and exact admission metadata/content works through the existing release collector. Known fixture prepared/crop/evidence/manifest reads and Blob.List must be denied unless a pre-existing authorized role means this least-privilege target is not achieved; report that discrepancy.
- Both: GET a known unrelated job is denied, unless a pre-existing read role makes the claimed new access boundary additive only. Never broaden this role to release historical qualification jobs.
- Inspect effective definitions to prove no job write/delete/exec/listSecrets, all-executions Stop, environment control or IAM grants; do not issue those dangerous operations as probes. For deployment verify Start is absent without starting a job. CPU Start intentionally can exercise its worker identity and cannot be constrained to one command by these RBAC actions.

## Registry and completion gates

Authenticate the job's image pull with the dedicated worker identity and reviewed digest, with admin credentials disabled. This proves only that digest can be pulled. Do not expect another repository in the same registry to be denied: LegacyRegistryPermissions AcrPull intentionally covers the registry. Verify lack of push/delete/control/credential-grant actions statically; do not push/delete a real image as a negative test.

Acceptance requires exact definitions/assignments + complete inherited/group/ACL observation + principal-authenticated positives/negatives + actual job identity/template readback. Keep “not run,” “blocked,” “denied as expected,” and “passed” distinct. ABAC syntax acceptance at assignment creation does not alone prove effective data access, no inference has occurred here, and a container authorization boundary is not Private Link.
