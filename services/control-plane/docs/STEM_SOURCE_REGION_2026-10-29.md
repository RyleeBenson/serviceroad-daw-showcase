# Optional exact-region estimated separation

Local-only patch based on `ad201fc6114ab935663b37798b60299b4ee90127`. This document does not establish publication, deployment, actual HTDemucs inference, listening or musical acceptance.

This document describes the legacy four-stem variant. The same exact-region contract also applies to the explicit six-stem variant described in [STEM_SIX_VARIANT_2026-10-29.md](STEM_SIX_VARIANT_2026-10-29.md); that variant validates and sums all six model-declared outputs.

## Request and immutable identity

`POST /control/v1/songs/:songId/stem-separations` continues to accept `{ "sourceAssetId": "<original-parent-asset>" }` for whole-source separation. It additionally accepts optional `sourceRegion: { startSample, endSample, sampleRateHz }`: exact integer, half-open coordinates in the saved original parent's decoded sample clock. Extra fields, null, fractional coordinates, mismatched rate and out-of-source endpoints are rejected. The parent must remain an original same-Song source, not a reuploaded crop or another estimated stem.

For example, 50–65 seconds at 48 kHz is `{ "startSample": 2400000, "endSample": 3120000, "sampleRateHz": 48000 }`. The actual source's measured rate must be used; this example is not evidence of the Pantera asset's rate.

The original whole-source snapshot/hash and existing durable v1 version are retained. An excerpt's `action.input.sourceRegion` is covered by the immutable action hash and shared-stage binding. Local spool request identity and visible pending/succeeded/recovered jobs also include the optional region. Changed range with the same key conflicts; changed range with a new key is a distinct normal request. Omitted region preserves historical whole-source identities and receipt compatibility, and is intentionally not identical to an explicitly selected full-length region.

Already saved estimates are compared by same-Song receipt range, not merely parent ID or globally deduplicated Asset provenance. A same-Song manifest supersedes the first global stem derivation for each output; only outputs without such a manifest use the legacy derivation fallback. Missing historical range means whole-source. Existing shared CAS, single capacity owner, no automatic retry and saved-result reconciliation remain unchanged.

## Exact processing and evidence

The complete original blob still obeys the 256 MiB download cap, supported types and existing ten-minute source limit. Excerpt support does not bypass those input bounds. Original byte SHA-256 is verified before decode/crop. FFmpeg `atrim=start_sample=N:end_sample=M` counts decoded samples, followed by `asetpts=PTS-STARTPTS`; no timestamp seek or whole-source fallback is used. The resulting original-rate float32 PCM crop is inspected for the exact requested frame count before the existing 44.1 kHz stereo PCM16 normalization and unchanged native HTDemucs call. Crop frame inspection/hash are streamed rather than loading a potentially high-rate crop into memory. FFmpeg sample-count and timestamp semantics are documented in the [official atrim reference](https://ffmpeg.org/ffmpeg-filters.html#atrim).

All four outputs remain `drums`, `bass`, `other`, `vocals`, labeled estimates. **`other` is not guitar-only.** Each output must cover the entire normalized excerpt, without trimming/padding separator output. Summing all four is measured against the actual normalized excerpt, not against the full parent.

Excerpt provenance includes:

- Original `sourceAssetId` and `sourceSha256`, never a synthetic crop asset parent.
- `sourceRegion` in the receipt, each stem descriptor, each asset-manifest entry, and same-parent stem/receipt derivation details.
- `processing.regionEvidence` with exact original-rate sample count, crop hash and original-hash verification flag.
- `separationManifest.sourceRegion`, `alignment.originalSourceRegion`, policy `original_source_region_to_output_zero`, destination frame zero and exact 44.1 kHz output frame count. Existing `sourceStartFrame: 0` refers to the normalized excerpt, not original-parent time zero.
- Region-bound reconstruction measurement. Leakage remains unmeasured without isolated ground truth, and musical acceptance remains false/unreviewed.

Completion and registration-only recovery check the selected duration, source region, original parent snapshot, runtime, all four saved outputs and receipt hashes. A whole-track output cannot satisfy an excerpt request. Recovery never starts inference.

## Verification scope

`node --test services/control-plane/test/stem-region-runtime.test.mjs services/control-plane/test/stem-region-admission.test.mjs services/control-plane/test/stem-separation.test.mjs`

Runtime tests use real local FFmpeg/ffprobe on synthetic PCM, with **the native separator mocked** (no model loaded). A synthetic 236.6-second parent verifies the requested 50–65-second extraction, original-byte preservation, 720,000 original 48 kHz frames → 661,500 normalized 44.1 kHz frames, all four outputs, local-zero mapping and zero recombine error for synthetic quarter-signal outputs. Other tests cover whole-source compatibility, source-hash/rate/truncation rejection, immutable spool replay, durable CAS admission, changed valid range/source, same-key conflicts, source ownership, original byte/duration limits, range-aware duplicate guards and exact registered-output recovery. These checks do not establish actual source separation quality or live app acceptance.
