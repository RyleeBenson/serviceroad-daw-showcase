# Renderer full-song route assessment — YuE2 / Service Road control plane

Date: 2026-09-29
Method: read-only source inspection of the pinned renderer checkout, the control-plane code, and the upstream audio.cpp docs. No renderer calls, no GPU work, no Azure changes, no database access, no tests.

Pinned renderer checkout under review: `audio.cpp-v0.8.1-suno-parity-v1` (commit `fa2d6d7f5d46a7ee4f8adbf5c4f1c9ad1c2d9ecf`).

## Vocabulary used below

- **Implemented**: the code path exists in inspected source.
- **Tested**: evidence of an exercised run with recorded results (test harness, probe, or documented run).
- **Live**: reachable through the current deployed request path.
- **Exercised**: actually run against the live pinned T4 with recorded output.

## Key numeric facts (all verified in source on 2026-09-29)

| Fact | Value | Source |
|---|---|---|
| Semantic frame rate | 25 fps (one semantic frame = 40 ms) | UI copy; arithmetic |
| VAE samples per frame | 1,920 | `include/engine/models/yue2/types.h:41` |
| VAE edge crop | 64 samples | `src/models/yue2/pipeline.cpp:243` (`frames * ratio - 64`) |
| Model context | 24,576 tokens | `types.h:17` (`kContextTokens`) |
| Renderer fallback semantic max | 9,000 tokens | `types.h:55` |
| UI semantic_max_tokens cap/default | 2,048 | `webui/native/src/lib/workspace/CommitPanel.svelte:74,91-92` |
| API semantic bound allowance | up to 32,768 | `src/domain.mjs:132`; `src/renderer-snapshot.mjs:17` |
| Retained Take duration | 81.918667 s = exactly 2,048 frames via `2048*1920-64` | Execution record; arithmetic |

Important correction on attribution: the retained 81.918667-second Take is exactly 2,048 latent frames **because the submitted `semantic_max_tokens` ceiling was 2,048** (the UI-enforced cap/default). The pinned VAE decode path has **no** 2,048-frame cap — `pipeline.cpp:241-281` tiles arbitrarily large inputs (1,024-frame cores with 16-frame halos) and allocates `frames*1920-64` output samples. Call it the 2,048-frame request ceiling, not a VAE cap.

## (a) Can the current pinned path render a 206-second song in one request?

### Answer: the request is admissible, but completion is not provable by API evidence — only by listening

**Admissible (implemented + live):** The engine's `validate_sampling` (`src/models/yue2/request.cpp:93-104`) enforces only `min >= 0`, `max >= min`, positive temperatures/top-k — no hard engine-side upper bound on `semantic_max_tokens` (the 9,000 in `types.h:55` is a default, not a cap). The control-plane API admits up to 32,768 (`src/domain.mjs:84-133`). So a one-request render with `semantic_max_tokens = 5159` (or a margin like 5200) is well under every ceiling: engine, API (32,768), and model context (24,576 tokens). It will run: AR decodes one token per step with cache-refill every 5,120 tokens (`ar_runtime.cpp:711-721`), NAR solves frames in chunks of `(24576 - prefix - 3)/2` (`nar_runtime.cpp:146-158`), and the VAE tiles output frames (`pipeline.cpp:241-281`). All of these long-output paths are **implemented in pinned source**. None of the NAR/VAE chunking has been **exercised** at full-song scale.

**Why it cannot be called a full-song route:** `semantic_max_tokens` is a ceiling, not a target. The AR stage emits tokens until the model samples the stop token (only eligible after `semantic_min_tokens`; `ar_runtime.cpp:692-708`) or the token loop hits the ceiling. The model decides the actual length. A request cannot ask for "exactly 206.36 seconds of composed song." The only evidence that distinguishes "the model chose to end here" from "we hit the ceiling" is the `truncated` flag — and it is computed in `pipeline.cpp:178-189` **only for internal timing/debug logs, never returned in the renderer response or receipt** (`src/worker.mjs:151-171` passes `semanticTruncated: null`; `src/renderer-snapshot.mjs:241,249-250` documents this gap). A "successful" 206-second run and a run silently chopped at the ceiling are indistinguishable by API evidence. **Owner listening is currently the only completion oracle.**

**Known risk for the 5,159-frame case (implemented-gap, from upstream evidence):** the NAR eager-attention lowering holds the whole score matrix, which grows with the square of the song length; upstream added `yue2.attention_tile_rows` query tiling precisely because drivers cap a single buffer at 4 GiB (upstream `docs/models/yue2.md`, session option added after the pinned commit). The pinned checkout has no such tiling (`session.cpp` exposes no `attention_tile_rows`; grep over the pinned yue2 sources finds nothing). Whether 5,159 frames fits the T4's memory is **untested** — that is the live engineering risk, alongside the 12-minute worker timeout and the one-replica T4 budget.

## (b) Section-based generation + assembly: feasibility and gaps

**What exists (implemented; partially exercised):**

- Independent section generations can each be committed as their own Song/Take/Asset with full Generation→Take→Asset lineage (this is the normal Commit path; exercised once end-to-end).
- The arrangement document model supports audio clips with exact source ranges, exact timeline frame placement, per-clip fade in/out, gain/pan, mute/solo, repeat-after-duration, midpoint split, and sample trimming (`src/arrangement-renderer.mjs`; `src/arrangement.mjs`).
- `compileArrangementRender` assembles up to 512 clips / 128 sources / 30 minutes through a single FFmpeg filter graph (`amix`, `adelay` for exact frame placement, `afade`, `volume`, `stereotools`), so a multi-section timeline up to 30 minutes is **implemented** as a render path. Rendered arrangements carry immutable Plan revisions with arrangement receipts, and export is hash-verified (exercised for single-clip identity arrangements of the 81.918667-second Take, per the execution record).
- Per-section ABC conditioning text is tokenized into the prefix (`pipeline.cpp:154-159`) — but note (see ABC finding below) it is text conditioning, not grammar-validated notation.

**What is missing (not implemented in the pinned checkout):**

- **No continuation.** The pinned `run()` (`session.cpp`) exposes no semantic-token import, no `semantic_prefix`, no audio-continuation input; `request.cpp:144-149` explicitly rejects `audio_input` and `input_artifacts`. Each section is an independent generation — no carry-over of model state, semantic tokens, latents, voice/timbre, groove, or phase.
- **No semantic-token export** (`export_semantic` is absent from the pinned sources; grep confirms), so even token-level manual splicing has no source of tokens.
- **No boundary handling.** The renderer offers per-clip manual fades only; there are no automatic crossfades, no tempo/beat alignment (arrangement docs: audio frame positions are explicitly distinct from planned musical ticks; BPM is descriptive and causes no time-stretch; `playbackRate` is fixed at 1). Section durations are model-determined per request, so a section's audio will not necessarily match its planned bar duration — transitions are hand-placed edits, not qualified musical continuity.
- **No multi-section assembly has ever been exercised.** The arrangement render path is proven only on single-clip identity arrangements of one Take and one estimated bass stem (per the execution record). Section-order timing, overlap, and seam behavior are unmeasured.

Upstream (post-pinning) does have the missing primitives: PR #635 (semantic export with a `truncated` flag), PR #636 (`stop_after` staged execution: `abc` / `semantic` / `audio`), PR #641 (semantic continuation via `semantic_prefix` / `semantic_prefix_file`), PR #642 (`yue2.attention_tile_rows` query tiling) — all documented in upstream `docs/models/yue2.md` at HEAD. **These are not in the pinned checkout and cannot be used as qualification for the current deployed route until integrated and tested.**

## (c) The truthful full-song qualification test

Two separate tests; do not conflate them.

**Test 1 — capacity probe (is the one-request path even runnable at 5,159 frames?):**

1. Fixture: the Exposed Minor acceptance composition (nominal target 5,159 semantic frames ≈ 206.36 s at 25 fps).
2. Submit one request through the control-plane API route (bypassing the UI's 2,048 cap — e.g. an API-level commit or worker submission): `cot=full` or `melody` with the full-song ABC, complete lyrics, style prompt, seed fixed; `semantic_min_tokens=200`, `semantic_max_tokens=5200` (margin above target, within the API's 32,768 allowance and under the 24,576 context).
3. Respect the live budget: T4 one-replica contention, 12-minute worker timeout; the user-set 2026-09-29 budget alert is non-blocking.
4. Record: job outcome, wall time, returned WAV bytes, decoded sample count, exact duration, receipt `effective_yue2_settings`, and whether the audio ends musically or is cut.
5. **Pass =** job succeeds, NAR eager-attention fits T4 memory (no OOM), no worker timeout, and the audio decodes fully.

**Test 2 — completion evidence (did the song actually finish?):** Because the receipt cannot report truncation (see (a)), Test 2 has no API oracle. Pass criteria are: Test 1 passed **and** owner listening confirms a composed ending, correct section order, and no abrupt ceiling cut; **and** the ceiling was set materially above the target with the audio's ending musical, not chopped. Be honest in the write-up: this test proves "the model chose to stop here on this attempt," not "the renderer guarantees full-song completion."

**(If the staged route is chosen instead)** Test 3 — assembly: render each section as its own Take via the API route, preserve every Take's Generation/Take/Asset lineage in the arrangement clips, assemble with explicit overlaps and manual crossfades, save and re-open the arrangement, export, decode, hash-verify, and listen specifically at every seam and at the final ending. Keep technical success (export hash matches) separate from musical success (seams are inaudible, the ending lands).

## (d) Honest limitation report: what the 81.918667-second Take proves and does not prove

Recorded 2026-09-28 in `docs/SERVICE_ROAD_WORKSTATION_EXECUTION_2026-09-28.md` (single run): Generation `0A889EE1-0D3E-471D-A6A1-ADE4065812DA`, Job `F5C405F5-C63E-4F15-BCDC-BC2AD848D988`, Take `67B9C8F3-A5A3-46B8-A2B5-F9B7DEC30A81`, Asset `744BF51B-A320-44CB-8C08-6A2722A907CF`, SHA-256 `c535b74a13eb956f33154efa71a17bd53b11357639c0aa27103545b8eefed1d1`, 15,728,428 bytes, PCM s16le 48 kHz stereo, 3,932,096 samples per channel, 81.918667 s, full FFmpeg decode, renderer wall time 70,343.5 ms, RTF 0.8587.

**It proves (exercised/live):** the pinned T4 revision is reachable and healthy; the full AR→NAR→VAE pipeline runs end-to-end on the T4; request/response plumbing works through the local worker; the audio is decodable PCM 48 kHz stereo; Take/Asset/Generation lineage persists durably; exact hash/bytes are recorded; the arrangement render path (placement, save/reopen, export, hash-verified download) works for this Take and one estimated bass stem.

**It does not prove (untested / unknowable from the evidence):** whether the 2,048-token run ended naturally or hit the semantic ceiling (the receipt cannot report truncation — the output length equals the submitted ceiling exactly, which is the signature of hitting a ceiling, but the distinction is formally undecidable from retained evidence); anything about 5,159-frame / 206-second capacity; a full-song ending; score adherence; ABC conditioning efficacy; section transitions; continuation; T4 memory behavior for long form; owner listening or artistic approval.

## ABC conditioning finding (relevant to both routes)

In the pinned checkout, `abc` / `abc_file` are treated as **conditioning text, not validated notation**: `request.cpp:33-48` reads the text and only requires that nonempty ABC use `cot=melody|full`; `pipeline.cpp:154-159` passes the raw text to `tokenizer.encode()` and inserts the tokens between ABC delimiters in the model prefix (`pipeline.cpp:43-63`). No ABC parser, grammar check, or voice-count validation exists in the inspected request/pipeline path. ABC can influence a section; it cannot guarantee score adherence in a single request or consistency across independent section requests.

## Bottom line for the parent agent

- The live normal Commit UI **cannot** submit a 206-second render: it hard-caps `semantic_max_tokens` at 2,048 (`CommitPanel.svelte:74`), and the UI itself states 2,048 ≈ 81.92 s and proves nothing about completion (`CommitPanel.svelte:813`).
- The control-plane API **can** submit a 5,159-frame request (allowed up to 32,768), and the pinned engine's AR-refill / NAR-chunking / VAE-tiling paths are implemented — but that one-request path is **unqualified**: never exercised, EOS behavior undecidable from receipts, NAR memory risk on the T4 untested (the tiling fix, PR #642, is post-pinning).
- Section-based assembly is **technically feasible** with the existing arrangement/export machinery, but **unqualified**: no continuation primitives in the pinned renderer (#635/#636/#641 all post-pinning), no boundary/crossfade automation, and no multi-section assembly ever exercised.
- The 81.918667-second Take proves pipeline health and durable lineage — not full-song completion.
- The honest next step is the two-part qualification test in (c): capacity probe first, listening-verified completion second, with technical and musical success recorded separately.
