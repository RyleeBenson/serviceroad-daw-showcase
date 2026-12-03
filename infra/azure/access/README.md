# Remaining access and network approval bundle

Prepared 2026-10-02 after the isolated infrastructure deployment succeeded. This
package only renders proposed changes; it authenticates nowhere and applies none.
The exact observed identity IDs are in `observed-inputs.2026-10-02.json`, separate
from the single target definition. Recheck identities and assignments immediately
before application; recreating a managed identity changes its IDs.

## Actual principals

| Purpose | Client/application ID | Azure RBAC principal/object ID |
| --- | --- | --- |
| CPU pull | `632bd3af-83c3-454b-8876-1fe6d29de9e6` | `7af6465c-498a-4b03-bc06-207e479e9bbc` |
| CPU runtime | `c58a6559-4c79-44ae-8f28-604310c00b49` | `c6d53a8b-2394-4a3c-9817-a6d9ff54f94e` |
| CPU deploy | `2ad5265b-49bf-49a0-b15a-71362c76597a` | `64bae792-6607-4cb3-846f-60b65f273f88` |

All are the new named identities in `<resource-group>`, tenant
`3a90e527-7993-406a-b98f-bd6afd16e869`. The subscription-scoped Portal inspection
found no Azure role assignments or federation on these identities. That is a dated
observation, not a claim about every possible inherited/cross-subscription grant.
**Azure role assignments use principalId; the Azure SQL external user's SID uses
clientId. They are not interchangeable.**

## Exact proposals and render-only commands

Run commands below from repository root. Each emits reviewed JSON or SQL locally;
none calls Azure. Existing `permission-plan.v1.json` remains the action/scope source.

```sh
python3 infra/azure/access/render_access.py cpu-iam-bootstrap > /tmp/cpu-iam-bootstrap.json
python3 infra/azure/access/render_access.py cpu-iam-steady > /tmp/cpu-iam-steady.json
python3 infra/azure/access/render_access.py runtime-data-iam > /tmp/runtime-data-iam.json
python3 infra/azure/access/render_access.py provider-iam > /tmp/provider-iam.json
python3 infra/azure/access/render_access.py sql-network > /tmp/sql-network.json
python3 infra/azure/access/render_access.py sql-admin-firewall > /tmp/sql-admin-firewall.json
python3 infra/azure/access/render_access.py sql-runtime > /tmp/runtime-grants.sql
python3 infra/azure/access/render_access.py cleanup-requests > /tmp/cleanup-requests.json
```

The IAM templates declare custom roles with containing-resource-group
`assignableScopes`. Those lists only bound where an administrator can assign the
roles. Actual role assignments use the exact resource scopes below, except the
explicit temporary app-creation scope. The templates have subscription/tenant
conditions; the SQL network templates also enforce the existing music group. A
blocked output is not successful configuration. Inspect existing custom role IDs
and exact assignments before applying: incremental ARM is not create-only and an
unexpected existing definition must not be overwritten blindly.

### Deployment scope correction after the first CPU IAM attempt

The first subscription-scope CPU IAM attempt failed because absolute resource IDs
were used as extension-resource `scope` values at subscription scope. The Azure
errors resolved resources under a null resource group and parsed `subscriptions`
as a resource namespace. JSON schema checks validate the field shape, not this ARM
scope-resolution behavior. Do not reuse the original four IAM artifacts.

The corrected IAM templates retain subscription-level role definitions and nest
assignments in an explicit `Microsoft.Resources/deployments` resource targeting the
existing resource group. Resource-scoped assignments use relative provider/type/name
paths; the temporary resource-group assignment omits `scope`. The nested deployment
depends on all its role definitions and uses inner expression evaluation with its
own exact subscription, tenant and group guard. No resource group is created. Role
GUIDs, assignment GUIDs, effective scopes, principals, actions and ABAC conditions
are unchanged. SQL, firewall and cleanup artifacts are unchanged.

Before retry, inspect the failed deployment operations and GET every exact role and
assignment ID. A failed ARM deployment can leave successfully created resources.
Existing definitions must match the reviewed definition completely; unexpected or
incomplete readback blocks retry. Only the corrected independently reviewed artifact
may be applied after the operator verifies that partial state. Offline tests are not
Azure validation or proof of a successful grant.

References: [extension-resource scopes](https://learn.microsoft.com/en-us/azure/azure-resource-manager/templates/scope-extension-resources),
[subscription-to-resource-group deployments](https://learn.microsoft.com/en-us/azure/azure-resource-manager/templates/deploy-to-subscription#scope-to-resource-group),
[role-assignment ARM examples](https://learn.microsoft.com/en-us/azure/role-based-access-control/role-assignments-template).

### CPU deployment and image permissions

`cpu-iam-bootstrap` declares six narrow custom role definitions and seven assignments:

- Pull principal: only `Microsoft.ContainerRegistry/registries/pull/read` on
  `srdawcpua4211249wus3`. It has no data or GPU registry permission
- Deploy principal: registry read/pull/push only on that CPU registry. No delete,
  admin credentials, ACR Tasks or access to `<registry>`. The workflow
  supplies the exact CPU resource group to `az acr login`, avoiding subscription-wide
  resource discovery and any extra read permission for discovering registries
- Deploy principal: app read/write plus revision/replica reads, temporarily at only
  `<resource-group>` because the app does not yet exist. This can create other
  apps in that dedicated group; it cannot create/change a network, CAE, identity,
  role, registry, SQL server, GPU app or resources in another group
- Deploy principal: only read/join on `<container-env>`
- Deploy principal: read/assign only on the new pull/runtime identities, and read-only
  on its own deployment identity. It cannot attach itself to a workload through an
  identity-assign grant

Before image promotion, the release reads the exact ACR resource with API 2025-11-01
and fails closed unless its target, Basic SKU, readiness, admin-disabled, anonymous-
pull-disabled, legacy RBAC mode and enabled ARM-audience authentication are explicit.
Missing fields in the older Portal view do not block reviewing grants; the later
current-API gate must pass before any proprietary image push.

No start/stop/delete/exec/secret-list is used by normal release source or added here.
Stopping/starting an enabled worker after draining remains an operator action with
separate authorization. If an actual platform call requires another action, stop and
review it; never fall back to Contributor.

After the first app exists, apply `cpu-iam-steady` to create the equivalent app-only
assignment at `ca-serviceroad-control-api`, verify it, then execute only the exact
temporary-group assignment deletion described in `cleanup-requests`. The latter
request is documentation, not an automatic cleanup agent. It must not remove the
exact-app assignment or change the six custom role definitions.

### Runtime Blob and SQL

`runtime-data-iam` declares two roles and two assignments at only
`<storage-account>/blobServices/default/containers/service-road-assets`:

1. Blob read and write. Current uploadData/uploadFile use Put Blob/Put Block/Put Block
   List, so `blobs/write` is sufficient; no `add/action` is needed
2. A separate `blobs/delete` role with condition version 2.0 and Blob path
   `StringLike 'assets/*'`. This supports existing orphan rollback/dedup cleanup,
   including snapshots. No receipt-prefix deletion or permanent-delete action

The delete condition technically permits deletion of any blob under assets/*;
“orphan cleanup” describes the code path, not an Azure predicate checking orphan status.
The read/write grant can overwrite blobs throughout that container if misused;
conditional application writes are not an Azure immutability guarantee. Blob soft
delete/versioning were off, so an approved assets cleanup deletion can be irreversible.
Validate the actual ABAC condition and lack of broader/inherited delete access before
asserting the effective boundary. Do not grant Storage Blob Data Contributor instead.

`runtime-grants.sql` is an explicitly approved database-security change, not a
migration. Use the existing Rylee Benson Entra-admin SQL route for
`service-road-control`. It creates the runtime user with documented `WITH SID,
TYPE=E`, deriving SID from the verified **client ID**; it uses no Microsoft Graph
lookup and requests no Directory Readers grant. It fails on the wrong logical SQL server or database, an
existing wrong SID/type/alias, role membership, database/schema/object/role ownership,
  unexpected direct permissions, or
missing application tables. A fresh-session transaction precondition prevents interference with an existing
transaction; a transaction and error rollback protect the change.

It grants CONNECT and only the existing 32-table SELECT/INSERT matrix, with UPDATE
on the 12 mutable tables enumerated in the plan. No DELETE, DDL, SchemaMigrations,
server administration, EXECUTE, db_owner or db_datawriter permission is granted.
Metadata-only readback follows; inspect it rather than assuming execution succeeded.
No actual SQL session or grant was made by preparing these files. The ServerName
guard accepts only the known logical name or its exact database.windows.net FQDN.
If Azure returns another representation, stop and inspect a read-only
SERVERPROPERTY('ServerName') result; do not remove the guard or guess a different server.

### SQL catalog-collation recovery and independent readback

Azure SQL catalog and data collations can differ. The direct-permission drift
comparison therefore applies `COLLATE DATABASE_DEFAULT` to both permission-name
operands. This is an expression-only correction; it does not change database
collation, identity, grant matrix or authorization. The first attempt reported a
collation error. Do not infer rollback merely from the presence of TRY/CATCH and
XACT_ABORT: same-level compilation/recompilation errors can bypass that handler.

Before retry, close the failed Query Editor connection, reconnect through the same
existing Entra-admin route, and inspect a catalog-free `SELECT @@SPID, @@TRANCOUNT,
XACT_STATE();`. Do not commit an uncertain transaction. A different SQL session's
state cannot establish the failed session's outcome. If ambient transaction state
is not clean or metadata readback is incomplete, stop and investigate.

`verify-runtime-grants.sql` reads administrative metadata only. It captures ambient
transaction state before metadata reads and emits one final result set, compatible
with Portal Query Editor's last-result-set display. It compares the exact 87 intended direct
permissions, rejects missing/unexpected grants, grant options and column grants,
and checks the client-ID SID, type E, alias, explicit role memberships, ownership,
36 required tables, target server/database and sufficient metadata visibility.
Current transaction state during the metadata SELECT is reported separately from
the captured ambient state. The Portal was observed returning XACT_STATE=1 with
zero nesting, implicit transactions off and no rows in current-session transaction
DMVs. The verifier therefore requires zero nesting and no current-session transaction
rows, reports the scalar state independently, and rejects an uncommittable state;
it never assumes that scalar 1 establishes a retained outer user transaction. It does not claim that public/inherited effective
permissions or another SQL session have been fully audited.

Offline source tests verify the permission matrix and expression safety. They are
not execution of T-SQL against Azure SQL; only the live reviewed result establishes
whether the approved direct grants exist.

References: [COLLATE](https://learn.microsoft.com/en-us/sql/t-sql/statements/collations?view=sql-server-ver17),
[TRY/CATCH limitations](https://learn.microsoft.com/en-us/sql/t-sql/language-elements/try-catch-transact-sql?view=sql-server-ver17#errors-unaffected-by-a-trycatch-construct),
[XACT_ABORT](https://learn.microsoft.com/en-us/sql/t-sql/statements/set-xact-abort-transact-sql?view=sql-server-ver17),
[Portal Query Editor limitations](https://learn.microsoft.com/en-us/azure/azure-sql/database/query-editor?view=azuresql#query-editor-limitations).

### SQL network and temporary administrative access

`sql-network` adds one rule `vnet-serviceroad-daw-cpu-wus3` to the existing SQL server,
pointing only to the new CPU subnet with `ignoreMissingVnetServiceEndpoint=false`.
The existing three IP firewall rules, Selected networks configuration and disabled
Allow Azure services setting remain unchanged.

The current authenticated cloud-browser SQL editor route needs a separately
approved temporary `90.96.186.111/32` rule named `sql-admin-browser-20261002`. The
`sql-admin-firewall` template adds only that one rule. Recheck the actual current
browser IP immediately beforehand; a changed IP needs review, not a wider range.
Use existing SSO, apply only the approved SQL script, then, on success or failure,
end the session and remove exactly this
new rule and verify the original three-rule baseline: `muse-vm-egress`,
`query-editor-c31f98`, `workstation-egress-20260924`. No original rule is replaced.
The SQL login will wake the currently paused, overage-billed database; the existing
15-minute idle auto-pause remains unchanged. This has usage-dependent cost.

### Foundry inference and renderer network

`provider-iam` is a separate template, not silently bundled into CPU-only access:

- Runtime principal: `Microsoft.CognitiveServices/accounts/deployments/read` only
  on the existing `serviceroad-coproducer-luna` deployment
- Runtime principal: `Microsoft.CognitiveServices/accounts/OpenAI/responses/write`
  at existing account `<ai-resource>`

The Responses permission is account-wide. No documented model-name ABAC restriction
was found for this route; the code pins one deployment but that is not an Azure
security boundary against a compromised identity. No response read/delete, file
upload, deployment management or built-in broad OpenAI role is granted. Source
dispatch stays false; granting access does not authorize a provider call.

The actual static NAT address is `172.182.241.107`. After explicit network approval,
use the T4 Portal Ingress **Add rule** UI to add:

```json
{"name":"serviceroad-daw-nat","description":"Approved isolated CPU NAT HTTPS egress","action":"Allow","ipAddressRange":"172.182.241.107/32"}
```

Preserve the existing `owner-current-ip` Allow `170.203.218.97/32` rule and deny-all-
others mode. The observed 01:54:12 UI snapshot is not full ARM JSON and did not reveal
the existing rule description. Therefore no replacement-array PATCH is generated
from that incomplete snapshot: Add in the Portal preserves unseen original metadata.
Do not change HTTPS/8080 ingress, image/revision/profile/scale/identity or other rules.
No T4 health, model or inference call is included, since those can wake paid GPU.

For an approved automated PATCH later, `t4-network --t4-readback <actual-full-ARM.json>`
requires exact resource/revision/image and a complete allowlist before rendering a
minimal replacement-array body that appends the NAT rule. Re-read before applying,
check concurrency, and compare all original entries afterward. Do not pass a partial
UI observation to that renderer or relabel it a complete ARM readback.

## GitHub environment and exact OIDC qualification

The owner created `cpu-production` environment ID 23263774825 with exactly the main
branch allowed and no tags. No variables/secrets/trust were created by this package.
The separately reviewable `../OIDC-QUALIFICATION.md` patch rechecks those settings
before running the actual deploy job in claims-only mode. No Azure login, image,
resource mutation, provider gate or expensive full build is needed to observe claims.

**Remaining prerequisite:** the actual signed subject is still unknown. Do not
render or apply federation with a guessed legacy/repository string. Once observed,
review its exact scope and stability, then obtain action-time approval for a federated
credential on only `id-serviceroad-daw-deploy-wus3`, issuer
`https://token.actions.githubusercontent.com`, audience `api://AzureADTokenExchange`,
and the exact observed/reviewed subject. No subject-customization change is included.
A subject that permits unwanted repositories/environments/workflows is a blocker.
After verifying the trusted run and receiving that approval, render its exact
noncredential receipt with `render_access.py federation --claims-receipt <receipt.json>`.
This creates a reviewable definition only; it neither configures trust nor treats
a JSON receipt as approval. No federation template was rendered from a live subject
because that subject has not yet been observed.

## Portal versus SQL administrative route

- The authenticated Azure Portal can apply the reviewed subscription-level IAM
  templates through Custom deployment, create the SQL subnet/temporary IP rules,
  add the T4 ingress rule, and later configure the exact federated credential
- The GitHub repository owner can create/read the existing main-only environment,
  publish reviewed workflow source, dispatch claims-only mode, and set nonsecret
  identifiers after the relevant approvals. No credential values need to be saved
- SQL user creation/object grants require the existing Entra-admin Query Editor
  connection. Azure IAM alone cannot replace that database operation. The current
  route also requires the temporary /32 and cleanup described above

Before approving the final bundle, fill in the actual OIDC subject and recheck the
identity, IP and rule observations. Consolidated approval text can then state:

“Approve the reviewed CPU-only deployment/pull roles, runtime SQL/Blob access
(including assets-only orphan/snapshot deletion), disclosed account-wide Foundry
Responses permission, the CPU SQL-subnet rule, T4 NAT 172.182.241.107/32 addition,
and temporary SQL-admin 90.96.186.111/32 access with cleanup; also approve federating
only the verified GitHub cpu-production subject [EXACT OBSERVED SUBJECT] to the new
deploy identity. Existing owner/GPU/data settings stay intact, provider dispatch
stays off, and the SQL admin session may incur its existing usage-based charges.”

That is a draft approval request, not approval. Do not present the placeholder as
an exact subject or proceed without the required approval for persistent access.

## Explicit remaining logging gap

The CPU environment selects Azure Monitor but has no diagnostic sink. Reliable
retained console/system logs are therefore not established. The smallest proposed
follow-up is one environment diagnostic setting exporting exactly
`ContainerAppConsoleLogs` and `ContainerAppSystemLogs` to the existing
`law-serviceroad-wus3` workspace in the music group, after verifying its resource ID,
retention and pricing. No new workspace, allLogs/future categories, HTTP logs,
AllMetrics or retention change is assumed. This is **not included in the IAM/network
bundle** and grants no runtime/release diagnostic-writing permission. Logs may
contain application data and add ingestion/retention costs; approve the destination
and cost scope before configuring it. Current cost estimates are not hard caps.

## Primary references

- [Azure role definitions](https://learn.microsoft.com/en-us/azure/templates/microsoft.authorization/2022-04-01/roledefinitions) and [assignments](https://learn.microsoft.com/en-us/azure/templates/microsoft.authorization/2022-04-01/roleassignments)
- [Blob action/path condition support](https://learn.microsoft.com/en-us/azure/storage/blobs/storage-auth-abac-attributes), [Put Blob](https://learn.microsoft.com/en-us/rest/api/storageservices/put-blob), [Put Block List](https://learn.microsoft.com/en-us/rest/api/storageservices/put-block-list)
- [Azure SQL CREATE USER without validation, client-ID SID example](https://learn.microsoft.com/en-us/sql/t-sql/statements/create-user-transact-sql?view=azuresqldb-current#k-create-a-contained-database-user-from-a-microsoft-entra-principal-without-validation), [service principal ID distinction](https://learn.microsoft.com/en-us/sql/relational-databases/security/authentication-access/authentication-microsoft-entra-create-users-with-nonunique-names?view=sql-server-ver17)
- [SQL VNet rule schema](https://learn.microsoft.com/en-us/azure/templates/microsoft.sql/2023-08-01/servers/virtualnetworkrules)
- [Foundry data actions](https://learn.microsoft.com/en-us/azure/role-based-access-control/permissions/ai-machine-learning)
- [Container Apps diagnostic destinations/categories](https://learn.microsoft.com/en-us/azure/container-apps/log-options)

## Sampled performance rollout

Before deploying the shared-performance API, apply checksum-pinned migration 015
through an approved administrative session, then establish and read back the six
SELECT/INSERT/UPDATE grants on SongPartPerformances and
SongPartPerformanceAttempts for the existing runtime identity. That sampled-only milestone expected 83 direct permissions; the current
publication/capture release verifier expects 87 as described below. Historical 77-permission receipts do not prove
these new rights. There is no new principal, role, DELETE, or schema permission.

Existing arrangement validation queries SongPartPerformances even with sampled
dispatch disabled. Do not deploy first and migrate afterward. API/worker TCP
readiness is not database-schema verification. The existing deployment workflow
does not apply migrations or grants.

The catalog, instrument files, sampled worker, and durable attempt directory
remain separately qualified activation requirements; deploying this source does
not enable them automatically.

### Sampled worker activation and recovery

The optional sampled worker uses the existing runtime identity and existing
SQL/Blob stores. Its local work directory is disposable staging, not a durable
filesystem promise. The immutable request and verified native receipt are
checkpointed before uploads. Restart recovery verifies retained bytes, uses a
fresh global lease, preserves original render-attempt identity, and does not
rerender or delete uncertain uploads. An explicit Recover recording request is
durable and prioritized; an unresolved result is not success.

After the reviewed image qualification, SQL015/017/018 plus the current exact87
intended direct grants, Blob
access and pending-job review are verified for the approved live acceptance,
CONTROL_PERFORMANCE_DISPATCH_ENABLED=true and
CONTROL_PERFORMANCE_GATES_VERIFIED=true add the single sampled-worker container.
It has 1 CPU / 2 GiB, bringing the min-one/max-one CPU app to 3 CPU / 6 GiB
allocated across three containers. API ingress remains8787; sampled wake traffic
remains loopback8032. No extra volumes, secrets, credentials or AzureFiles grants
are needed. This activation is not owner musical acceptance or full feature parity.

The sampled container explicitly disables YuE/provider and composer inference.
Each dispatch family retains its own gates. Before later image updates, the
existing pre-update guard requires all active execution families drained/stopped;
it is not valid to claim a new manifest has disabled an old running process.

## Publication and recording-capture rollout

The source permission proposal and read-only verifier now include exactly SELECT
and INSERT on `dbo.SongPlanPublications` and `dbo.SongRecordingCaptures`, taking
the expected direct-permission count from 83 to 87. This source change is not
approval or evidence of live grants. Historical verification remains historical.
Before this release, use the existing authorized administrative session to read
schema, trigger, identity and current object-permission metadata. If absent, apply
reviewed migrations 017 and 018 separately under deployment authority; they add
immutable association tables and do not grant privileges. Their new object-level
permissions require explicit action-time security approval before any GRANT.

The only incremental permission proposal is SELECT, INSERT on each of those two
objects to the existing exact `id-serviceroad-daw-runtime-wus3` principal. No UPDATE,
DELETE, role, schema-wide grant, new principal, credential, or network change is
included. Do not run the full historical grant bootstrap merely to add these four
permissions. Reverify all 87 intended direct permissions and absence of ownership,
role or unexpected-permission drift afterward. The release workflow performs no
SQL migration or security operation, and ARM health does not prove schema readiness.
