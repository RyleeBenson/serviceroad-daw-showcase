# Timeline sample/stem inventory — Service Road workstation

Date: 2026-09-29. Read-only inventory built from `docs/SERVICE_ROAD_WORKSTATION_EXECUTION_2026-09-28.md` (267 lines, read in full) and `sql/011_literal_sample_metadata.sql` (20 lines, read in full). Nothing on the Mac was modified except this file. Proposal `DA19E8C8-4F9E-4F05-9B8A-2C122DFC7B0B` was not touched and remains proposed; no Song, Take, or database was touched.

## Source chain (render → stems → arrangement)

| # | Item | ID / hash | Audio facts | Derives from | Verification state |
|---|------|-----------|-------------|--------------|--------------------|
| 1 | Commit (bounded T4 fixture) | `FC6B64D9-1472-428A-A5EB-C0EB3025E2E9` | preflight exact 345-byte ABC projection `ea44efd7483459ac536608c575ba7eb7cf3fecb2d65c026fdfb10a44b15f3d64`; no renderer request at preflight | Song `5E77FC94-0FD8-4C1E-90F3-4EE00BC62A3C`, Plan revision 4 | implemented / live (doc-asserted; no DB access in this lane) |
| 2 | Generation | `0A889EE1-0D3E-471D-A6A1-ADE4065812DA` | — | Commit (1) | implemented / live (doc-asserted) |
| 3 | Job (T4 render) | `F5C405F5-C63E-4F15-BCDC-BC2AD848D988` | `succeeded`, `attemptCount=1`; wall 70,343.5 ms; returned 81,918.667 ms; RTF 0.8587; pinned revision `ca-serviceroad-yue2-gpu--receipt0924`, 1×T4 | Generation (2) | implemented / live (doc-asserted; reconciled from live API on 2026-09-28) |
| 4 | Main Take | `67B9C8F3-A5A3-46B8-A2B5-F9B7DEC30A81` | links Asset (5); normal Song Takes endpoint returns it | Job (3) | implemented / live (doc-asserted) |
| 5 | Main Take WAV asset | `744BF51B-A320-44CB-8C08-6A2722A907CF`, SHA-256 `c535b74a13eb956f33154efa71a17bd53b11357639c0aa27103545b8eefed1d1`, **15,728,428 bytes** | PCM s16le, **48 kHz**, stereo, **3,932,096 frames**, 81.918667 s. Byte check: 3,932,096×4+44 = 15,728,428 ✓. Downloaded through local API and independently byte/hash checked; `ffprobe` + full FFmpeg decode completed without errors | Take (4), renderer output | implemented / tested / live-exercised (independent byte/hash/decode receipt in doc) |
| 6 | HTDemucs stem job | `542f0edb-dafd-5672-8330-677db0de273c` | **succeeded**; pinned local HTDemucs revision `83c5d96c03023ff5a7712570d057ce26c8769f98`, audio.cpp 0.8.1 Metal | Take Asset (5) | implemented / tested (per-output hash + full decode per doc) |
| 7 | Stem outputs ×4 (drums, bass, other, vocals) | per-stem asset IDs **not listed in doc** (only Bass is named — see 8) | Each: **44.1 kHz**, stereo, **3,612,614 frames**, 81.918685 s, **28,900,970 bytes**. Duration check: 3,612,614/44,100 = 81.918686 ✓. Byte/frame ≈ 8.0 — implies 32-bit samples (likely float32 stereo; sample width not stated in doc). All four labeled **estimated**. No stem was placed or saved in the separation continuation | HTDemucs job (6) | implemented / tested (doc says each spool WAV was hashed against the receipt and fully FFmpeg-decoded; hashes not reproduced in doc) |
| 8 | Bass estimate asset | `4C3D591F-630F-4869-B894-8A1BD50427D8` | one of the four 44.1 kHz outputs (item 7), placed as `Estimated stem` lane | HTDemucs job (6) | implemented / tested / live-exercised (placed, saved, rendered, exported — see 11–13) |
| 9 | Plan revision 5 | `AC5F167E-C253-4EC1-B62A-CD01F82EC17C`, arrangement `7639AB28-D9AD-4BE2-A9EE-90E678E38837` | Entire Take (5) placed at timeline frame 0 on one Audio lane; registered Arrange source = 48 kHz, 3,932,096 frames; save/reopen verified (revision, clip, frames, hash, Take ID, Generation ID all reappeared) | Take (4)/Asset (5) | implemented / live (doc-asserted UI/API receipts) |
| 10 | Render record (rev 5) | `B344823F-89E7-421E-9159-9F65831D04D1` | one active clip, 3,932,096 timeline frames, 81.918667 s, 48 kHz stereo; identity render — content-addressed dedup resolved to source Asset (5) | Plan revision 5 (9) | implemented / live (receipt-verified browser download) |
| 11 | Plan revision 6 | `D61E6DE9-CE15-4A3C-9A2F-32CC4964B42C`, same arrangement `7639AB28-D9AD-4BE2-A9EE-90E678E38837` | Bass estimate (8) added as `Estimated stem` lane; original Take clip kept, **its track muted**; no planned-section anchor claimed | Assets (5) + (8) | implemented / live (doc-asserted) |
| 12 | Render record (rev 6) | `5B98DB91-C236-43B3-A477-A05D416409C0` | one active clip (Bass estimate; Audio muted), **3,932,097 timeline frames**, 48 kHz stereo | Plan revision 6 (11) | implemented / live (doc-asserted) |
| 13 | Revision-6 render WAV asset | `EE82161D-6B9B-4476-893C-48DE3A93B2C3`, SHA-256 `0f77432a9a3382386f93ae7d683a4ff51d3d2f24076bb75147ece199ce4f9493`, **15,728,432 bytes** | PCM s16le, **48 kHz**, stereo, **3,932,097 frames**, 81.918688 s. Byte check: 3,932,097×4+44 = 15,728,432 ✓ exact WAV s16le layout. Normal UI receipt-verified byte count/hash before download; `~/Downloads/arrangement-7639AB28-D9AD-4BE2-A9EE-90E678E38837 (1).wav` independently byte/hash/ffprobe/FFmpeg checked | Render record (12), source lineage Bass estimate (8) + Take (5) | implemented / tested / live-exercised (receipt + independent download verification in doc) |

### Related terminal record (for context, not part of the sample/stem chain)

- Failed first retained attempt: Commit `44C64F5E-8E68-4D03-94AE-511B9178B18C`, Generation `20986E51-B396-43FE-9ACB-2F3333B63345`, Job `DBBA7CE1-F374-4F9D-827E-99772F33AB2F`, terminal `renderer_not_ready` (`/health` invalid JSON, HTTP 403), `attemptCount=1`, no Take/audio persisted. Reconciled terminal; receipt left unchanged.

## Sample-rate boundary (44.1 kHz stems ↔ 48 kHz timeline)

- The doc states: "Audio frame positions remain explicitly distinct from planned musical ticks." No separate explicit "resample" step is described for the stem lane.
- Implied conversion arithmetic (doc gives all inputs): Bass estimate 3,612,614 frames @ 44.1 kHz = 81.918686 s → rendered as 3,932,097 frames @ 48 kHz = 81.918688 s. Ratio 3,932,097/3,612,614 = 1.08844 ≈ 48,000/44,100 = 1.088435 ✓. Duration is preserved across the rate change; the +1 frame vs. the Take's 3,932,096 (3,932,096×4+44 = 15,728,428 ✓) is consistent with resample rounding of the stem (3,612,614 × 48,000/44,100 = 3,932,096.9 → 3,932,097).
- **Not verified:** which component performed the 44.1→48 kHz conversion (presumably the FFmpeg render path that produced the s16le render) is not named in the doc; anti-alias filter / dither / exact phase behavior is not documented. BPM remains descriptive with no stretch or resampling effect in the sample-placement path (`playbackRate: 1`).

## Migration `011_literal_sample_metadata.sql` — what it does and its live state

Full file read (20 lines). T-SQL against `dbo.AudioRegions`:

```sql
ALTER TABLE dbo.AudioRegions
  ADD SampleType varchar(16) NULL,
      TempoBpm decimal(5,2) NULL,
      MusicalKey nvarchar(32) NULL;

ALTER TABLE dbo.AudioRegions WITH CHECK
  ADD CONSTRAINT CK_AudioRegions_SampleType CHECK (
    SampleType IS NULL OR SampleType IN ('one_shot','loop')
  );

ALTER TABLE dbo.AudioRegions WITH CHECK
  ADD CONSTRAINT CK_AudioRegions_TempoBpm CHECK (
    TempoBpm IS NULL OR TempoBpm BETWEEN 1 AND 999.99
  );

ALTER TABLE dbo.AudioRegions WITH CHECK
  ADD CONSTRAINT CK_AudioRegions_LiteralSampleMetadata CHECK (
    Intent = 'literal_sample'
    OR (SampleType IS NULL AND TempoBpm IS NULL AND MusicalKey IS NULL)
  );
```

- Scope of change: adds three nullable columns (`SampleType` varchar(16), `TempoBpm` decimal(5,2), `MusicalKey` nvarchar(32)) plus three check constraints: SampleType ∈ {NULL, `one_shot`, `loop`}; TempoBpm ∈ {NULL, 1–999.99}; and the three metadata fields may be non-null only when `Intent = 'literal_sample'` (Flip/Inspiration regions cannot carry metadata). Legacy rows remain valid with NULLs.
- Companion code changes recorded in the doc (not re-verified here): repository read/insert/update round-trip, API create/PATCH validation (two-decimal BPM guard), sample-editor One-shot/Loop + BPM/key inputs, Arrange source-selector labeling, metadata cleared on intent change. Test evidence: control-plane 281/281, native 59/59, Svelte check 0/0, isolated build passed.
- **Live-DB application state: UNKNOWN.** The doc's last direct statement on this point: "Remaining verification boundary: persistence tests use a mocked repository; migration was not applied; live SQL save/reopen and browser metadata save/reopen were not exercised. No live DB, Song, or Take was mutated." No DB query is available from this lane, so this cannot be resolved here — do not guess. (For contrast, migration `010_estimated_stem_audio_regions.sql`, SHA-256 `272a6b34efad4a3c8a212f069bb4f0b8d46d8b3438680a178b31f5845594ca07`, IS recorded as applied after migrations 001–009 matched checksums.)

## Flags — doc claims not independently confirmable from readable files

1. **All DB-persisted rows** (assets, takes, commits, generations, jobs, revisions, renders, audio regions) are asserted only by the execution doc. The doc's own reviewers note live SQL was not queried in their environments either; runtime verification rests on live UI/API/download receipts, which are unreachable from this read-only lane. From here, these are doc-asserted, not confirmed.
2. **Per-stem asset IDs and hashes** for drums/other/vocals are not in the doc — only that each spool WAV was hashed and decoded. Only the Bass estimate asset ID `4C3D591F-...` is recorded.
3. **Stem sample width / header layout:** 28,900,970 bytes ÷ 3,612,614 frames = 8.000016 bytes/frame — consistent with 32-bit samples stereo, with 58 bytes above 8×frames (not the 44-byte canonical WAV header). The doc never states the stem WAV format/width; this is arithmetic, not a stated fact.
4. **The 44.1→48 kHz conversion step** is implied by frame counts (see boundary section), never explicitly named or characterized (no filter/dither/phase detail).
5. **`files.search` on the Mac is filename-only** — it returned 0 content matches for `542f0edb`, so no second textual source of these IDs was found on disk in the docs folder; `docs/` also contains `LOCAL_STEM_SEPARATION_2026-09-28.md` and `APP_ENGINE_INTEGRATION_2026-09-28.md`, which were not in scope and not read.
6. Test counts cited (281/281 etc.) are doc-asserted; no test was rerun here. No Azure, Suno, GPU, or cloud claim beyond what is in the table was verified.

## Lineage summary (one line per derivation)

`SR Integration Test — Fresh Ambient Sketch` (Song `5E77FC94-...`) → Commit `FC6B64D9` → Generation `0A889EE1` → Job `F5C405F5` (T4, 81.918667 s) → Take `67B9C8F3` → Asset `744BF51B` (48 kHz, 15,728,428 B, `c535b74a…`) → HTDemucs job `542f0edb` (local, Metal) → 4× estimated 44.1 kHz outputs (drums/bass/other/vocals, 3,612,614 frames each) → Bass `4C3D591F` placed in Plan revision 6 `D61E6DE9` (arrangement `7639AB28`) with Take track muted → Render `5B98DB91` → Asset `EE82161D` (48 kHz, 15,728,432 B, `0f77432a…`, 3,932,097 frames). Migration 011 adds literal-sample metadata columns to `dbo.AudioRegions`; not applied to live DB (state UNKNOWN).
