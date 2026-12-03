# Existing-job continuation release

This procedure reuses the existing private CPU API/worker, Blob account, managed
identities, registry and manual GPU job. It creates no infrastructure or access.
Runtime qualification and musical acceptance remain separate from publication.

## Bind the actual built image

After the authorized ACR run succeeds, retain its actual immutable manifest
digest and the complete `/opt/continuation/package-receipt.json` printed from
that same image. Verify their linkage using the ACR run/output-image evidence.
The factory does not contact ACR and cannot establish this linkage by itself.

Read the existing GPU job through ARM `2025-07-01`. Preserve that full readback.
The current reviewed job is
`/subscriptions/<SUBSCRIPTION_ID>/resourceGroups/<resource-group>/providers/Microsoft.App/jobs/sr-waveform-probe-t4`.
Its retained image is
`srdawcpua4211249wus3.azurecr.io/service-road-waveform-yue2@sha256:81a9d571cc0de34366f9d7c2afc247d8b3d6fcbab765c69edbfe89c2d9f1c2a3`.

Only after reviewing the actual built package and registry linkage:

```sh
node infra/azure/render-continuation-runtime.mjs \
  /verified/existing-gpu-job.json /verified/continuation-package-receipt.json \
  "$ACTUAL_CONTINUATION_REGISTRY_IMAGE_AT_DIGEST" --artifact-reviewed \
  > /verified/continuation-control-runtime.json
```

The factory rejects missing or mismatched native/runner/source/model identities,
changed reconstruction bytes, a different registry, unattached GPU identity,
unbounded/retrying jobs and a native timeout that consumes the full replica
deadline. Do not substitute the earlier CPU-linked executable hash, reconstruction
image digest, a tag, or synthetic test evidence for the new CUDA package.

The resulting config is `artifactReviewed: true`,
`executionMode: private_studio_acceptance`, `qualified: false`, and
`qualification.stage: artifact_reviewed`. No earlier inference receipt is
invented. The expected engine pin is calculated from the actual app contract.

## Preserve the persistent GPU job

The config retains the exact persistent ARM template as `baseJobTemplate`.
`jobTemplate` changes only the execution image, command and environment. CPU,
memory, container name and all other template structure remain unchanged.
The explicit command is:

```text
/opt/waveform/venv/bin/python /opt/continuation/blob_worker.py
```

`POST /start` supplies that override for the continuation execution only.
Do not update the persistent job to the continuation image or rely on Docker's
ENTRYPOINT: the existing explicit reconstruction command would override it.
Reconstruction retains its own image, persistent template and provenance.

The factory copies the existing Blob account/container and attached GPU client
identity into `CONTINUATION_STORAGE_ACCOUNT`, `CONTINUATION_CONTAINER`, and
`CONTINUATION_CLIENT_ID`. It retains the existing native deadline in
`CONTINUATION_RUN_TIMEOUT` (the October 16 readback has 480 seconds under a
600-second replica deadline). Dispatch supplies the exact request Blob/hash and
output prefix at execution time; those three values never belong in the base
template. No new credentials are introduced.

## CPU release settings

For the approved first private Studio acceptance, set the reviewed release
variables to:

- `CONTROL_CONTINUATION_ENABLED=true`
- `CONTROL_CONTINUATION_COORDINATOR_ENABLED=true`
- `CONTROL_CONTINUATION_RUNTIME_JSON`: the exact generated JSON above
- `CONTROL_CONTINUATION_GATES_VERIFIED=true`: release-only assertion after the
  image, job, existing access, shared GPU slot and pending-work review

The workflow defaults both flags off. Rendering passes only the three runtime
settings to the existing containers; the API gets coordinator=false and the
worker gets the reviewed coordinator flag. Existing commands remain
`node src/api.mjs` and `node src/worker.mjs`, each with 1 CPU/2 GiB. No other
provider, waveform, transcription or listener settings are changed by this wiring.
The actual pure runtime loader and transport constructor validate the config
before the deployment manifest is emitted. Readback must match all three settings.

Existing Blob/ARM rights must already cover the same assets/container and
read/start/inspect/stop of this same GPU job. The new coordinator stores its
ledger and immutable inputs/results under `continuation-jobs/v1/`; no SQL schema
is added for that ledger. Result adoption uses the existing Song/Asset/Take paths.
Resolve any access denial at its actual boundary; do not broaden permissions.

Before replacing CPU workers, reconcile active or outcome-unknown work using its
saved attempt identities. Azure manual parallelism=1 is per execution, not a
cross-lane lock. The shared durable GPU slot must serialize waveform and
continuation; never infer exclusivity from manualTriggerConfig alone.

## First live acceptance

After exact source/image and container readback, verify the existing worker's
loopback `/healthz` reports a running/ready continuation coordinator. API
continuation capabilities should report privateStudioAcceptance=true and
nativeRuntime=false until actual runtime evidence exists. ARM CPU health alone
does not prove the optional child is ready. The first check uses one reversible
test Song, one exact retained source/transcription binding and one request key.

Retain the actual native result, generated semantics, full recording and exact
forward suffix. Verify GPU backend evidence and saved Take readback, then audition,
edit/Undo/reopen and export in Studio. A lost acknowledgement is reconciled under
the same request key, never replaced with another inference attempt. Only the
actual verified result can support runtime qualification; artist Keep is separate.
