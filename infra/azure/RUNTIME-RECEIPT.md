# ARM-qualified runtime origin receipt

After a successful ordinary CPU bootstrap/update, the Azure workflow reruns the
complete readback verifier and emits one noncredential artifact:

- Name: `qualified-cpu-runtime-<GitHub run ID>-<run attempt>`
- File: `cpu-runtime.json`
- `schemaVersion: 1`, `armQualified: true`
- `repository`, `sourceCommit`, `githubRunId` (integer), `githubRunAttempt` (integer)
- `appResourceId`, `readyRevision`, `azureOrigin`
- `publicOrigin`, `accessIssuer`, `accessAudience`, `providerDispatchEnabled`, `composerDispatchEnabled` (booleans)

The app ID must be the exact versioned CPU target. `azureOrigin` is derived only
from that actual ARM app's ingress FQDN, validated against the exact app name and
region. The configured public origin, issuer, audience and provider flag must agree
between the qualified actual API and worker. The source/run provenance must match
the owner-dispatched main-branch Azure workflow and its reviewed commit.

First bootstrap has provider dispatch false. A later legitimately enabled release
may emit true; a Pages first-root-configuration consumer must explicitly require
false rather than interpreting every receipt as permission to enable providers.
The artifact contains no tokens, credentials, owner-email allowlist, SQL/Blob data
or full app readback. Claims-only mode emits no runtime artifact.

A consumer must independently verify the successful trusted Azure workflow run,
exact source commit/run attempt, current-main/owner policy, artifact identity and
immutable artifact digest before using the origin. Match the receipt's app scope,
root origin, Access values and provider state to the requested configuration. A
receipt alone is not authority to change Pages, publish assets or mutate DNS.

`armQualified` proves the documented ARM/configuration/revision checks only. It
never claims authenticated browser availability, Access interception, SQL/Blob
round trips, streamed playback or paid generation acceptance. Those remain
separate application-level tests. Seven-day artifact retention also is not a
promise of permanent evidence storage.

The private transcription increment adds `performanceDispatchEnabled` (the existing
sampled family), `transcriptionDispatchEnabled`, and `transcriptionConfiguration`.
The transcription object includes `transport`, `jobResourceId`, `jobContainerName`,
`deploymentDigest`, `configurationSha256`, `jobTemplateSha256`,
`maxSelectedSeconds`, `jobTimeoutSeconds`, and `armTimeoutMs`. Unconfigured job/image
fields and template hash are null. Configuration/template hashes use canonical
JSON; the exact nonsecret template remains in the reviewed release configuration,
not the receipt. API/worker fields must agree and a sampled worker must have
transcription disabled. First-root Pages setup requires it disabled as well.
These are CPU configuration facts, not attestation that a GPU job is provisioned,
ready, private, authorized, or musically accepted. There is no live-readiness
receipt or activation in the checked-in unprovisioned target.

### Transcription template normalization

Transcription configuration/template hashes use the reviewed ARM empty/default
normalization in `TRANSCRIPTION-RELEASE.md`, followed by canonical JSON. Empty
args, null/empty init-container/volume collections and empty-string ephemeral
storage can therefore share a normalized hash with omitted defaults. This does
not assert raw submitted/readback equality. Provisioning evidence retains both
raw canonical representation hashes and their normalized hash; unknown or
meaningful differences remain blocking. A receipt does not establish live GPU,
data-plane isolation or musical acceptance.

### Durable CPU arrangement configuration

`arrangementRenderEnabled` is an explicit boolean shared by the API and existing
persistent control worker. A sampled worker always has this lane disabled. The
owner's Azure update dispatch must explicitly select both
`arrangement_render_enabled=true` and `arrangement_render_gates_verified=true`;
both default false for every run. No new repository variable, credential, worker,
provider permission or persistent capacity setting is required. Bootstrap cannot
enable this lane. The image, SQL/Blob access, bounded job scope and idle/recovery
inventory must be reviewed before selecting those inputs.

The ARM receipt records configuration only. Actual admission also requires the
runtime's fresh compatible arrangement coordinator health evidence. Verify that
through the private application's capabilities response and one bounded actual
SQL/Blob/DSP journey. A matching flag, healthy replica or HTTP 200 alone does not
establish coordinator readiness. An enabled old active/replicated arrangement
revision blocks a later update until separately drained/stopped and reconciled.
