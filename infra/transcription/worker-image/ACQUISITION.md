# Source-only acquisition → sealed → offline image

This is the buildable path when no offline dependency/model bundle exists. It
requires **separate approval to run the online builder and incur its charges**.
The source preparation command is local, offline and does not require Docker.
No command in this document was executed against ACR while preparing the code.

## What is and is not immutable

`Dockerfile.acquire-and-build` uses the same exact PyTorch base digest in three
named stages:

1. `acquisition`: explicitly authorized public downloads and Python dependency
   resolution. Exact Node archive, original-author source/config/weight hashes and
   top-level Python versions are checked. Node runtime dependencies use the
   existing frozen pnpm lock. Package lifecycle scripts are disabled for Node.
   Python setuptools is first fixed to the author's `78.1.1`; the remaining
   installation uses `--no-build-isolation`, so source builds cannot silently
   create an unrecorded isolated build environment.
2. `offline`: accepts only the resulting sealed context, rechecks every byte and
   pin, and assembles the runtime with `RUN --network=none`. It checks the complete
   effective Python inventory, `pip check`, imports, Node version and actual
   production-mode worker import without starting the worker.
   Checksum verification omits successful per-file lines while retaining strict
   format checks, visible failures and fail-closed installer gating.
3. Final runtime: copies the verified environments and model snapshots from the
   offline stage. It contains no bootstrap script or package-resolution startup.
   The existing worker starts under UID/GID 10001 with HF offline settings.

Python transitive versions are **resolved once during this acquisition**, not
already fully hash-locked. A later new acquisition can produce different bytes.
The captured pip reports/freeze, effective distribution inventory, model/archive
hashes, frozen Node lock, bootstrap-tool lock and complete sealed file inventory
identify the actual result. The final built image has immutable contents/digest;
this is not a byte-reproducible Python dependency-build claim. If recovered probe
inventories are supplied later, compare them and resolve differences before
claiming parity with that probe. No such parity is currently claimed.

The runtime retains this evidence in `/opt/worker-build/`, including
`verification.json`, `bundle.json`, `SHA256SUMS`, `input-pins.json`,
`python-receipt.json`, `acquisition-receipt.json`, and `acquisition-evidence/`.
No model initialization or GPU use occurs in any image-build stage.

## 1. Make the small source context locally

Run in the final source checkout. Use a new absolute output path outside it:

```sh
python3 -I -S infra/transcription/worker-image/acquire_inputs.py prepare \
  --repo "$PWD" \
  --output /tmp/service-road-transcription-acquisition-001
```

The helper copies only the reviewed adapter/worker/shared source, exact manifests,
requirements, Node workspace/package lock/manifests and build helpers. It creates
an explicit-allowlist `.dockerignore` and `acquisition-source.json`; retain the
printed source-manifest hash in the build record. It does not copy `.env`, local
node_modules, personal audio, secrets, Git state or existing work/output trees.
No downloads, installation, registry access, Docker call or cloud write occurs.
Do not build from the broad checkout root or append unrelated files to this
context. The acquisition stage checks its received source inventory again.

## 2. Review, then run one explicitly authorized build

The owner/operator supplies the **existing approved registry** and a new tag. The
commands below do not create a registry or grant access; do not run them merely
because this document contains them. Use the already authorized identity/session,
and do not pass cloud credentials, HF tokens, SAS URLs or arbitrary build secrets.

Use the prepared `acr-task.yaml` with an ACR **quick task**, which explicitly sets
`DOCKER_BUILDKIT=1` in the build-step environment. Microsoft documents this
requirement in its [ACR Tasks YAML build reference](https://learn.microsoft.com/en-us/azure/container-registry/container-registry-tasks-reference-yaml#build).
Do not assume a quick `az acr build` enables BuildKit or pass DOCKER_BUILDKIT as a
Dockerfile build argument instead. The task uses the unique ACR run ID as its tag.

```sh
timeout --signal=TERM --kill-after=30s 95m az acr run \
  --registry APPROVED_EXISTING_REGISTRY \
  --file acr-task.yaml \
  --timeout 5400 \
  /tmp/service-road-transcription-acquisition-001
```

The quick task creates no recurring task resource. It builds
`$Registry/service-road-transcription:$ID`, then explicitly pushes that
same image only after the build succeeds. Build is bounded to 5100 seconds, push
to 1200 seconds, and the server-side run to 5400 seconds. Both steps have zero
retries. The overall deadline still limits the combined run, so the push receives
at most the time remaining under that cap. The outer 95-minute
CLI timeout does not prove a remote run stopped. Retain the returned run ID and
observe that same run to a terminal state; do not start an unexamined duplicate
if the client disconnects. Build charges and the one image publication must both
be authorized. If BuildKit or per-instruction network isolation fails, stop and
retain the failure instead of removing the offline-stage guard.

A local Docker operator can instead use the same source context:

```sh
timeout --signal=TERM --kill-after=30s 90m docker build \
  --platform=linux/amd64 --pull=false \
  --build-arg ALLOW_ONLINE_ACQUISITION=true \
  --file /tmp/service-road-transcription-acquisition-001/Dockerfile.acquire-and-build \
  --tag service-road-transcription:REVIEWED_UNIQUE_TAG \
  /tmp/service-road-transcription-acquisition-001
```

The acquisition stage itself has a 60-minute deadline plus 30-second kill grace.
Individual processes have tighter limits: initial Python installation 15 minutes;
frozen Node install 10 minutes; export 5 minutes; seal 20 minutes. Each public
HTTP read has a 60-second socket timeout, official Node archive is at most 64 MiB,
model weights at most 12 GiB each, and the final context at most 32 GiB/200,000
files. Any error, hash mismatch, unknown source, incomplete download, external
Node symlink, transitive incompatibility or production import failure stops the
build. There is no fallback model, base tag, unpinned runtime install or retrying
GPU job.

BuildKit support for per-instruction `RUN --network=none` is required. If the
selected builder does not support it, fail and choose an already approved capable
builder; do not remove offline-stage isolation. No external Dockerfile frontend
is fetched by these recipes.

## 3. Record and qualify the actual result

After a successful build, retain the exact ACR run, actual registry manifest
digest, source-manifest hash and `/opt/worker-build` evidence. A tag alone is not
an immutable image identity. An image build does not establish container-job
permissions, identity isolation, T4 compatibility, exact-WAV transcription,
completion/cancellation, owner acceptance or private application deployment.
Those remain separate authorization/qualification gates. Never mark a model
license or `inlineWavQualified` cleared based on this recipe.

The online stage contacts only the named public ecosystems: official Node,
PyPI/package files, official npm registry and Hugging Face model/CDN downloads.
It uses no account login or private package registry. The Node acquisition uses
[pnpm's frozen install](https://pnpm.io/11.x/cli/install) and
[standalone deployment](https://pnpm.io/11.x/cli/deploy); the code independently
checks that the export is self-contained rather than assuming that property.
