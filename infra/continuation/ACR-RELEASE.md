# One-build continuation release

This is a prepared release recipe, not evidence that a build or publication ran.
It uses the existing ACR, immutable reconstruction/model layers and reviewed
source-only context. No GPU execution, model acquisition, persistent ACR task,
new identity, role grant or Container Apps job is part of this recipe.

## Exact inputs and context

Read back the existing registry and reconstruction job before using their retained
identities. The recovered registry is `srdawcpua4211249wus3` in
`<resource-group>`, subscription
`a4211249-b721-479a-be91-2df04ba5dfe8`. Its existing private-image gate is
`infra/azure/verify-cpu-registry.py`; it requires the reviewed legacy-RBAC mode,
admin credentials disabled and anonymous pull disabled. Do not change these
settings to make a build work.

The retained source archive is `pinned-native-source.tar.gz`, SHA-256
`69174122d462484dca0fca0ef2d3dce9065bdc42ebb3e0aad4b85a3b76d7826d`.
The CMake wheel and both immutable images remain exactly those in `README.md`.
Assemble in a fresh directory outside the repository:

```sh
python3 -I -S infra/continuation/assemble_context.py \
  --native-source-archive /verified/pinned-native-source.tar.gz \
  --cmake-wheel /verified/cmake-3.31.10-py3-none-manylinux_2_12_x86_64.manylinux2010_x86_64.whl \
  --waveform-runtime-image srdawcpua4211249wus3.azurecr.io/service-road-waveform-yue2@sha256:81a9d571cc0de34366f9d7c2afc247d8b3d6fcbab765c69edbfe89c2d9f1c2a3 \
  --output /fresh/continuation-build-context
```

The assembler now includes `acr-task.yaml` in its named files and checksum
inventory. Transfer only this sealed context to the authorized Azure operator;
never the broad checkout, local credentials, audio, node_modules or work trees.
Verify `BUILD-SHA256SUMS` after transfer, and preserve its hash plus
`build-context.json` before scheduling the build.

## One quick task, one resulting image

Run only after the release owner verifies authorization, the existing session,
registry and available build entitlement. This command uploads the context,
incurs Azure build charges and publishes one unique run-ID tag:

```sh
az acr run \
  --subscription a4211249-b721-479a-be91-2df04ba5dfe8 \
  --resource-group <resource-group> \
  --registry srdawcpua4211249wus3 \
  --file acr-task.yaml --platform linux/amd64 --timeout 3600 \
  --no-wait --output json /fresh/continuation-build-context
```

Record the returned run ID immediately. Read that same run with
`az acr task show-run --registry srdawcpua4211249wus3 --run-id RUN_ID` and its
logs with `az acr task logs --registry srdawcpua4211249wus3 --run-id RUN_ID`.
Include the same explicit subscription/resource group where supported.
If scheduling acknowledgement is lost, reconcile the existing registry runs
before any retry. A disconnected CLI or elapsed local timeout is not evidence
that a remote run stopped.

The YAML enables BuildKit explicitly; `--network=none` applies to image build
instructions, not the builder's necessary immutable base-image pulls or final
registry push. The native compilation uses two parallel workers. The server-side
run is bounded to 3600 seconds, build step to 3300 seconds, package-receipt read
to 30 seconds, and push to 600 seconds under the same remaining run deadline.
There are no build or receipt retries and no test/inference step. The receipt
step overrides the image entrypoint with `/bin/sh`, disables its network,
prints the actual native executable SHA-256 and the already-produced package
receipt between explicit markers. It never starts the Blob worker
or native executable. The push occurs only after build and receipt read succeed.

The image layers containing existing models are inherited unchanged. No extra
registry-cache artifact is created; layer reuse is requested implicitly by the
immutable base and ordinary builder cache, but a cache hit is not asserted.
Compiler/make/nvcc absence in the pinned CUDA devel image remains a possible
build blocker. Fail instead of installing unreviewed mutable packages.

Require terminal success and retain the actual `outputImages` manifest digest,
full package receipt, ACR run identity and source-context hashes. The publication
is `srdawcpua4211249wus3.azurecr.io/service-road-continuation-yue2:RUN_ID`;
deployment must use its actual `@sha256:...`, never just that tag. The package
receipt supplies the actual CUDA `executableSha256` and `runnerSha256` needed by
the app. CPU linkage and a successful image build do not establish GPU runtime
or musical acceptance.

## Existing permissions only

The authenticated build operator needs these existing registry-scope actions:

- `Microsoft.ContainerRegistry/registries/read`
- `Microsoft.ContainerRegistry/registries/listBuildSourceUploadUrl/action`
- `Microsoft.ContainerRegistry/registries/scheduleRun/action`
- `Microsoft.ContainerRegistry/registries/runs/read`
- `Microsoft.ContainerRegistry/registries/runs/listLogSasUrl/action`

The quick task must already be permitted to read the retained runtime repository
and push the new continuation repository; in the verified legacy registry mode,
existing registry-level pull/push authorization covers these repositories.
Do not create persistent task identities, expose admin keys, change registry
auth mode or broaden roles in response to a denial. Check actual caller/task
access rather than inferring it from having a registry URL.

Microsoft currently documents a temporary pause for ACR task runs using Azure
free credits. This is not proof that the owner's subscription is affected. If
the exact approved build is rejected for entitlement, preserve that error and
ask the release owner to choose a permitted route; do not silently spend via
GitHub or create a different service.

## CPU and Pages release

Freeze and publish the complete approved source including any necessary release
wiring first. Dispatch existing `ci.yml` once with that exact current-main commit
and `frontend_mode=build-frontend`. It already builds the CPU image with GHA cache
scope `service-road-cpu-linux-amd64-main-v1`, builds the changed frontend once,
and packages their exact bytes without product suites. Do not add a fourth job:
the existing Azure/Pages selectors require the exact three-job structure.

With the resulting image receipt and continuation runtime settings available,
promote the exact CPU package using `deploy-azure.yml` update with the selected
CI run/attempt, then promote the paired Pages package through `deploy-pages.yml`.
Neither promotion rebuilds. Reconcile active saved work before replacing CPU
workers. The first continuation Studio run requires explicit
`private_studio_acceptance`/`artifact_reviewed` configuration, not a fabricated
`runtime_verified` receipt. Existing reconstruction must retain its own job
template/image identity; any per-execution override is reviewed separately in
the control-plane release wiring.

Sources: [ACR YAML build and command steps](https://learn.microsoft.com/en-us/azure/container-registry/container-registry-tasks-reference-yaml),
[ACR quick-run CLI](https://learn.microsoft.com/en-us/cli/azure/acr#az-acr-run),
[ACR permissions](https://learn.microsoft.com/en-us/azure/role-based-access-control/permissions/containers#microsoftcontainerregistry),
[ACR Tasks and current free-credit notice](https://learn.microsoft.com/en-us/azure/container-registry/container-registry-tasks-overview).
