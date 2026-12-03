# Existing YuE2 audio-prefix continuation command

Status: the earlier artifact reached CUDA execution in private Studio, but Blob
publication failed before listening acceptance. The local timing/publication
repair below has focused offline receipt/packaging checks only; its derived
native source has not yet been compiled or executed. Reconstruction files and
executable remain unchanged.

## Purpose and boundary

The narrow `yue2-continue` C++ command calls the existing pinned
`GenerationPipeline::generate(SongRequest, GenerationRunOptions, GenerationControl)`.
It reads selected audio, encodes real source semantic IDs, assigns them to
`SongRequest.semantic_prefix`, and supplies either authenticated `abc_prefix` or
explicit complete-total `abc`. It uses the existing Q8_0 generator, F16 semantic
tokenizer, F16 realaudio NAR adapter, F16 VAE, and Qwen tokenizer. It does not add
a model, sampler-backed performer, transcription runtime, external API, C ABI
extension. The exact continuation-only native derivation is recorded in
`continuation-prefix-budget.patch.json`; retained source inputs are unchanged.

The app authenticates same-Song source Take/Asset/hash, original half-open range,
revision, extraction/transcription mapping, and native ABC dialect. It retains
original bytes/rate and crops the selected original-rate interval before any
explicit 48 kHz float32 conversion. The C++ command independently inspects native
ABC and the runner verifies selected hashes and dimensions. Native inspection
alone does not establish transcription clock accuracy or semantic equivalence.

## Files and schemas

Every attempt is a new private server-owned directory; no caller-supplied path
is accepted in JSON. The trusted server supplies runtime paths on the CLI.

- `request.json`: `serviceroad.continuation.native.request.v1`
- `input/selected.wav`: exact selected conversion, float32 48 kHz mono/stereo
- `input/conditioning.abc`: UTF-8 native Vocal/Ins-compatible score, terminal newline
- `source-conversion.json`, `conditioning-evidence.json`: app lineage evidence
- `cancel.request`: cooperative cancellation marker
- `output/source-semantic.i32`: P real source IDs, little-endian int32
- `output/semantic.i32`: N combined IDs; N > P and original prefix is byte-equal
- `output/latent.f32`: N × 64 finite float32 values
- `output/abc-tokens.i32`: actual ordinary-token ABC IDs
- `output/conditioning.abc`: actual native-selected full score
- `output/tokenizer-input-mono24.f32`: exact native tokenizer input
- `output/full.wav`: full generated source-plus-extension float32 stereo recording
- `output/suffix.wav`: exact separately identified derivative of full output
- `output/native-result.json`: `serviceroad.continuation.native.result.v1`
- `logs/continue.log`: stage/backend/complete source coverage evidence
- `result.json`: `serviceroad.continuation.result.v1`, request binding, runtime pins,
  effective native result, coverage, and all ten artifact hashes/byte counts

`tests/test_contract.py::fixture` gives the complete request shape; no request
field has an implicit runner default. Generation defaults in that fixture are
exactly the retained native structs. Runtime settings are server-supplied.

Artifact keys are `sourceSemantic`, `semantic`, `latents`, `abc`, `abcTokens`,
`full`, `suffix`, `tokenizerInput`, `nativeResult`, `log`. All paths are fixed
under output or logs. Failed results never become successful/audio artifacts.
The Blob worker publishes diagnostic logs only on failure, retains local partial
outputs, and uploads its terminal result after every referenced artifact.

## Extension and preservation semantics

For `abc_prefix`, `extension.naturalMaxSeconds` is the ceiling for NEW score
material; do not add source duration. The native helper computes added bar
allowance then adds retained source bars. Explicit `targetBars` is instead the
TOTAL score bar count, requires `endingMode: outro`, and must exceed input bars.
A zero natural ceiling preserves the native unlimited-to-context behavior.
For a positive natural ceiling with no target bars, an ABC prefix must allow at
least one native source-score bar. The wrapper checks its actual inspected
duration/bar before loading tokenizer or model files; it never silently expands
a shorter ceiling to native fitting's one-bar minimum. Native inspection uses
the final standalone meter/tempo fields, with seconds/bar = numerator × 240 /
(tempo × denominator). This is not an invented fixed-second minimum, and the
same ABC planning rule applies with an explicit semantic budget.
For `complete_abc`, `totalScoreConfirmed: true` asserts a supplied TOTAL
source-plus-extension score. The native natural planning ceiling is not applied
to this branch. The initial app route admits only source-derived `abc_prefix`;
future complete/protected-score routes need separate protection enforcement.
For normal score-aligned complete ABC, the wrapper applies the exact no-model
`fit_abc_score_to_bars` when a target is supplied and rejects a fitted/actual
score that no longer extends beyond P source frames. Explicit semantic-budget
mode is separately receipted as the native advanced bypass of normal score
alignment; it must never be advertised as exact total-score duration.

Native fitting may reserialize header/paired blocks or change generated ties near
a fitted boundary. For real-audio prefix continuation, the outro cannot consume
retained source bars. A source-boundary tie that fitting would otherwise shorten
is rejected before semantic generation instead of silently rewriting the source. The receipt retains input/output ABC, input bar/time measurements,
actual `inputPrefixBytePreserved`, and truncation/repair flags. Byte inequality
is not itself proof of lost music; equality is not proof of acoustic alignment.
The adapter does not claim source-score semantic equivalence. Original audio and
source semantic IDs remain immutable.

For source P and combined N, the exact retained decoder lattice is:

- full sample frames = 1920 N − 64, 48 kHz stereo
- suffix interval = [1920 P, 1920 N − 64)
- suffix sample frames = 1920 (N − P) − 64

The −64 affects the output end, not the internal splice start. The runner checks
suffix PCM byte equality against that exact interval of full output. Original
PCM is never regenerated into the retained clip or stretched to tokenizer time.
The app places only suffix after the retained source endpoint and retains full
output as separate generated evidence/alternate. Tokenizer rounding means P/25
seconds can differ from actual source duration. The native receptive field
crosses the cut, so this mapping does not attest an acoustically seamless join.

## Context and runtime controls

Actual encoded prompt + ABC + P + new semantic budget must fit 24,576. Prefix
planning checks actual initial text/ABC plus the declared planning budget before
model loading; native checks again after the actual planned ABC is available.
The runner independently checks returned context and source prefix. Neither
source truncation nor automatic CPU fallback is allowed. There is no imported
60-second reconstruction ceiling; the existing semantic tokenizer's genuine
one-second minimum remains. Its existing coverage patch merges final subsecond
tails into the previous 30-second window, and the runner checks every window and
zero dropped samples. Source bounds are limited by actual native context.

The receipt distinguishes requested settings from effective AR min/max tokens.
Implicit real-audio `abc_prefix` budgeting uses only added bars on the final
native meter/tempo clock: ceil((final bars - input bars) × final seconds/bar ×25).
It does not count notation padding or score/audio clock differences as new music.
The established 50-frame (two-second) ending allowance and context limits remain;
the requested new-score duration is not an exact waveform ceiling. Complete-score
budgeting still uses actual total score minus P. Explicit budgets retain native
CFG context adjustment as `contextBudgetAdjusted`. The receipt records the actual
`semantic.minimum` and versioned `semantic.budgetBasis`; both independent verifiers
recompute that floor rather than trusting the returned effective setting.
Sampling numbers are returned as actual float32 values. Native bounds come from
`src/autoregressive.cpp:1129–1137` (temperature 0..5, top-p >0..1,
repetition penalty >0, penalty window 1..100) and `src/generation.cpp:906–910`
(guidance 0..20); they are not added musical product limits. Threads 1..64
retain the historical runner operational bound. NAR exposes only
`odeSteps` and `contextLength` in the pinned API; there is no invented NAR CFG or
time-shift control. The adapter strength is fixed 1.0 and model timestep shift
is the pinned model's existing 1.0. Device, attention, threads, VAE tiling and
model residency are explicit. `keepModels: false` releases AR before VAE.

The runner requires the inherited task deadline, polls cancellation, sends
SIGTERM and uses the existing five-second termination grace before SIGKILL.
Native tokenizer has no cooperative callback; the supervisor bounds it.
The runner atomically claims `.continuation-owner`; competing/restarted
invocations cannot publish a terminal result for an already owned attempt.
The native command also atomically claims its output directory. The Blob
entrypoint gives its runner a new attempt-only process group, forwards
cancellation, waits for exit, and kills orphan descendants when the runner
ends. No unrelated process group is signalled.
C++ checks cancellation before/after tokenization and throughout native pipeline
callbacks. Cancellation never silently changes into a completed result.

## Recovered sources and build handoff

`source-pins.json` hashes all 2,285 regular files from the existing retained
`yue2-waveform-cuda-build-context-v2.tar.gz` inside
`GPU-INTEGRATION-HANDOFF-20261006.zip`. All copied `pinned-api` headers are exact
archive bytes and are used only for isolated syntax checks. The library source
is not duplicated or edited here. The native engine/ggml commits and both
existing patch SHA-256 identities are in `runtime-provenance.json`.
`models-manifest.json` is an exact recovered copy, itself hash-verified.

A later authorized build can supply a clean retained source tree as
`YUE2_SOURCE_DIR` to this directory's CMake project, with
`CONTINUATION_CUDA=ON`. The project checks the complete source inventory and
hashes before evaluating its CMake; it never fetches source or models. It links
only `yue2-continue` plus the existing native JSON parser against the exact
static library. Existing reconstruction targets/images are not overwritten.
`assemble_context.py` and `Dockerfile.in` provide the source-only image packaging
handoff below. They do not dispatch a build, CI, publication, job, or deployment.

The runner command is:

    python runner.py --request /absolute/attempt/request.json \
      --models /absolute/models --engine /absolute/bin/yue2-continue \
      --timeout-seconds INHERITED_EXECUTION_DEADLINE

`--validate-only` verifies the prepared request/input boundary without model
access. It is not a successful generation result.

The Blob entrypoint is `blob_worker.py`. It requires
`CONTINUATION_REQUEST_BLOB`, `CONTINUATION_REQUEST_SHA256`,
`CONTINUATION_OUTPUT_PREFIX`, `CONTINUATION_STORAGE_ACCOUNT`,
`CONTINUATION_CLIENT_ID`, and `CONTINUATION_RUN_TIMEOUT`. Optional server-owned
configuration is `CONTINUATION_CONTAINER`, `CONTINUATION_WORK_ROOT`,
`CONTINUATION_MODELS`, `CONTINUATION_ENGINE`. Namespaces are
`continuation-jobs/v1/requests/<attempt UUID>/` and
`continuation-jobs/v1/outputs/<same attempt UUID>/`. Authentication is existing
managed identity at execution time, never credentials in request files.

Interrupted or uncertain Blob publication remains outcome-unknown. The worker
does not replay inference or retry create-only uploads. Recovery first checks
this exact attempt for a final result and its referenced artifacts; no terminal
result means no completed audio is adopted. Resume/publication recovery beyond
that check is not implemented by this worker. A cancellation racing the final
network write can leave an uncertain remote outcome, requiring that same read.
The local exact runner result and partial files are retained for inspection.

## Checks and remaining qualification

Executed safely offline:

- Independent guarded review: all 44 checks passed, including the 32 checks
  below plus real scoped SIGTERM/escalation/orphan cleanup with inert children
  and fully mocked Blob publication/cancellation/tampered-input scenarios

- C++17 syntax-only against recovered headers with `-Wall -Wextra -Werror`
- Python source compilation without cloud imports
- Six packaging tests, plus actual source-only context assembly from each
  retained archive format; no Docker invocation
- 32 stdlib tests: request validation, hashes, duplicate JSON, symlinks, mode
  distinctions, native lower/context bounds and >60s input, new ID generation,
  prefix equality, latent/PCM finite shapes, exact suffix bytes and −64 edge,
  actual context budgets, tail-coverage evidence, cancellation before model
  access, concurrent invocation ownership, fitted complete-total score rejection,
  inert-child scoped cancellation, distinct Blob namespace and failed-output
  publication filtering

Fixtures are expressly synthetic boundary tests. The separate actual CPU build
establishes native linkage. Neither establishes CUDA memory, generation
throughput, neural output, provenance
of an actual generated recording, listening quality, or artist Keep acceptance.
A future release must build once from exact pins, record executable/image
identities, qualify the real AR/NAR/VAE device/residency path and cancellation,
then exercise the connected Studio continuation/listening/Undo/reopen journey.
The app distinguishes a reviewed exact artifact from an observed qualified
runtime. Its explicitly configured `private_studio_acceptance` mode may admit
the first private Studio check for an `artifact_reviewed` image/binary/runner
identity without inventing an earlier inference receipt. Only an actual verified
receipt establishes `runtime_verified`; artist Keep remains musical acceptance.
This source package does not set either deployment configuration. Inherited
reconstruction GPU evidence is not continuation qualification.

### Actual local CPU compile and link

GCC/G++ 14.2.0 and GNU Make 4.4.1 compiled and linked `yue2-continue` against
all 2,285 verified retained regular source files. Initially CMake was absent;
the approved official PyPI CMake 3.31.10 manylinux x86_64 wheel was SHA-verified
and installed only under a separate temporary tooling directory. Its SHA is
`3c17bb24dba15f8ecc3fd706afe04264410ef88796f4115c119327c961d5dc57`.
No global packages/settings changed. Configure and build used a credential-free
environment, all GPU/remote/optional backends off, no fetches, and no models.
The final linked binary is 2,842,520 bytes, SHA-256
`6a765cfbec2189e670291052bd0cd258a780d511c587840e19693f53ef7028f8`.
`nm` confirms linked `GenerationPipeline::generate` implementations. This CPU
binary is evidence, not the future CUDA serving artifact. The archived source
has no Git metadata, so ggml's embedded build commit is `unknown`; its exact
file hashes and retained commit identity are independently pinned.

The final linked command was also executed only for two deterministic synthetic
preflight failures with an empty model directory. At 4/4 and 120 BPM, 1.999
seconds rejects at the one-bar guard; 2 seconds passes that guard and fails at
the missing local Qwen vocabulary. No weights or inference were involved.
Both used scrubbed environment, a 10-second timeout, and CPU/memory/file bounds.
Optional syscall tracing was unavailable due to ptrace policy; there is no claim
of syscall-level network instrumentation. The pre-model path was inspected.
An actual CMake negative check rejected an extra unpinned CUDA source, and all
2,285 extracted source hashes were verified unchanged after removing that test.

## Image build context handoff (not executed)

The retained runtime digest is
`sha256:81a9d571cc0de34366f9d7c2afc247d8b3d6fcbab765c69edbfe89c2d9f1c2a3`.
Its repository reference must be supplied from the verified existing job
configuration; it is not guessed here. The assembler accepts only that immutable
digest, never a tag or a different image. The retained CUDA devel base is
`docker.io/nvidia/cuda@sha256:6617a625f4090c76c545a0e7d63f2e441718ef9af7f4efe7dd1242a29e289fd7`.

The context uses the already reviewed local CMake wheel above. Official provenance:
[CMake download page](https://cmake.org/download/) links to the
[PyPI CMake project](https://pypi.org/project/cmake/3.31.10/). The exact wheel is
`cmake-3.31.10-py3-none-manylinux_2_12_x86_64.manylinux2010_x86_64.whl`.
No tool or source download is performed by the assembler/Dockerfile.

    python assemble_context.py \
      --native-source-archive /retained/pinned-native-source.tar.gz \
      --cmake-wheel /verified/cmake-3.31.10-py3-none-manylinux_2_12_x86_64.manylinux2010_x86_64.whl \
      --waveform-runtime-image "$VERIFIED_WAVEFORM_RUNTIME_IMAGE" \
      --output /fresh/continuation-build-context

This creates a fresh directory, validates the retained inner archive and every
native file, writes no links, checks the complete source set, and copies only
the named new wrapper/runtime files. `BUILD-SHA256SUMS` covers the context;
`build-context.json` binds the source, wrapper, runner, transport, models and
provenance hashes to both immutable image inputs and the exact wheel.
`retained-source-archive.json` binds the separately persisted deterministic
source-only TAR.GZ to the original source pins. Its 2,285 entries are the exact
regular native files, sorted with zero time/owner metadata, and contain no Git
metadata, model files, build outputs, caches or links. The assembler validates
both the TAR.GZ hash and every member before writing; `package_check.py` retains
and verifies that archive identity in the final runtime package receipt.
`--archive /retained/GPU-INTEGRATION-HANDOFF-20261006.zip` remains supported as an
alternative recovery input. The public CMake wheel is not embedded in the source
backup; its exact version, official provenance and hash are recorded above.

The later separately authorized image build is one ordinary multi-stage build:

    docker build --network=none --file /fresh/continuation-build-context/Dockerfile \
      --tag LOCAL_REVIEW_TAG /fresh/continuation-build-context

This command is documentation, not an executed build or a publication. The
existing waveform image supplies Python for wheel extraction. The retained CUDA
devel stage supplies the compiler/make/nvcc; CMake comes from that verified wheel.
No apt, pip, Git fetch, model fetch, GPU execution, or registry push is part of
the recipe. Missing compiler/make tools fail explicitly. Their availability in
that exact devel image remains untested; if absent, reviewed hash-locked package
inputs are needed before a future build. Pinned source/base/wheel plus captured
actual tool versions are not a claim of bit-for-bit compiler reproducibility.

The new image leaves `/opt/waveform` intact, adds `/opt/continuation`, verifies
the retained reconstruction executable/scripts and every baked model byte/hash,
checks existing Python package versions, then records
`/opt/continuation/package-receipt.json`. This includes binary/runner/transport/
provenance/model/context hashes and hashes of CMake cache and compiler versions.
The default entrypoint runs `blob_worker.py` as UID/GID 10001. No models are
redownloaded; a missing or mismatched inherited file fails the build.

A later release must retain this package receipt and the actual resulting
registry manifest digest, bind them to the existing job's reviewed template and
app runtime configuration, and distinguish first private Studio acceptance from
observed runtime qualification. The receipt does not know or invent its future
registry digest. No current job or cloud resource is changed by this handoff.

## Exact native timing derivation

The source-only archive and its descriptor remain the original retained inputs.
`source-pins.json` names the effective derived files and the exact JSON patch hash.
The assembler reconstructs and verifies the original pin-set identity, verifies
every retained source byte, applies each unique literal replacement in memory,
and checks every derived file hash before writing a fresh build context. It never
modifies the archive or applies fuzzy patches. The image receipt and runtime
provenance bind the new patch, wrapper, runner and source pins; the app capability
identity changes with this derivation. An old failed attempt is never replayed or
relabelled as a result from these repaired bytes.
