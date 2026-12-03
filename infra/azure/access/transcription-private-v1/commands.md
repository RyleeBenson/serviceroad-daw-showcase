# Commands for the authorized operator: review before execution

These commands were prepared, not executed. Do not install Azure CLI, log in, switch subscriptions, elevate permissions, or retrieve credentials incidentally. Use the existing authorized Azure executor. Stop if any read is denied; do not turn a failed read into an empty/idle result. Use a new local output directory for each observation.

## 1. Read-only preflight

```sh
set -euo pipefail
umask 077
SUB=a4211249-b721-479a-be91-2df04ba5dfe8
TENANT=3a90e527-7993-406a-b98f-bd6afd16e869
BASE=/subscriptions/$SUB
JOB=$BASE/resourceGroups/<resource-group>/providers/Microsoft.App/jobs/sr-transcription-t4
IDENTITY=$BASE/resourceGroups/<resource-group>/providers/Microsoft.ManagedIdentity/userAssignedIdentities/id-sr-transcription-t4
ACCOUNT=$BASE/resourceGroups/<resource-group>/providers/Microsoft.Storage/storageAccounts/<storage-account>
CONTAINER=$ACCOUNT/blobServices/default/containers/service-road-assets
REGISTRY=$BASE/resourceGroups/<resource-group>/providers/Microsoft.ContainerRegistry/registries/srdawcpua4211249wus3
RUNTIME=c6d53a8b-2394-4a3c-9817-a6d9ff54f94e
DEPLOY=64bae792-6607-4cb3-846f-60b65f273f88
PLAN=infra/azure/access/transcription-private-v1
OUT=/tmp/transcription-iam-observation-20261005
mkdir "$OUT" # Fails rather than overwriting a prior observation.
az account show --query '{id:id,tenantId:tenantId}' --output json > "$OUT/account.json"
python3 -c 'import json,sys;x=json.load(open(sys.argv[1]));assert x=={"id":sys.argv[2],"tenantId":sys.argv[3]},"Wrong active subscription/tenant"' "$OUT/account.json" "$SUB" "$TENANT"
az identity show -g <resource-group> -n id-serviceroad-daw-runtime-wus3 --output json > "$OUT/cpu-runtime.json"
az identity show -g <resource-group> -n id-serviceroad-daw-deploy-wus3 --output json > "$OUT/deploy.json"
az containerapp env show -g <resource-group> -n <container-env> --output json > "$OUT/environment.json"
az acr show -g <resource-group> -n srdawcpua4211249wus3 --output json > "$OUT/registry.json"
az storage account show -g <resource-group> -n <storage-account> --output json > "$OUT/storage.json"
az rest --method get --url "https://management.azure.com$CONTAINER?api-version=2023-05-01" --output json > "$OUT/container.json"
az rest --method get --url "https://management.azure.com$ACCOUNT/blobServices/default?api-version=2023-05-01" --output json > "$OUT/blob-service.json"
az provider operation show --namespace Microsoft.App --output json > "$OUT/app-operations.json"
az provider operation show --namespace Microsoft.Storage --output json > "$OUT/storage-operations.json"
```

Compare identity IDs/principal IDs/tenant to the manifest. Verify current HNS state, private container, disabled anonymous Blob access, registry admin/anonymous disabled, `roleAssignmentMode=LegacyRegistryPermissions`, approved workload profile and environment ID. Record firewall/default network action, private endpoints, soft delete, versioning and immutability as observations. Do not change them. Verify each exact action in the provider-operation catalog, including singular `execution/read` and `stop/execution/action`; if unavailable, block rather than choose a wildcard.

Read the exact job and identity. An authenticated 404/ResourceNotFound establishes absence. AuthorizationFailed, network errors or incomplete pagination do not. These expected-absence reads are intentionally not hidden behind `|| true`.

```sh
az rest --method get --url "https://management.azure.com$JOB?api-version=2025-07-01" --output json
az identity show -g <resource-group> -n id-sr-transcription-t4 --output json
```

Inspect the CPU/deployment's inherited role assignments at the job/container/registry, resolving every actual roleDefinitionId. Include transitive group grants if supported; missing group/management-group visibility is an audit gap, not an absence of access. Do not grant Graph permissions merely to complete this check. An already connected administrator may supply equivalent read-only evidence.

```sh
for pid in "$RUNTIME" "$DEPLOY"; do
  for spec in "job|$JOB" "blob|$CONTAINER" "registry|$REGISTRY"; do
    label=${spec%%|*}; scope=${spec#*|}
    az role assignment list --assignee "$pid" --scope "$scope" --include-inherited --include-groups \
      --fill-principal-name false --fill-role-definition-name false --output json > "$OUT/$pid-$label-inherited.json"
  done
done
```

## 2. Explicitly approved identity creation (cloud mutation)

**Already performed by the parent at 2026-10-05T02:53:23Z; do not repeat it.** The retained identity receipt supplies principal `d32e43cf-5731-4b67-b32f-0ab89fb3bb5d`, client `10eb8cc4-577b-49ea-a89e-823183d3122a` and the expected tenant. The create command below is historical/reference only. The job creation itself belongs to the separately pinned job-template review. Use show and render for the remaining work.

```sh
az identity create --subscription "$SUB" --resource-group <resource-group> \
  --name id-sr-transcription-t4 --location westus3 --only-show-errors --output json > "$OUT/worker-created.json"
az identity show --subscription "$SUB" --resource-group <resource-group> \
  --name id-sr-transcription-t4 --only-show-errors --output json > "$OUT/worker-identity.json"
python3 "$PLAN/render.py" --worker-identity "$OUT/worker-identity.json" --output "$OUT/resolved"
```

Worker `principalId` is used for assignments; its `clientId` is used for `TRANSCRIPTION_MANAGED_IDENTITY_CLIENT_ID`; its resource ID is used in the job identity/registry configuration. Do not interchange these. Inspect new worker effective grants at each exact target and all subscription descendant scopes before adding access; it must not inherit broader read/write/SQL/Foundry/IAM authority. Repeat inherited/group checks from step 1 with this principal.

## 3. Roles and assignments (cloud mutations; inspect exact generated commands)

The offline renderer creates deterministic exact IDs. Before each proposed PUT, GET that exact ID using API `2022-04-01`. Proceed only for authenticated absence, or an already identical resource that can simply be retained. Also search the four role names tenant/subscription-wide for collisions; do not overwrite a different custom role. Preserve readbacks, including conditions. The four definitions contain no wildcards.

```sh
cat "$OUT/resolved/apply.commands.sh.txt"
# Select and run reviewed commands individually, after checking the actual preconditions.
# Do not source the whole file, and do not send unresolved/null worker assignment requests.
```

Grant worker data/pull and deployment reads only after the new identity is verified. Job-scoped assignments wait until the approved job exists. Grant CPU Start last, after reviewing: the one worker identity is the only identity exposed to containers, no secrets/init containers/extra containers, the image's default supervisor entrypoint without command/args overrides, exact image digest, Manual trigger, retry limit 0, parallelism/completion count 1, and the reviewed hard timeout. Do not manually shadow built-in `CONTAINER_APP_JOB_NAME` or `CONTAINER_APP_JOB_EXECUTION_NAME`. Current image defaults are hard timeout 600 seconds, retention reserve 75 seconds, startup 180 seconds, storage operations 10 seconds, selected duration 30 seconds; provider origin is loopback `http://127.0.0.1:8791`. The package deliberately grants no Managed Identity Operator to CPU/deployment and no managed-environment read.

The current package chooses create-only evidence. There is no automatically executable read/write fallback. If the parent intentionally chooses a compatibility role with `blobs/write`, prepare a new role, condition and assignment for review; do not assign write alongside add then call it create-only.

## 4. Exact definition/assignment readback

For every manifest `roleDefinitions[].id` and every resolved `roleAssignments[].id`, issue an exact GET and retain its complete JSON (not a projected role-name listing):

```sh
az rest --method get --url "https://management.azure.com$EXACT_ROLE_OR_ASSIGNMENT_ID?api-version=2022-04-01" --output json
```

Collect custom role responses as the array `definitions.json` and the six assignment responses as the array `assignments.json`; never include token responses. Then:

```sh
python3 "$PLAN/verify_readback.py" --manifest "$OUT/resolved/manifest.json" \
  --definitions "$OUT/definitions.json" --assignments "$OUT/assignments.json"
```

This verifies exact definitions/assignments only. Repeat inherited/group/sibling scope checks afterward, compare before/after against the six intended grants, and resolve all inherited definitions. Broader grants, an unexpected identity, no condition, wrong conditionVersion, extra actions or changed job template block dispatch. Keep source/manifest hashes and observation timestamps. A propagation delay may justify another bounded read/qualification attempt; never broaden grants to make a denied request pass.

## 5. Principal-authenticated read probes

These commands must run as the named workload identity through its existing authorized session, not as the provisioning administrator. Do not export a token, save credentials, attach identities elsewhere, or run `az login --identity` on the wrong machine. Use the existing managed-identity SDK in the worker and the existing deployment OIDC/runtime sessions.

```sh
# Deployment identity: exact job + history + current admission, never List blobs.
az rest --method get --url "https://management.azure.com$JOB?api-version=2025-07-01" --output json
az rest --method get --url "https://management.azure.com$JOB/executions?api-version=2025-07-01" --output json
az storage blob show --account-name <storage-account> --container-name service-road-assets \
  --name transcription-dispatch/admission.json --auth-mode login --output json
```

A missing admission Blob is valid only as authenticated `BlobNotFound` after the intended permission boundary is established. Release safety must use the existing collector's bounded metadata/download/CAS-stability behavior, not just this `show` example. Do not query secrets or infer idle from a denied history read. A later approved live job start is an external state change and may incur GPU cost; this file does not perform it.
