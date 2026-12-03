# Isolated CPU bootstrap and approval packet

Source preparation, 2026-10-02. This directory does not authorize or perform cloud actions.
The one deployment target is `../target.v1.json`; `../target_config.py` feeds both
infrastructure rendering and every CPU release/readback command. Existing GPU assets,
SQL, Blob and Foundry remain in their current groups. No second API/domain implementation
is introduced. `unverified` fields are intentionally not deployment receipts.

## Stage A: new infrastructure only

Render locally, without credentials or network access:

```sh
python3 infra/azure/bootstrap/render_bootstrap.py > /tmp/cpu-bootstrap.json
python3 -m json.tool /tmp/cpu-bootstrap.json > /dev/null
node --test services/control-plane/test/isolated-cpu-target.test.mjs services/control-plane/test/deployment-contract.test.mjs
```

The subscription-level ARM template declares a new resource group and one incremental
nested deployment, with exactly eight resources inside it:

| Resource | Exact proposed target / properties |
| --- | --- |
| Resource group | `<resource-group>`, West US 3 |
| VNet | `vnet-serviceroad-daw-wus3`, `10.47.0.0/23` |
| Dedicated subnet | `snet-serviceroad-daw-cpu`, `10.47.0.0/24`; delegated to `Microsoft.App/environments`; classic `Microsoft.Sql` service endpoint in West US 3 |
| NAT | `nat-serviceroad-daw-wus3`, Standard, four-minute idle timeout |
| NAT address | `pip-serviceroad-daw-egress-wus3`, Standard Regional Static IPv4, allocated by Azure; no address is guessed |
| Environment | `<container-env>`, external workload-profiles environment; exactly one Consumption profile, no Dedicated profile |
| CPU registry | `srdawcpua4211249wus3.azurecr.io`, Basic, legacy/RBAC registry permissions; admin user and anonymous pull disabled; ARM-audience Entra authentication enabled for managed-identity pulls |
| Pull identity | `id-serviceroad-daw-pull-wus3`, created with no role assignments |
| Runtime identity | `id-serviceroad-daw-runtime-wus3`, created with no role assignments |
| Release identity | `id-serviceroad-daw-deploy-wus3`, created with no role assignments or federation |

Azure also creates and owns the explicitly named infrastructure group
`<resource-group>` and its platform-managed network resources. Do not
precreate that group or modify/remove its resources. These resources incur charges.
The template selects Azure Monitor as the app log destination but creates no diagnostic
settings, workspace or log sink. Persistent log export therefore remains unconfigured;
review its destination, retention and cost before enabling it.

This stage creates **no Container App, images, role definitions/assignments, OIDC
federation, SQL rule/user/data, Blob mutation, Foundry grant, T4 ingress change, Pages
binding, DNS change, provider request or migration**. It does not reuse or attempt to
convert `<container-env>`. The SQL service endpoint alone grants no SQL access.

### Owner approval required before executing Stage A

Approve creation of the exact resources above in subscription
`a4211249-b721-479a-be91-2df04ba5dfe8`, tenant
`3a90e527-7993-406a-b98f-bd6afd16e869`, including recurring charges and the new subnet's
NAT/service-endpoint configuration. Identity creation is distinct from approval to grant
those identities access. Recheck resource/name availability, provider registration,
policy/quota and CIDR overlap immediately before creation. A name availability result
is not a reservation. If a target resource already exists, stop and inspect ownership
and drift; an incremental template can update resources and must not be treated as a
blind create-only command. Do not register providers or relax policies automatically.

After approval, a separately authorized operator can apply the reviewed bytes with the
fixed subscription selected. This example is documentation, never called by CI:

```sh
az deployment sub create --subscription a4211249-b721-479a-be91-2df04ba5dfe8 --location westus3 --name serviceroad-isolated-cpu-v1 --template-file /tmp/cpu-bootstrap.json
```

Both outer resources are conditioned on the exact subscription and tenant. A mismatch
performs zero resource declarations and emits `BLOCKED_WRONG_SUBSCRIPTION_OR_TENANT_NO_RESOURCES_CREATED`; treat that output as a blocked deployment, not successful creation.
Record exact template SHA-256, deployment result and each created resource's ID/state.
Read the nested deployment outputs to obtain the actual NAT address and the three
identities' client/principal IDs. Read back the subnet NAT/delegation/service endpoint,
CAE profile/subnet, registry SKU/mode/auth policies, and absence of unintended resources.
An ARM success alone does not qualify application/network/data access. No Azure
validation, what-if, authentication, deployment or role/network mutation was run to
prepare this source.

## Stage B: separately approved network, data and persistent access

`../permission-plan.v1.json` enumerates exact scopes/actions as a proposal. It contains
no executable role assignment resources. Obtain explicit approval for the actual
verified principal IDs and each expansion of persistent access before applying it.
No blanket Contributor, Owner, User Access Administrator, account-key permission,
network write or GPU/shared-registry permission belongs to the ordinary release identity.

1. **CPU-only registry:** grant the new pull identity `AcrPull` only on the new ACR.
   Release needs registry read plus pull/push only on that ACR. No delete or ACR Tasks.
   The shared RBAC-only `<registry>` is untouched; CPU releases must never be
   able to push or overwrite GPU images. Only the new pull/runtime identities attach
   to the CPU app, with pull lifecycle `None` and runtime lifecycle `Main`.
2. **App release:** after app creation, grant only app read/write and revision/replica
   reads at `ca-serviceroad-control-api`. Allow read/join only at the new CAE and
   read/assign only for the two attached CPU identities; release can read its own
   identity to verify the login client ID. The first app may require the separately
   listed temporary app-only custom role on the new dedicated CPU RG if Azure rejects
   a grant scoped to the absent app. That exception can create other apps in that new
   group, so disclose it; remove it and narrow to the exact app after bootstrap.
   Do not substitute a shared-group Contributor grant. A CLI permission failure is
   a review gate, never authority to broaden the role.
3. **SQL networking:** add one VNet rule named `vnet-serviceroad-daw-cpu-wus3` on existing
   `srserviceroadcontrol260924`, pointing only to the new exact CPU subnet ID; require
   the service endpoint to exist (`ignoreMissingVnetServiceEndpoint=false`). Preserve
   Selected networks, public-network-access policy and all existing firewall rules;
   leave Allow Azure services false. No SQL private endpoint or broad IP range is needed.
4. **SQL runtime:** create an Entra contained database principal for the verified runtime
   principal in `service-road-control`; allow CONNECT plus the object-specific
   SELECT/INSERT/UPDATE matrix in the plan. It covers 32 tables, with UPDATE on only
   12 mutable tables. Runtime source uses no SQL DELETE or DDL. No db_owner,
   db_ddladmin, db_datawriter, schema-wide grant or SchemaMigrations access is needed.
   Migration execution and any directory permission needed for principal resolution
   are separate operator decisions, never runtime grants.
5. **Blob:** current `blob.mjs` uses download/exists and conditional block-blob uploads;
   grant only blob read/write data actions at private `service-road-assets`.
   `asset-store.mjs` really does delete a newly uploaded `assets/*` orphan on dedup or
   SQL-write failure, using `deleteSnapshots=include`. Preserve that existing behavior
   with a separate delete-only custom role conditioned to the `assets/*` blob path.
   Validate the condition and absence of inherited delete permissions; if Azure cannot
   enforce it, stop rather than grant container-wide delete. No receipt-prefix delete,
   blob-version/permanent-delete, account keys, container create or ACL change is needed.
   Soft delete/versioning were off in the observed baseline, so authorized asset cleanup
   can be irreversible. Conditional writes protect receipts in the application; ordinary
   Blob write permission by itself is not immutable/WORM storage or a retention policy.
6. **Foundry, only when provider enablement is approved:** model verification needs
   `Microsoft.CognitiveServices/accounts/deployments/read` at the existing exact model
   deployment. Current provider code POSTs Responses and requires only
   `Microsoft.CognitiveServices/accounts/OpenAI/responses/write` at the existing Foundry
   account. It does not retrieve/delete Responses, upload files or manage deployments.
   Account-scoped inference can authorize other models if the identity is compromised;
   the application's exact deployment pin is not an Azure model-scoped access guarantee.
7. **T4 network, separately:** after NAT creation/readback, append exactly one allow /32
   for the actual NAT IPv4 to `ca-serviceroad-yue2-gpu` in its existing stage group.
   First read and preserve the full existing ingress restrictions including the owner's
   /32; append a distinct `serviceroad-daw-nat` rule. Preserve renderer digest, revision,
   profile, scale, identity and all other configuration. This is not part of Stage A or
   the release identity's permissions. Do not contact its health/models/inference routes
   merely to test infrastructure, since that can wake paid GPU capacity.
8. **OIDC, separately:** verify actual current `SelfMadeSE/ServiceRoadDAW` subject
   customization and immutable repository/owner IDs. Review exact GitHub issuer,
   audience and subject for `cpu-production` and receive action-time approval before
   creating the new release identity's federation. No guessed legacy subject is provided.
   Do not save keys/tokens or configure credentials in source. The environment name does
   not imply required-reviewer protection on the present private repository plan.

## Stage C: first CPU app, then ordinary releases

The owner-only current-main workflow remains the release entry point. It reruns full CI
for the exact SHA, loads that tested image archive, verifies commit/archive/image-ID,
pushes only to the isolated ACR and deploys the resulting digest. Exact-resource
ARM PUT creates the approved absent app; PATCH updates the verified existing app.
The pinned CLI update-YAML path lists secrets, so it is deliberately not used; no
secret-list or provider-registration permission is added to the release identity.
Before PATCH, the current and desired templates must have no init containers, volumes,
service bindings or volume mounts. Configured Dapr sidecars, runtime/dev-service
features and secrets are rejected; Dapr is accepted only when absent or explicitly
disabled. The same execution boundary is checked on desired/app/active-revision
readback and still-running prior revisions. JSON Merge Patch omissions must not
silently preserve an unreviewed executable path. Unexpected configuration requires
operator review; the release does not silently clear it or guess safe defaults. It never rebuilds in
the credentialed job. All resource/group/identity/registry pins come from target.v1.json.
Live runtime client ID must match the managed identity readback; release client ID must
match the new deploy identity. Required Access values are still independently verified.

Only set cost/bootstrap/provider gates after their actual evidence exists. First app
creation (`mode=bootstrap`) is independently approved and always dispatch-disabled.
Ordinary releases cannot create infra, roles, federation, SQL/Blob data or network rules.
They retain the existing old-worker drain guard, immutable images, Consumption total
2 vCPU/4 GiB, min1/max1 and rigorous revision/replica readback. Provider enablement is
another decision after network, permissions, queue review and bounded inference spend.
Pages publication/cutover and authenticated end-to-end acceptance remain separate.

## Cost approval is not a spending cap

Public-retail estimate retrieved 2026-10-02: roughly **$67.12/month** for provisioned
NAT, up to three public IPs, managed Standard LB and Basic ACR alone (730 hours), even
before a CPU app is running. With the fixed CPU allocation, the new-infrastructure
estimate is **$114.42/month idle-eligible** to **$224.80/month continuously active**.
The platform may not retain its default egress IP after NAT; subtract $3.65/month only
if billing/readback confirms that. Usage, logs, request volume, tax and existing
Blob/Foundry/GPU costs are additional. Existing SQL continuously online adds about
$256.46–$380.88/month in the quoted allocation scenarios. These are estimates, not
hard caps; scale1 can overlap revisions during replacement, and stopping the app does
not stop NAT/IP/LB/registry charges. Reconfirm material allocation, region, plan or
billing differences; resource deletion/shutdown needs its own authorization.

## Static validation and primary sources

The bootstrap resource shapes/API versions were checked against the official ARM
JSON schemas, including nested subscription-to-group deployment. Local schema
validation is not ARM what-if, quota/policy validation, availability or a live test.
All source-only tests can run without Azure credentials. Full repository acceptance:
`pnpm test:dev`, `pnpm test:control`, `pnpm test:web`, `pnpm test:parity`, `pnpm check`,
`pnpm build`; CI additionally builds/smoke-tests the CPU Docker artifact.

- [CAE ARM schema](https://learn.microsoft.com/en-us/azure/templates/microsoft.app/2025-07-01/managedenvironments)
- [VNet schema](https://learn.microsoft.com/en-us/azure/templates/microsoft.network/2024-05-01/virtualnetworks), [NAT schema](https://learn.microsoft.com/en-us/azure/templates/microsoft.network/2024-05-01/natgateways), [IPv4 schema](https://learn.microsoft.com/en-us/azure/templates/microsoft.network/2024-05-01/publicipaddresses)
- [ACR schema and explicit RBAC mode](https://learn.microsoft.com/en-us/azure/templates/microsoft.containerregistry/2025-11-01/registries)
- [Identity schema](https://learn.microsoft.com/en-us/azure/templates/microsoft.managedidentity/2023-01-31/userassignedidentities)
- [Workload-profiles subnet, NAT and managed-resource costs](https://learn.microsoft.com/en-us/azure/container-apps/custom-virtual-networks)
- [Azure resource permissions](https://learn.microsoft.com/en-us/azure/role-based-access-control/permissions/compute), [registry permissions](https://learn.microsoft.com/en-us/azure/role-based-access-control/permissions/containers), [storage permissions](https://learn.microsoft.com/en-us/azure/role-based-access-control/permissions/storage), [Foundry permissions](https://learn.microsoft.com/en-us/azure/role-based-access-control/permissions/ai-machine-learning)
- [Blob path conditions](https://learn.microsoft.com/en-us/azure/storage/blobs/storage-auth-abac-examples)
- [Official Azure ARM JSON schemas](https://github.com/Azure/azure-resource-manager-schemas)


### Optional sampled-performance allocation

The original two-container baseline remains 2 vCPU / 4 GiB. After separate
sampled qualification and owner-approved activation, the reviewed manifest adds
one sampled-worker at 1 vCPU / 2 GiB: total 3 vCPU / 6 GiB with min1/max1.
This is a 50% increase in configured CPU and memory, not a prediction of the
billed cost. Confirm the existing workload-profile Consumption environment before
activation and continue cost observation. The sampler does not invoke the GPU
renderer. Existing provider/composer gates remain independent.
