# Private source-development release binding

This is the release seam for `source_developed_recording`, not runtime qualification or musical acceptance. It reuses the two existing CPU containers and the existing reviewed waveform Job; no new resource, identity, credential, mount or coordinator is introduced.

## Explicit environment settings

The owner-reviewed `cpu-production` environment supplies:

- `CONTROL_SOURCE_DEVELOPMENT_ENABLED`: exactly `true` or `false`, default `false`.
- `CONTROL_SOURCE_DEVELOPMENT_GATES_VERIFIED`: `true` only after the exact artifact, existing Job/access, detached execution and idle/recovery checks are reviewed. Enablement is update-only.
- `CONTROL_SOURCE_DEVELOPMENT_RUNTIME_JSON`: the complete actual runtime configuration, bounded to 256 KiB. The runtime's file route is deliberately unsupported by this deployment, because no runtime-file mount exists.
- Existing `CONTROL_AGGREGATE_STAGE_BUDGET_REQUIRED=true` and `CONTROL_AGGREGATE_STAGE_BUDGET_POLICY_JSON`: schema V3 with a separately priced, exact `sourceDevelopment` route. Preserve the authorized aggregate ceiling, prior carry, standing accrual, source/output listening allowance, original request and source identities. A new route is not fresh spending authority or a reset of history.

Populate actual built image/binary/host-manifest pins and verified original Job readback only. Synthetic tests are never release inputs. The actual application runtime parser requires `executionMode=private_audition_candidate`, `artifactReviewed=true`, `qualified=false`, and an `artifact_reviewed` review with `runtimeQualified=false` and `ownerAccepted=false`. The financial parser independently validates the complete source route, runtime/rate bounds and preserved aggregate policy.

`source_development_release.py` reuses those pure parsers, then matches the runtime and policy's Job resource, complete runtime binding, original template hash, shared Job readback hash, artifact-review hash and hard timeout. No network or provider is called during this validation. Live transport still rechecks actual ARM state, immutable sources, financial admission, retained parent and shared execution slot before any Start.

## Render and verify

The workflow forwards these settings to the existing renderer. Both CPU containers receive identical literal runtime bytes, so full-template PATCH does not strip source configuration. No API-side coordinator is added. Verification rejects missing, duplicate, secret-reference, file-based, mismatched or unpriced source configuration. Historical manifests without this route remain disabled; existing waveform and continuation settings are unchanged.

Before updating, an old active or replicated revision with source admission enabled must be reconciled, including detached GPU work, even when the app reports stopped. This is not permission to terminate work or clear a ledger hold.

Focused offline checks:

`python -m unittest -v test_source_development_release test_continuation_release test_waveform_release`

Run from `infra/azure`. They cover rendering, PATCH byte preservation, synthetic ARM readback qualification, exact budget binding and negative cases. Passing them does not establish a deployed image, native GPU success, complete usable audio, source correspondence or owner Keep.
