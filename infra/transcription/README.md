# Original-author transcription runtime, private qualification only

## Artist workflow and missing connection

The workflow is **selected recording → retained exact WAV → original-author
transcription → reviewable native or explicitly derived ABC**. The editable result
must retain every supported selected note and its lineage; a transcription/notation
failure must retain its evidence instead of starting the model again.

This adapter closes the prepared-input/runtime boundary for the separately
versioned `service-road-sheetsage2-author-v1` protocol. It does not replace the Song,
source preparation, durable attempts, Node response validator, score review, or
reference import. The older `audio-cpp-sheetsage2-task-run-v1` is a different
backend contract and must never parse this envelope.

It is **not deployed or live-qualified**. No weights were fetched and no inference,
GPU job, production service, SQL/Blob operation, or Work task was started while
implementing/testing it. The project's current target is **private personal use**.
The published model terms still need review for that intended use; commercial
deployment is outside the project's current goal and is not a blocker imposed by
this adapter. Technical runtime qualification remains required for private use.

## Runtime contract

`author_adapter.py` provides:

- `run`: exact prepared WAV through the pinned author decoder, stitcher, and
  exporter; retain native evidence first, then optionally attempt conversion-only
  native-duration recovery in a separate directory.
- `recover`: a **new output directory**, from a prior completed envelope and its
  hash-checked retained WAV/native artifacts, without model initialization.
- `serve`: serialized, loopback-only HTTP POST `/v1/tasks/run` around `run`.
- `replay`: recorded fixture transport/conversion qualification, visibly marked
  `inference.mode="recorded-fixture"` and `inputBinding="unverified-recorded-fixture"`.
  It is never live inference and must be rejected by the live Node factory.

Import and `--help` are inert: no torch/numpy/transformers/Hugging Face imports,
model initialization, network access, package installation, or filesystem writes.
Model loading requires the explicit `--initialize-model` CLI flag and an existing
local cache. All HF calls use `local_files_only=True`, `token=False`, pinned model
and code revisions, and offline environment flags. There is no downloader, login,
credential-saving, public-ingress, rendering, or model-discovery command.

### Exact input and bounded scope

- The canonical **44-byte RIFF header + mono PCM16 little-endian data, 24,000 Hz**
  produced by Service Road's existing preparer is accepted. No ancillary chunks,
  URLs, alternative codecs, floating-point WAV, mismatched lengths, hidden trailing
  bytes, or request-supplied model parameters are accepted.
- Minimum 1,025 samples; maximum 7,200,000 samples (**300 seconds, one author
  window**). Oversized input is rejected, never truncated. This is the current
  backend qualification limit, **not a product/song-duration limit**.
- The exact WAV is retained as `input/prepared.wav`. SHA256, byte count, decimal
  sample count, format, and exact sample-derived duration travel in `preparedWav`.
  Its zero-relative selected extent is never replaced by a symbolic horizon.
- PCM16 values become float32 via `/32768.0` and are passed directly to the author's
  array input at 24 kHz. No FFmpeg reload, resampling, normalization, or `max_seconds`
  crop occurs. Author zero-padding of the encoder's 300-second window is unchanged.
- HTTP body maximum is 20 MiB. Canonical base64 and fixed `max_tokens:5120` only.
  The response maximum is **16 MiB including JSON and all inline output artifacts**.
  On overflow, no prefix is represented as a complete envelope: complete local
  evidence remains, and a bounded explicit `RESPONSE_TOO_LARGE` error is returned.

### Request and envelope

Request (same transport shape as the existing Node client, distinct protocol):

```json
{"model":"m-a-p/SheetSage2","request":{"audio_base64":"...","max_tokens":5120}}
```

The schema is [`envelope.schema.json`](envelope.schema.json). Important fields:

- `protocol`, `schemaVersion:1`; exact model, code, parent, adapter-weight digest,
  and `dtype:"fp32"` pins.
- `inference.outcome: "complete" | "failed"`, `mode`, `inputBinding`, `error`,
  `tokenSaturated`. A completed decoder with failed notation is **complete**.
- `notation.status: "native" | "derived" | "failed"`, `originalAbc`,
  `candidateAbc`, `originalError`, `recoveryError`. `candidateAbc:null` is a valid
  completed result, not a transport failure or permission to repeat inference.
- `lossReport.sourceSelectionSeconds`, `projectionExtentSeconds`,
  `sourceSelectedNotes`, `projectedSoundingNotes`, `noteMappingVerified`,
  `notationLeadingQuarterNotes` (rational string), `perNote`, diagnostics, and
  `losses:[{code,message,...}]`.
- Each `perNote` includes `sourceId`, raw/selected event index, pitch, nativeVoice,
  sourceSubbeat, emitted durationSteps, estimated onset/native endpoint,
  audible-overlap interval, boundary, and independently checkable rational
  `expectedAbcOnsetQuarters` / `expectedAbcDurationQuarters` when verified.
  `notationGridStart`/`notationGridEnd` trace the actual author grid. Each
  `notationPadding` entry declares its exact rational `atNativeQuarter`; consumers
  must compare musical coordinates, not assume grid indices equal native subbeats.
- `artifacts:[{path,bytes,sha256,base64}]` retains **every output evidence file**
  under `native/`, `derived/`, and `reports/`. Paths are relative, no symlinks.
  Every completed inference includes `native/result.json`, `native/tokens.json`,
  `native/events.json`, and the available original-author MIDI/LAB files. A usable
  candidate matches `native/score.abc` or `derived/score.abc` byte-for-byte.
- The input WAV is retained locally and identified in `preparedWav`, not duplicated
  among inline output artifacts. Otherwise a valid 300-second input alone would
  exceed the 16 MiB response bound. `artifact-manifest.json` and `envelope.json`
  are transport manifests, not recursively embedded evidence artifacts.
- `qualification.productionQualified:false` and `ownerAccepted:false` always.
  `originalPassed` describes only this adapter's native note-preservation checks,
  not source accuracy, listening approval, or private runtime/application readiness.
  The `productionQualified` wire field is a technical qualification flag; it does
  not imply a commercial product goal.

A failed inference can have fewer native files because it may have failed before
emitting events. Errors are structured and bounded; local retained artifacts are
still inventoried. Import errors and input/protocol violations are CLI exit 3 / HTTP
4xx, while known completed inference with unavailable notation is HTTP 200.

## Author pins and environment

- SheetSage2 / code: `398b22834dac7dd05e09b9c4e40a39fc479ec502`
- MERT-v2-FullSong parent: `d8ba1c745e733b3908ce6ad16ebeb17ac7600a42`
- Adapter weights SHA256:
  `b235f68091a5f5b644000f2b5acb57d1e70432aca2b34ab1b9cf27236e1f4274`
- Author Python 3.10 or 3.11, pinned official versions in
  [`requirements-author.txt`](requirements-author.txt), NVIDIA T4 capability 7.5,
  FP32, SDPA, seed 0, TF32 disabled. No CPU or alternative GPU fallback.
- The author loader retains its own pinned parent-code/weight validation and CPU
  FP32 LoRA merge. The adapter also validates its cached adapter weights and the
  inspected code/config manifests before loading. All 20 SheetSage2 source/config
  files and all 3 parent source/config files are hashed, and every static relative
  import (including lazy imports) must remain inside that verified executable set.
- A fresh private mode-0700 `HF_MODULES_CACHE` is created before importing
  Transformers. A process with Transformers or dynamic model modules already
  imported is rejected, and both Transformers cache constants must resolve to the
  new path. The adapter never assumes changing the environment moved an already
  imported cache.
- After model initialization and around lazy inference imports, every copied and
  executed dynamic Python module is checked against its exact repository/revision
  namespace and source hash. Empty Transformers-created package initializers are
  the sole exception. Unknown files, stale-cache paths, symlinks, namespace
  mismatch, and tampered bytes fail closed. Actual executed module paths, hashes,
  revisions, and source URLs are retained in `native/runtime.json`.
- `parent-sources.json` pins the parent config/code separately. Its two code hashes
  were checked against the author's embedded parent-code hashes. These manifests
  add no model-weight download or model initialization to tests.
- [`author-sources.json`](author-sources.json) records inspected official source
  bytes, SHA256, and pinned primary URLs. Pure conversion uses the full verified
  author tokenizer, exporter, notation and MIDI helpers. Only four unchanged pure
  timing/text helper definitions are extracted from verified generation source to
  avoid importing torch for recovery. **There is no replacement note/MIDI/ABC
  serializer.**

Author entry points used are the existing `load_audio`, `slice_audio`,
`constrained_prompt_generate`, `decode_generated_tokens`, `event_time_map`,
`stitched_window_events`, `write_window_tokens`, and `export_result`. The adapter
implements the original pipeline's **one default window only**, checkpointing
raw tokens/events before notation and using the author's result field names.
It does not claim new live parity for this orchestration until a separately
authorized exact-WAV run has been performed.

Primary references: [pinned model card/license](https://huggingface.co/m-a-p/SheetSage2/blob/398b22834dac7dd05e09b9c4e40a39fc479ec502/README.md),
[pinned original pipeline](https://huggingface.co/m-a-p/SheetSage2/blob/398b22834dac7dd05e09b9c4e40a39fc479ec502/pipeline_sheetsage2.py),
[pinned exporter](https://huggingface.co/m-a-p/SheetSage2/blob/398b22834dac7dd05e09b9c4e40a39fc479ec502/exports_sheetsage2.py),
[pinned notation helper](https://huggingface.co/m-a-p/SheetSage2/blob/398b22834dac7dd05e09b9c4e40a39fc479ec502/notation_sheetsage2.py).

## Recovery policy

1. Retain original author result/tokens/events/MIDI/LAB **before** recovery. Rehash
   native files afterward and refuse any mutation. Keep original qualification
   failure and original error even when a separate candidate succeeds.
2. Strictly decode retained tokens and reproduce author-selected events. Refuse
   mismatched or multiwindow evidence. Raw outside-selection events remain retained.
3. For already-selected notes only, restore the endpoint obtained from the exact
   native emitted duration and author's time map. Never add a new onset, invent a
   missing duration, stretch the input WAV, or move an outside onset into selection.
4. Mark tails beyond the WAV as right-censored; keep estimated symbolic duration
   separate from audible overlap and source extent. Reject unverified/clamped
   model-horizon endpoints and unsupported overlapping voice notes.
5. Run the author's `notation_notes` preflight. **Any clipping or dropped note
   refuses candidate promotion**, even if the author could produce an ABC string.
   A native ABC that changes note durations is retained but is not admitted; an
   independently verified separate projection may recover it.
6. Call unchanged author export into `derived/`. Verify every native pitch,
   onset, and duration against the author's reconstructed score arrays, and call
   its ABC validator. Count all score onsets to reject additions/merges/losses.
   Unsupported meter/grid mappings fail closed rather than claiming success.
7. Expose padding, global-tempo projection, terminal label extension, outside
   onsets, author diagnostics, and per-note mapping. Node independently parses
   ABC and verifies mapping before offering Song attachment. No musical accuracy,
   calibrated confidence, waveform conditioning, or acceptance claim follows.

A client disconnect does not prove GPU inference stopped. The HTTP server is
serialized and performs **no retries**; the caller must preserve unknown outcomes
rather than automatically resubmitting. This private adapter does not yet provide
an idempotent durable job/queue/cancellation API or internal inference watchdog.
A one-shot GPU qualification must use an external 900-second process deadline and
1800-second Azure job supervisor; this implementation did not execute either.
Do not expose it publicly or
configure the application as production-qualified based on these tests.

## Offline verification and invocation

From the repository root, with the existing recorded evidence package available:

```sh
python -m unittest discover -s infra/transcription/tests -v
```

CI runs a separate **stdlib-only contract profile** immediately after Python
setup, before installing the existing CPU reference-analysis dependencies:

```sh
python -I -S infra/transcription/run_stdlib_contract_tests.py
```

This profile blocks socket/network operations and model/conversion dependency
imports, requires isolated/no-site Python, and installs nothing. Input bounds,
envelope retention rules, inert imports, and source/cache integrity contracts are
covered. The external recorded-evidence test class reports an explicit skip when
its fixture is absent (and is deliberately excluded even if present in this
stdlib profile). A skipped fixture test is **not** author conversion, GPU, or
live-runtime evidence.

The local full suite's **39 passing tests** are a separate result using the
retained original-author fixture and already available conversion dependencies.
A simulated clean checkout, containing only the checked-in adapter files and no
external evidence/dependencies, passed **24 stdlib tests with one explicit fixture
class skip**. No CI service run or model inference is claimed by that simulation.

The fixture's `diagnosis/vendor` contains the previously authorized offline
conversion dependencies; tests use it without installation. Set
`SHEETSAGE2_TEST_VENDOR` to another prepared equivalent environment if needed.
Unavailable fixture/dependencies are reported as **skipped**, never passed.
The conversion tests on Python 3.12 do not claim native author GPU-runtime parity.

Fixture CLI (use a deliberately labeled test WAV, exactly 30 seconds):

```sh
PYTHONPATH=../live-transcription-probe/diagnosis/vendor \
python infra/transcription/author_adapter.py replay \
  --wav /path/to/prepared-test.wav --output /tmp/new-author-replay \
  --fixture ../live-transcription-probe \
  --sources ../live-transcription-probe/diagnosis/pinned_sources \
  --sources ../live-transcription-probe/evidence
```

The recorded inference input was an MP3 with an author-imposed 30-second crop;
its prepared WAV bytes were not retained. Replay accepts test WAV bytes to test
the boundary, **does not claim inference on that WAV**, and retains the actual
recorded MP3 digest separately. Never relabel replay mode as author mode.

Conversion-only recovery after a `--no-recovery` run:

```sh
python infra/transcription/author_adapter.py recover \
  --input /path/to/retained-completed-run --output /tmp/new-author-recovery \
  --sources /path/to/pinned-author-snapshot
```

The following are prepared commands, **not executed for this implementation**.
They require a separately authorized T4 runtime with the official environment and
already available pinned model/parent caches:

```sh
python infra/transcription/author_adapter.py run \
  --wav /path/to/exact-prepared.wav --output /path/to/new-retained-run \
  --cache-dir /path/to/existing/hub-cache --initialize-model

python infra/transcription/author_adapter.py serve \
  --host 127.0.0.1 --port 8791 --output /path/to/private-retained-runs \
  --cache-dir /path/to/existing/hub-cache --initialize-model
```

CLI exits: 0 = usable native/derived candidate; 2 = completed invocation without
usable notation or failed inference; 3 = input/environment/transport error. Exit 0
is not original qualification pass, live qualification, or musical acceptance.

### Verified recorded result

The offline runtime replays the retained original 30-second failure and produces
the same separately derived ABC as the earlier diagnosis: 88 selected notes,
88 verified mappings, 53 Vocal / 35 Ins, original failure retained, one
right-censored pitch-79 tail (29.97–30.12 s) with audible overlap ending at 30 s,
and the outside pitch-81 onset excluded. Source selection remains [0,30].
The author pads two leading quarter notes and one final quarter note; the mapping
reports this explicitly. The original inference was not repeated.

### Remaining gates

- An authorized exact-prepared-WAV run in the pinned T4/FP32 environment, with
  retained runtime identity and byte-identical input receipts.
- Native/derived/failed states through the actual Node durable workflow and Song
  attachment, stale/cancel/recover lifecycle, and saved/reopened evidence.
- Representative mixed/distorted/low-register recordings, multiwindow behavior,
  user correction and owner listening; no fixture establishes arbitrary-audio
  transcription quality or whole-song/genre acceptance.
- Applicable terms for private personal use, authenticated private hosting,
  approved cost, durable execution/idempotency/cancellation behavior, and a
  separately reviewed private runtime deployment. Commercial deployment is not
  part of this qualification target.
