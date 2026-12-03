# Experimental source-developed new semantic sections

This is a source-visible **new-code generation** adapter for the existing pinned YuE2 C++ APIs. It is not the sibling fixed-code reconstruction adapter, a deployed product route, a trained reference/inpainting channel, an exact rhythm controller, or evidence that the requested song has been musically achieved.

## What actually happens

For each section, the adapter:

1. Builds a genuine native `SymbolicMode::off` text prefix with `make_positive_prefix`. No completed ABC score is required. The native protocol remains `EOD`, ordinary text, `ABC_START`, `ABC_END`, `MUSIC_START`.
2. Appends **every** primary raw codec ID, offset once by `kCodecOffset = 151853`, followed by **every** previously generated new code. There is no inserted separator, source truncation, clipping, source resynthesis, or source/output PCM crop.
3. Calls native `generate` (guidance 1) or `generate_cfg` (other valid guidance). CFG's negative branch uses the native off-mode prefix and exactly the same complete primary/prior-new code stream, as in the pinned generation pipeline.
4. Validates that the returned tokens are only new codec vocabulary IDs in `[151853,184620]`, converts them once to raw `[0,32767]`, and concatenates only those **new** codes into the independent output artifact.
5. Records source/code/evidence/model hashes, exact input IDs, sampled IDs, retained reference excerpts and uncertainty, seed, prefix/token counts, stop reason, and cumulative new-only hashes. The callback and CLI save each section as soon as it is ready.

The model internally experiences a causal continuation after the source. Excluding source IDs from the delivered output does **not** transform that into a trained reference channel or establish that it developed a good independent song. This experiment can test that behavior; it cannot promise it.

The reference recording influences section-specific **text** controls derived upstream from retained whole-reference observations. It is not a second waveform-conditioning channel. All observations must have gapless full-source frame coverage, retain uncertainty, and reach at least one section. Reprise links may reuse observations. No BPM, meter, measured onsets, or beat grid is inferred by this adapter. `native_style` is retained verbatim inside ordinary conditioning text and independently hashed. Its interpretation must be reviewed against the actual evidence; provenance alone does not prove correct listening.

## Timing, budgets, and stage roles

- Every future section's worst-case positive **and** negative context is checked before the first generate call. The CLI does this before constructing/loading the AR model. Prefix + full source + all prior maximum new budgets + the current maximum must fit 24,576 tokens. Overflow fails closed; no source or output budget is silently shortened.
- Output length is a separately selected experimental codec budget, not the length of either input and not a user-authorized song duration inferred by this code. At 25 Hz, budgets specify codec-clock frames, not musical phrases, bars, exact rhythmic events, or an audible complete ending.
- Non-final sections have `min_tokens == max_tokens`, so they change controls at the explicit codec budget. The final section may accept native `MUSIC_END` after its explicit minimum. Native end-token detection is not musical acceptance. A budget boundary is labeled as such.
- Each changed text prefix requires a fresh native session. Reusing earlier KV state across it would not be equivalent. Preflight counts all repeated source/prior-code prefills and both CFG branches. It does not estimate seconds, dollars, peak VRAM, or hardware feasibility.
- Optional bounded causal prefill requires the separately reviewed `bounded-causal-prefill.patch`, an explicitly matched patched header/native build, and `SERVICEROAD_YUE2_BOUNDED_PREFILL=1`. A nonzero request without that build fails. Chunking keeps exact input IDs/order/positions, but kernel/numerical parity and GPU performance remain unqualified. Default zero preserves the pinned API behavior.
- Semantic generation uses the **base AR model with no LoRA**. The library refuses a declared LoRA binding, and the CLI constructs a base model with an empty adapter list. The real-audio NAR LoRA used for fixed-source reconstruction is **not** silently reused for newly sampled codes. Subsequent base-model flow/NAR and VAE decoding are separate stages owned by the runtime adapter and still require qualification.
- `SongRequest.instrumental` is deliberately false: the native flag requires symbolic planning. Instrumental/no-vocal intent is ordinary style text, best effort only. No vocal-free guarantee is claimed.

## Trust and provenance boundary

The library receives raw source codes and host-verified source/encoder/evidence identities. It checks dimensional consistency, full declared encoder coverage, expected native rounded 25-Hz code count, raw-ID bounds, all reference intervals, and every model context. It does not manufacture proof that those codes came from a particular waveform. The host must first verify the actual PCM/code artifact bytes and native complete-coverage log with the parent `whole_source_accounting.py` verifier. The existing semantic-tail-coverage patch is required where otherwise a subsecond source tail would be skipped. A token count or source label alone is not waveform-consumption evidence.

The CLI directly verifies the actual text tokenizer, base model, and raw code artifact hashes before using them; loaded raw IDs are hashed again after parsing. **The host must supply immutable model/tokenizer directories throughout hashing, loading, and inference.** A check-before-load hash is not proof of exact loaded weights if another process can mutate those files in between. The CLI does not re-verify the original source PCM or interpret/authenticate an arbitrary evidence receipt; those remain host admission responsibilities. The library API cannot inspect the loaded model behind an opaque `AutoregressiveModel`; a caller using it directly must bind the supplied model/tokenizer instances truthfully. CLI output is restricted to a new local directory, uses POSIX `O_EXCL|O_NOFOLLOW` partial-file creation, and publishes using an atomic no-overwrite hard link before removing the partial name. It never overwrites prior work.

SHA-256 ID hashing uses canonical 32-bit little-endian bytes with no count/header. `.i32` input/output uses the same representation. `.positive-prefix.i32`/`.negative-prefix.i32` and `.sampled-vocabulary.i32` are diagnostic vocabulary IDs; only `.new-only.i32` and `.cumulative-new-only.i32` are raw codes suitable for the later new-output acoustic stage.

## Build boundary

`CMakeLists.txt` requires actual pinned public headers, verifies their hashes, and links the executable only to an already supplied upstream target named `yue2` (confirmed in the retained upstream CMake). It does not download dependencies, execute a model, infer a missing library ABI, or rebuild/deploy anything automatically.

The host must add the actual pinned upstream project first, with its source, GGML submodule, tokenizer dependencies, optional CUDA backend, and any reviewed patch consistently applied. Then add this directory and set `YUE2_INCLUDE_DIR`. To compile only this static adapter without claiming engine linkage, set `SERVICEROAD_BUILD_SEMANTIC_EXECUTABLE=OFF`.

Both real native targets have now fully linked against the recovered complete pinned engine and static GGML on CPU; their CLI usage paths load without missing libraries. No neural model is installed or loaded by that build verification. Offline syntax checks also use the real pinned tokenizer, generation, and AR headers. Runtime tests use unmistakably labeled fake model/tokenizer implementations plus the exact extracted native prefix-builder function bodies. Stub binaries are not a replacement engine and must never be shipped as the implementation.

## Local CLI

`source-developed-sections MANIFEST TOKENIZER BASE_MODEL NEW_OUTPUT_DIRECTORY [--preflight-only] --device cuda [--threads 1..64] [--attention eager|flash]`

`--preflight-only` hashes/loads the real text tokenizer, validates the source code artifact and all future contexts, and writes `preflight.json`. It does not load or read the semantic model, and does not require a device argument. A normal run requires explicit `--device cuda`; automatic selection and CPU fallback are refused. Threads default to 1 and must remain in `[1,64]`. Attention defaults explicitly to eager, not the native API's flash default; an explicit flash run remains separately unqualified. A normal run additionally hashes/loads the base model and writes incrementally retained section artifacts, then `new-only.i32` and `receipt.json` on full semantic success. Requested runtime settings are retained, not misrepresented as hardware qualification. Later runtime failure leaves previously completed section files intact but no final success receipt. No acoustic inference occurs in this executable.

The manifest is a deliberately small, ordered whitespace/quoted-string format, avoiding an invented JSON-parser dependency. All text and code artifact paths are relative to the manifest directory; symlink/path escapes are rejected. `std::quoted` strings use backslash escapes for quotes and backslashes. Multiline prose belongs in UTF-8 files, not inline manifest strings. Records, in exact order:

```
SERVICEROAD_SOURCE_DEVELOPED_V1
style "overall-style.txt"
primary "asset-id" SOURCE_SHA256 SAMPLE_RATE DECODED_FRAMES ENCODER_FRAMES_24K COVERED_BEGIN COVERED_END ENCODER_PCM_SHA256 COVERAGE_RECEIPT_SHA256 RAW_CODES_SHA256 "semantic.i32"
reference "asset-id" SOURCE_SHA256 SAMPLE_RATE DECODED_FRAMES EVIDENCE_RECEIPT_SHA256
models BASE_MODEL_SHA256 TEXT_TOKENIZER_SHA256 NATIVE_SOURCE_COMMIT
sampling SEED GUIDANCE PREFILL_CHUNK TEMPERATURE TOP_P TOP_K REPETITION_PENALTY PENALTY_WINDOW
observations N
observation "id" START_SAMPLE END_SAMPLE "excerpt.txt" "uncertainty.txt"
... exactly N observation records ...
sections M
section "id" MIN_NEW_FRAMES MAX_NEW_FRAMES "native-style.txt" LINK_COUNT "observation-id" ...
... exactly M section records ...
end
```

Map the parent's validated progression map as follows: `observations` retain `id/startSample/endSample/evidenceExcerpt/uncertainty`; `section.nativeStyle` becomes the style text file, `observationIds` become links, and `endCode-startCode` is the maximum codec budget. Final minimum is an explicit experiment parameter, never invented from BPM. All sections use `seed + index`, checked against overflow. The original immutable progression/evidence artifact must remain saved and hash-bound independently.

## Focused offline checks

Run `python semantic/tests/run_offline_tests.py` from the candidate root (or use its full path). It verifies pinned source hashes before extracting native protocol code, compiles/runs both pinned and patched-header adapters under AddressSanitizer/UBSan, checks whole-source/prior-code retention on both CFG branches, same-input/same-seed determinism of the **stub**, raw/vocabulary offsets, exact context edges, future overflow before any model call, cancellation, malformed native returns, reference coverage, LoRA-role rejection, prefix-token integrity, and independent SHA-256 vectors.

It also exercises the complete file-manifest CLI with synthetic inputs, streaming model-file hash checks, preflight without a model, new-only file/receipt hashes, same-seed repeat, path containment, and overwrite/overflow rejection. A separate production-source syntax check uses the real tokenizer/AR headers, not tokenizer doubles. LeakSanitizer is unavailable under the workspace's ptrace tracer and is explicitly disabled; no leak-check pass is claimed. The test receipt distinguishes all this from production linkage, neural inference, GPU operation, source adherence, musical quality, or listening acceptance.

## Exact next experiment, without claiming it ran

1. Use the actual complete primary waveform and complete reference evidence, not the synthetic fixtures. Verify original/canonical/mono source lineage and native semantic-tokenizer coverage logs; bind the resulting full raw-code artifact and immutable reference evidence hashes.
2. Preserve unknown pulse/meter/onsets as unknown. Produce section control text only from actual retained observations, preserving their full-reference coverage and uncertainty. Select an explicit bounded output experiment budget separately from both input lengths; do not present it as an owner-chosen full-song duration.
3. Run real-tokenizer preflight before AR loading. Retain every section's exact text-prefix token count, full-source count, worst-case prior/output budgets, and repeated positive/negative prefill total. If any section exceeds context, stop and report the conflict without cropping source, silently shrinking output, or changing models.
4. Under separately established runtime/spending authority, load the verified base AR model without the reconstruction LoRA and run the specified same-source/same-seed section schedule. Retain incremental new-only code artifacts and exact native receipts. If a controlled comparison is authorized, compare the same source/seed/budgets with static versus evidence-varying controls; the comparison itself is an additional inference workload, not silently authorized here.
5. Give only the generated raw-code stream to the separately explicit new-output base-NAR/VAE stages. Preserve their model/adapter identity, context/chunk receipts, latent/sample accounting, full output, and audible seams. Do not reconstruct the source prefix and crop it away to manufacture a new output claim.
6. Assess actual source-material development, independent musical identity, intended genre/instrumentation, reference-related build/release, musical transitions/ending, artifact quality, and artist acceptance. Failure of those tests leaves the experimental route unqualified even if all token/hash/runtime checks pass.

Current unqualified/missing prerequisites: actual full-primary semantic artifact; a frozen CUDA image bound to the published application source; real neural inference; long-context GPU resource qualification; end-to-end acoustic rendering and musical/listening acceptance. The full native CPU build is now linked. Actual retained reference controls have been compiled separately and the existing pinned text tokenizer has been used in a read-only dimensional check, without source-code arrays or neural weights. Fresh planner text and actual source artifacts still require native preflight. No live request, paid build, inference, deployment or external write was performed by these local implementation checks.
