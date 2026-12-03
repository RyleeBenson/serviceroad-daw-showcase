# Inspect the actual CPU release OIDC subject

This is a claims-observation mode of the existing `deploy-azure.yml` workflow's
actual `deploy` job and `cpu-production` environment. It creates no Azure trust,
cloud login, resource, role, image or provider call. A GitHub run and its ordinary
logs/summary are created. The token is held in process memory, signature-verified
using GitHub's exact issuer/JWKS, and never printed, written to a file, saved as an
artifact or exchanged for an Azure credential.

Before the environment-bound job can start, the independent owner/current-main
qualification job must read an already-existing `cpu-production` environment with
exactly one selected branch policy: type `branch`, name `main`, no wildcard/tag
policies. Missing environment, insufficient metadata access, broad policy or any
owner/current-main mismatch fails closed. This prevents a workflow from implicitly
creating an empty environment. Current observed environment ID is 23263774825;
source rechecks its settings rather than treating that observation as permanent.
The job needs only `contents: read`, `actions: read` for environment and subject
customization metadata, and `id-token: write` for requesting the ephemeral token.
The private repository plan's unavailable required-reviewer gate is not assumed.

After this source is reviewed and on current trusted main, the owner dispatches
`Deploy CPU Control Plane to Azure`, inputs `commit=<full exact current main SHA>`
and `mode=qualify-oidc`. This mode skips full build CI and every Azure/image/app
release step. It requires no Azure credentials, Access variables, provider gates,
CPU gates, existing federation or image. Existing bootstrap/update modes still
require their exact owner/current-main guard, full immutable CI image promotion,
cost/access gates and narrow Azure authorization.

The job summary contains only an allowlisted noncredential receipt: exact observed
issuer, audience, subject, repository/owner IDs, main/environment/workflow identity,
run identity and repository subject-customization settings. The observed subject
must be reviewed for its actual scope and stability before configuring federation.
The other signed claims do not add constraints to an Azure federated credential
that matches only issuer/audience/subject. A subject missing sufficient repository
or environment boundaries is a blocker, not an excuse to grant broader trust.
Never infer a legacy subject, print the JWT, or change subject customization as
part of this observation.

## Subsequent nonsecret environment variables

No variables are required for claims-only mode. For a later approved release,
configure these identifiers as environment variables, not credential secrets:

- `AZURE_CLIENT_ID=2ad5265b-49bf-49a0-b15a-71362c76597a` (new deployment identity)
- `AZURE_TENANT_ID=3a90e527-7993-406a-b98f-bd6afd16e869`
- `AZURE_SUBSCRIPTION_ID=a4211249-b721-479a-be91-2df04ba5dfe8`
- `CONTROL_AZURE_CLIENT_ID=c58a6559-4c79-44ae-8f28-604310c00b49` (new runtime identity)

The release still verifies actual identity client/resource IDs after Azure login.
Access origin/issuer/audience/owner values and every approval/verification flag stay
unset until separately verified; this document does not set or approve them.

Sources: [GitHub OIDC claims](https://docs.github.com/en/actions/reference/security/oidc),
[environment metadata permissions](https://docs.github.com/en/rest/deployments/environments),
[branch policy metadata permissions](https://docs.github.com/en/rest/deployments/branch-policies),
[subject customization metadata](https://docs.github.com/en/rest/actions/oidc).
