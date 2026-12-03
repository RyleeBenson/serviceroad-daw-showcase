# Local HTDemucs stem separation

## Implemented boundary

The discrete `stem-runtime.mjs`, `stem-jobs.mjs`, and `stem-api.mjs` modules implement local, single-job HTDemucs separation of a saved Song audio asset. They return exactly **drums, bass, other, vocals**, always marked **estimated**. `other` is not a separate guitar or piano recording. Separation does not recover original multitracks or rewrite the source, Plan, Composition, or Arrangement.

`src/api.mjs` dispatches `dispatchStemApi` with `{ request, response, url }` before the other Song routes. These modules do not install software or download models during a request. The local API host needs its qualified runtime configuration; availability is checked from the actual configured files and hashes.

## API

Browser callers use the existing `/control` proxy prefix:

| Method | API path | Result |
| --- | --- | --- |
| GET | `/v1/stem-separation/capability` | Actual local readiness, model/runtime identities, named outputs, limits and diagnostics |
| POST | `/v1/songs/:songId/stem-separations` | Accept `{ "sourceAssetId": "…" }` for a saved Song audio source with an `Idempotency-Key`; 202 for new work, 200 for replay |
| GET | `/v1/songs/:songId/stem-separations` | Song-scoped retained job list |
| GET | `/v1/songs/:songId/stem-separations/:jobId` | Accepted/running/succeeded/failed/interrupted receipt |

The source must be registered as a saved Song audio source in `SongAudioAssets`. WAV, MP3 and M4A are accepted. Arbitrary filesystem paths, runtime arguments, and output names are rejected. SHA-256 identifies the immutable source. A repeated request key replays the retained job; different source content with the same key conflicts.

The worker downloads that saved source through the existing asset backend, verifies its SHA-256, normalizes it locally to 44.1 kHz stereo PCM16, then invokes the pinned executable without a shell. Four finite float32 stereo WAVs with matching decoded duration are required before success. Their hashes, original and normalized source identities, exact frame counts, peak/RMS statistics, model identity and runtime identity are retained.

On a real application request, each validated output is persisted with the existing Asset/Blob store, decoded again for exact frame evidence, and registered in `SongAudioAssets` as `estimated_stem` with a saved waveform sidecar. Song asset links use `estimated_drums`, `estimated_bass`, `estimated_other`, and `estimated_vocals`; `AssetDerivations` links each output to its source. The returned output has its asset ID and existing asset-content URL. Existing content deduplication can reuse an Asset; the job receipt remains the per-request model and runtime record.

The Arrange panel has an explicit **Separate stems** action for saved Song audio sources. It displays retained accepted/running/succeeded/failed/interrupted job history, source identity, output playback/download links, and an **Estimated stem** track type. After success, the outputs appear in Available Song audio and are valid arrangement inputs because their exact decoder evidence and Song links are stored in the normal workbench tables. A source with a retained job cannot be submitted again through this UI; failed or interrupted work requires review before any new run.

## Installed local package

- Package: `audio-cpp/audio.cpp-gguf`, `HTDemucs-GGUF/htdemucs-f16.gguf`.
- Pinned repository revision: `83c5d96c03023ff5a7712570d057ce26c8769f98`.
- [Pinned package URL](https://huggingface.co/audio-cpp/audio.cpp-gguf/resolve/83c5d96c03023ff5a7712570d057ce26c8769f98/HTDemucs-GGUF/htdemucs-f16.gguf).
- Size: **84,059,168 bytes**.
- SHA-256: `f8c54ba35df95aafea7881eac214b58ec18a73cbcb6ff5a90f4b762631a286b6`, matched against package metadata and downloaded bytes.
- License: **MIT**, [Demucs license](https://github.com/facebookresearch/demucs/blob/main/LICENSE); [audio.cpp model-license inventory](https://github.com/0xShug0/audio.cpp/blob/v0.8.2/docs/model_licenses.md).
- Cache: `~/.config/serviceroad-music/model-cache/htdemucs/83c5d96c03023ff5a7712570d057ce26c8769f98/htdemucs-f16.gguf`, with adjacent `provenance.json`.
- Runtime configuration: `~/.config/serviceroad-music/stem-separation/runtime.json`.
- Executable: existing qualified macOS arm64 `audio.cpp 0.8.1`, source `f2b4937`, backend **Metal**, four CPU threads.
- Executable SHA-256: `e2656d2a2df31cd8ce05118ded3baa90da6e10599520fa45406904590f77f1d7`.
- Existing tools: `/opt/homebrew/bin/ffmpeg` and `/opt/homebrew/bin/ffprobe`.

The inherited engine checkout and binary were not changed. The configuration pins the existing binary's absolute path and hash. A missing or changed binary/model reports unavailable and requires requalification; no fallback output is invented. FFmpeg/FFprobe presence is checked but their binaries are not pinned.

## Resource and failure behavior

- One active local job across API processes, enforced by an exclusive spool lock.
- Source maximum: 256 MiB and ten minutes; actual decoded duration is checked as well as stored metadata.
- Source stream timeout: two minutes. Probe/normalization timeout: one minute each. Native separation timeout: twenty minutes, then SIGKILL.
- Native tool logs retain at most 64 KiB per stream. Normal API exit kills active native tools.
- Job spool: `~/.config/serviceroad-music/stem-separation/jobs`. Retained source, normalization, outputs, runtime log and receipt support diagnosis; there is no automatic deletion or rerun.
- A terminated job owner becomes `interrupted`. An interrupted or malformed lock does **not** authorize another native process. Inspect the retained job and local processes before explicitly clearing `active.lock`. Abrupt SIGKILL or host failure cannot execute the normal shutdown handler.
- Asset persistence can fail after some outputs have been saved. The job then reports failure, keeps its local output receipt, and does not automatically retry. Existing saved assets are preserved.
- This local spool is tied to the configured workstation. This implementation is not a distributed/cloud worker queue.

## Evidence from 2026-09-28

`npm test`: **215 passed, 0 failed**. The focused stem cases cover unavailable diagnostics, durable replay and hash conflicts, cross-Song access, concurrent admission, failure, interrupted/malformed locks, restricted API inputs, finite float WAV validation, and process timeout. `svelte-check --tsconfig ./tsconfig.json`: **0 errors, 0 warnings**.

Actual inference used a generated **one-second, 44.1 kHz stereo tone fixture only**, SHA-256 `67d78898ee5a6b4413f0e2ca4a1aee2bc1669127b249a00f3c8c81f4ca7eaeb2`. Both direct CLI and the new worker produced the same four output hashes. Each output contained 44,100 stereo frames, 1,000 ms, 352,858 bytes and finite float32 samples. Worker inference/output validation took 4,159 ms on the existing local Metal runtime.

Evidence is retained under `work/stem-qualification/worker-verification/receipt.json`, `runtime.log`, and `stems/`; the synthetic source is `work/stem-qualification/synthetic.wav`.

This verifies real local inference and output validation. The local API capability route was smoke-checked after restart and reported the pinned Metal runtime/model ready with four outputs and automatic downloads disabled. Azure SQL migration `009_estimated_stems.sql` was applied only after the runner confirmed migrations 001–008 already matched; its SHA-256 is `ba341c6b980e7210d8aef34b07d276154af62c5240cd7c21baee89d3f960e0f3`, and the live table constraint was read back with the new role enabled. A real private Song's Blob/SQL stem request and resulting human listening were not exercised. No private Song audio was used, no Azure GPU/Cloudflare resource was changed, and no production build ran.

## Continuation update — 2026-09-28

- Azure SQL migration `010_estimated_stem_audio_regions.sql` was applied. Its checksum is `272a6b34efad4a3c8a212f069bb4f0b8d46d8b3438680a178b31f5845594ca07`; the migration runner confirmed 001–009 already matched their stored checksums and applied only 010.
- Audio workbench reads now expose distinct estimated-stem role choices when multiple same-Song roles share one deduplicated AssetId/hash. The Arrange panel preserves these as distinct placement choices and labels the selected role on the destination track; this required no new Arrangement JSON/schema field. The role alias itself is therefore represented by the saved lane name rather than structured clip metadata.
- Current continuation verification: control-plane `npm test` passed 230/230, native UI `node --test` passed 24/24, and Svelte checking passed with 0 errors / 0 warnings. The app's Arrange panel is reachable from the normal Song view. The selected eight-bar test Song has no saved audio source, so no real Song stem job, Take placement, or stem listening was performed. Prior real inference evidence remains the one-second synthetic fixture described above.
