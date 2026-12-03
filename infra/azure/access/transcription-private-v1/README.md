# Dedicated private transcription: reviewed access plan v1

Prepared 2026-10-05. **This package ran no Azure mutation or live access test.** The parent separately created the approved dedicated identity and supplied verified readback; the manifest is bound to that identity. No role or job creation is claimed. This package connects the existing selected-WAV/manifest/evidence workflow to one dedicated manual T4 job. It does not authorize dispatch, paid inference, a public endpoint, another identity, or login/network changes.

## Authorization and target

Action-specific confirmation in the owner conversation:

- Assistant message `Sentinel_57b4c86abefc8191acf9c0ea9dc1ecf9`: “One specific access change is needed for the live connection: may I create a dedicated private transcription worker, let it read only prepared clips and save transcription results in your existing music storage, and let Studio start, inspect and stop that worker? It also needs read-only access to your private image registry; deployment checks need read-only access to its status and admission record. Studio’s start permission can run code with that worker’s limited file access. No public inference endpoint or login-setting change.”
- Owner message `Sentinel_a6058007fb988191b35895c8a3cfd977`: “Yes you can”.

The parent supplied these observed IDs; re-read them before applying. Azure CLI is not installed in this preparation workspace, so these are not fresh observations by this package.

| Resource | Exact target |
|---|---|
| Subscription / tenant | `a4211249-b721-479a-be91-2df04ba5dfe8` / `3a90e527-7993-406a-b98f-bd6afd16e869` |
| New job | `<resource-group>` / `sr-transcription-t4` |
| Environment / profile | Existing `<container-env>` / `music-t4` |
| Dedicated worker identity | `<resource-group>` / `id-sr-transcription-t4`, `westus3`; principal `d32e43cf-5731-4b67-b32f-0ab89fb3bb5d`, client `10eb8cc4-577b-49ea-a89e-823183d3122a` |
| CPU runtime | `id-serviceroad-daw-runtime-wus3`, principal `c6d53a8b-2394-4a3c-9817-a6d9ff54f94e` |
| Deployment | `id-serviceroad-daw-deploy-wus3`, principal `64bae792-6607-4cb3-846f-60b65f273f88` |
| Storage | `<resource-group>` / `<storage-account>` / `service-road-assets` |
| Private registry | `<resource-group>` / `srdawcpua4211249wus3`, repository `service-road-transcription` |

## Exact grants

Four custom role definitions, six role assignments. Assignable scopes are the relevant RGs; actual assignments are the **one job**, **one Blob container with ABAC**, or **one registry**. Neither runtime nor deployment gets RG-level job access.

1. Worker: Blob read on the fixed-width path masks below, with an explicit `Blob.List` rejection. No container ARM read is necessary for known-name Blob SDK operations.
2. Worker: `blobs/add/action` only on the four evidence filename families. This is the recommended create-only grant. The image's `uploadData` is bounded to a single Put Blob with `If-None-Match: *`; Microsoft documents add/action as sufficient for new block blobs. Do not silently substitute `blobs/write` if qualification fails.
3. Worker: built-in `AcrPull` on the exact registry. **Current LegacyRegistryPermissions mode makes this registry-wide read/pull, including other repositories and metadata. It is not repository-only access.** The parent selected this boundary under the explicit private-registry read-only approval. Do not migrate registry permission mode or create credentials as a workaround.
4. Deployment: Blob read of exactly `transcription-dispatch/admission.json`, explicitly excluding Blob.List.
5. Deployment: `jobs/read`, `jobs/executions/read`, `jobs/execution/read` on the exact job.
6. CPU runtime, granted last: the same three reads plus `jobs/start/action` and `jobs/stop/execution/action` on the exact job. No `jobs/stop/action` (stop all), write/delete, exec, listSecrets, managed-environment read, identity assignment, or IAM permissions.

The CPU's already-authorized Blob access is not changed. The new restricted assignment cannot narrow any broader pre-existing grant. Its present container-wide read/write access means CPU compromise still reaches existing audio; the new worker is the isolation boundary.

### Code-derived Blob paths

`<song>` and `<request>` are canonical lowercase UUIDs; `<sha256>` and `<execution-sha256>` are 64 lowercase hex characters in application code.

| Operation | Paths |
|---|---|
| Worker read | `transcription-inputs/<song>/<request>/prepared-<sha256>.wav` |
| Worker read | `transcription-dispatch/<song>/<request>/manifest.json` |
| Worker read | `transcription-dispatch/<song>/<request>/cancel_requested.json` |
| Worker read + create | `transcription-job-evidence/<song>/<request>/worker_started.json` |
| Worker read + create | `transcription-job-evidence/<song>/<request>/raw_response.json` |
| Worker read + create | `transcription-job-evidence/<song>/<request>/terminal.json` |
| Worker read + create | `transcription-job-evidence/<song>/<request>/runtime_<execution-sha256>.json` |
| Deployment read | `transcription-dispatch/admission.json` |

No whole `transcription-dispatch/*` grant. Worker cannot read admission, dispatch acknowledgements, originals, `crop-*.wav`, canonical `transcription-provider-evidence/*`, SQL, Foundry, keys or delegation keys. It cannot create a prepared WAV, cancel intent, manifest, admission record or canonical completion.

Source files: `services/control-plane/src/audio-transcription-input-store.mjs`, `audio-transcription-job-store.mjs`, `audio-transcription-job-transport.mjs`; `infra/transcription/worker-image/blob-store.mjs` and `runtime.mjs`; `infra/azure/read-transcription-release-state.py`.

### Boundaries that must remain explicit

- Azure StringLike supports `?` and `*`, not a UUID/hex regular expression. This manifest uses exact-width UUID-shaped and 64-character masks, no unrestricted directory `*`. The masks enforce prefix, fixed positions/length, and filename; they do not prove valid hexadecimal characters. The worker validates stricter syntax and binds all paths to its manifest. Azure authorization covers all matching attempts, not only the current request. One persistent identity cannot dynamically bind an assignment to each execution's manifest.
- `blobs/add/action` also includes other create/append/snapshot operations in the permitted path boundary. It is not WORM or content-level attestation. Application conditional creation and blob type must still be verified. Known block-blob overwrite is not part of this grant.
- RBAC assignments are additive; NotActions/conditions are not global denies. Inherited or group grants, HNS ACLs, and other credentials can defeat the intended effective boundary. Observe and stop on these; do not remove existing roles or change network/storage settings incidentally.
- Start can replace the execution template and use the worker's exposed identity. No IAM role limits Start to an image digest or manifest. Keep the job secret-free and attach only the dedicated worker. Digest/command checks and admission are application controls, not Azure authorization restrictions. Approval disclosed this consequence.
- Execution-specific stop permission may stop any named execution under this one job. The application enforces request-to-execution binding; this role does not cryptographically restrict it to the requesting Song.
- `allowBlobPublicAccess=false` and the private container establish anonymous-access restrictions. Observed firewall default Allow means no Private Link claim. Do not add ingress or change registry admin/anonymous settings. Verify current settings before dispatch.

## Artifacts and review order

- `render.py`: offline deterministic role/assignment renderer. Without worker readback it emits unresolved worker assignments, never guessed principal IDs.
- `prepared/manifest.json`: exact plan bound to the parent's verified identity receipt at `realignment/private-transcription-deployment/identity-receipt.json`. The identity was observed created at `2026-10-05T02:53:23Z`; parent subsequently verified its tenant with identity show. This file is not evidence of role assignment or job creation.
- `prepared/requests/`: reviewable role requests and resolved CPU/deployment assignment requests.
- `prepared/apply.commands.sh.txt`: non-executable command list. Every PUT is a cloud mutation and needs the authorized root to complete preflight first.
- `commands.md`: preflight, create/show, readback and comparison commands.
- `negative-tests.md`: disposable-fixture and principal-authenticated acceptance matrix, with dangerous checks kept static.
- `test_manifest.py`: offline contract checks; not an Azure ABAC parser or effective-access proof.

Run local checks with `python3 -m unittest discover -s infra/azure/access/transcription-private-v1 -p 'test_*.py' -v`. Render actual worker assignments only from the verified `az identity show` JSON. A mismatched identity/tenant/location fails closed. Never grant temporary scope at the RG because the job is absent; create and qualify the approved exact job first, then assign at its resource ID.

### Remaining choices / gates

1. Registry-wide AcrPull is the parent's selected current-mode boundary. No grant outside the exact chosen registry is proposed.
2. Qualify `add/action` with the pinned Blob SDK's actual single-shot request before live inference. If incompatible, report the exact authorization result. A separately reviewed `blobs/write` replacement would permit overwriting existing evidence within the same masks; it is not automatic recovery.
3. Job image digest, exact full template, timeout, identity client ID, effective access, capacity and zero active executions are separate live gates. This package does not create the job or start a test job.
4. Deployment read-only history may still be blocked by an older job configuration retained in CPU revisions. Do not broaden the new role to an old qualification job. Reconcile that release constraint with the parent.

## Verified primary references (retrieved 2026-10-05)

- [Container Apps jobs permissions and Start identity consequence](https://learn.microsoft.com/en-us/azure/container-apps/jobs#permissions): explicit operations; built-in operator wildcard includes listSecrets.
- [Job execution history API, pinned 2025-07-01](https://learn.microsoft.com/en-us/rest/api/resource-manager/containerapps/jobs-executions/list?view=rest-resource-manager-containerapps-2025-07-01) and [exact execution stop API](https://learn.microsoft.com/en-us/rest/api/resource-manager/containerapps/jobs/stop-execution?view=rest-resource-manager-containerapps-2025-07-01).
- [Blob actions and ABAC attributes](https://learn.microsoft.com/en-us/azure/storage/blobs/storage-auth-abac-attributes): read includes Blob.List; add supports Blob path.
- [Blob path condition examples](https://learn.microsoft.com/en-us/azure/storage/blobs/storage-auth-abac-examples): path guards must not accidentally leave List allowed.
- [Condition syntax](https://learn.microsoft.com/en-us/azure/role-based-access-control/conditions-format): StringLike masks and set comparisons.
- [Put Blob authorization](https://learn.microsoft.com/en-us/rest/api/storageservices/put-blob#permissions): create-only add versus create/overwrite write.
- [AcrPull definition](https://learn.microsoft.com/en-us/azure/role-based-access-control/built-in-roles/containers#acrpull) and [registry permission modes](https://learn.microsoft.com/en-us/azure/container-registry/container-registry-rbac-built-in-roles-directory-reference): legacy pull remains registry-wide.
- [Custom roles](https://learn.microsoft.com/en-us/azure/role-based-access-control/custom-roles), [condition assignment CLI](https://learn.microsoft.com/en-us/azure/role-based-access-control/conditions-role-assignments-cli), and [inherited assignment inspection](https://learn.microsoft.com/en-us/azure/role-based-access-control/role-assignments-list-cli).
