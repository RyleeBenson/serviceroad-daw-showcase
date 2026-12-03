# One source-only image context, no build dispatched

`assemble_context.py --native-source-archive /verified/pinned-native-source.tar.gz --cmake-wheel /verified/cmake.whl --application-source-commit EXACT_PUBLISHED_COMMIT --output /fresh/absolute/directory` verifies the full
recovered source roster, exact bounded-prefill overlay and official CMake wheel,
then copies only explicitly selected generic implementation files. It does not
copy private evidence, audio, credentials, mock engines, tests or model weights.
Run only after the host/native source freeze. A new directory is required.

`Dockerfile` reuses the exact retained CUDA builder and accepted waveform image.
It compiles only the two new native executables with static GGML and T4
architecture 75-real, offline and with two build workers. The original waveform
files and models are inherited unchanged; all additions are isolated under
`/opt/source-development`. Existing separately deployed continuation is not
modified or substituted.

The post-build checker verifies actual ELF binary bytes and dependency names,
the six generic host files, accepted reconstruction executable, seven retained
waveform files, pinned model bytes and inherited Python package versions. It
does not execute a CUDA binary or require driver injection on the CPU builder.
No GPU-loading, source-adherence, runtime or acoustic claim follows from it.

It emits an eight-file `host-manifest.json` and `package-receipt.json` with actual
binary hashes. The final image digest and deployment-template identity are
externally bound by the trusted coordinator and launch environment; they cannot
be embedded self-referentially in the image. Source commit, source roster and
build-context identity are retained inside the image.

`acr-task.yaml` is a prepared single quick-task pattern based on the existing
repository's accepted packaging route. It builds, reads the actual static
receipt with networking disabled, and only then pushes one unique run-ID tag.
It has zero retries and no inference step. The lead must verify fresh budget,
existing registry rights, source commit/context and exact maximum before any
dispatch. No command here grants that authority or creates a new policy.

The lead must retain the actual build run, logs, resulting image digest, package
receipt and host manifest. A lost scheduling response requires reconciliation
before retry. No alternative CUDA stack, package fetch during build, new model,
permission expansion or paid compile trial is an automatic fallback.

The application source commit is distinct from the pinned upstream engine commit.
The assembler requires it explicitly and records every selected file hash; the
release owner must independently match those bytes to that published commit.
Never use the pre-edit baseline commit to label new uncommitted implementation.
