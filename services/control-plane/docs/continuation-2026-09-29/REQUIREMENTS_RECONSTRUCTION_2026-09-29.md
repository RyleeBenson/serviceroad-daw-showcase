# Requirements reconstruction — Service Road editable song workstation

**Date:** 2026-09-29  
**Author:** read-only reconstruction subagent (device-scoped; no shell, no browser, no live-system access)  
**Basis:** the five files listed below, read in full on Rylee's MacBook Air. Nothing in this document was derived from live API, database, browser, or shell inspection; implementation states are reported *as claimed by the source documents*, and anything those documents do not establish is marked `unknown` or `open`.

## Source documents read

| # | File | Scope read |
|---|------|------------|
| 1 | `~/.config/serviceroad-music/workspaces/service-road-control-plane/docs/SERVICE_ROAD_WORKSTATION_EXECUTION_2026-09-28.md` | Full — all 267 lines |
| 2 | `~/.config/serviceroad-music/workspaces/service-road-control-plane/docs/APP_ENGINE_INTEGRATION_2026-09-28.md` | Full — all 53 lines |
| 3 | `~/Desktop/2026-09-28/files-pasted-by-the-user-service/outputs/service-road-completion-evidence/SERVICE_ROAD_COMPLETION_2026-09-28.md` | Full — all 107 lines |
| 4 | `.../service-road-completion-evidence/SERVICE_ROAD_EVIDENCE_2026-09-28.json` | Full — all 214 lines |
| 5 | `~/.codex/.chatgpt-projects/g-p-6aa95fcee9bc8191a9bceb1e84749e15/service-road-workstation-architecture/MUSIC_REFERENCE_INVENTORY.json` | Full — all 390 lines |

## Requirements provenance (direct-user sources, as summarized by doc 1)

- **Sep 23, 2026 — "Design Service Road workstation"**, thread `01a0cf2e-90c1-79d2-8359-42d658efbda2` (earliest located direct-user source; attachments inventoried by `/root/history_requirements`).
- **Sep 25, 2026 — "Run YuE2 GPU acceptance test (8)"**, thread `01a0d895-5b88-7e20-aeb0-fa893d329934` (Plan-is-the-song, audition-of-the-Plan, Preview, Samples, Arrange requirements).
- **Sep 27, 2026 — "Integrate Service Road workflows"**, thread `01a0e63f-3e7e-7fc0-adb7-830bf69cae43` (one Song identity, authoritative `document.composition`, source/sample/stem/arrangement boundaries, Exposed Minor as acceptance fixture).

> **Coverage caveat:** the raw thread texts were not among the five files read; the summaries above and the requirement statements below are taken from doc 1's reconciliation of them. Where a requirement below is labeled **user-stated**, it appears in doc 1's "Reconciled requirements" or is attributed there to one of the three threads. Where it is labeled **inferred**, it was introduced by the engineering team as a mechanism to satisfy a user-stated requirement.

## Coverage gaps — explicitly marked, not filled

- **`~/Desktop/Desktop History/` — absent.** Checked by `/root/history_requirements` and unavailable in this environment. Retrospective conversation coverage is therefore limited to accessible project conversations and identified project attachments.
- **`~/Desktop/Tab Database/` — absent.** Same limitation. No tab content was inventoried or used as composition evidence from these paths.
- **MUSIC_REFERENCE_INVENTORY.json exists and was read**, but per doc 1 its named recordings, PDFs, and riff WAVs were only checked for *existence*; hashes, content, and musical interpretations "remain to be independently inspected before they are used as composition evidence." Do not treat inventory entries as verified musical facts.
- Chat-evidence exports referenced inside the inventory (`style-chat-evidence.md`, `groove-chat-evidence.md`, `reverse-chat-evidence.md`, `tempo-lyric-chat-evidence.md`) were **not** read in this task; the user's style-direction signals are therefore included below only as pointers, not as reconstructed text.

## State legend

- **implemented + live-exercised** — claimed in the docs as run against live local services and/or browser-verified with receipts (hashes, byte counts, decoded durations).
- **implemented + tested** — claimed in the docs as built with passing unit/integration test suites (counts quoted).
- **implemented, as-reported** — described as built and reviewed but without the live/test receipt quoted in the read sources.
- **partial** — some sub-paths verified, others not.
- **planned** — a written increment plan exists in the docs, but no completion record was read.
- **open gap** — explicitly recorded as not established.
- **unknown** — the read sources do not establish whether this exists or its current state.

# Cross-cutting requirements (apply to all phases)

| ID | Requirement | Origin | State | Evidence |
|----|-------------|--------|-------|----------|
| X1 | One durable Song is shared by Discuss, Plan, Preview, Commit, Arrange, playback, recovery, and export. Integrate into the existing Song data model; do **not** create a parallel application or database. | user-stated (Sep 23/27) | implemented + live-exercised | Doc 1: normal-workspace Commit, Arrange, Takes, export all run on the single test Song; one embedded Arrange panel, `/control` route |
| X2 | Existing Songs, proposals, Takes, inherited work, and cloud security are preserved. | user-stated (baseline) | implemented + live-exercised | Docs 1-4: Exposed Minor + proposal `DA19E8C8-4F9E-4F05-9B8A-2C122DFC7B0B` untouched across all increments; snapshots archived with SHA-256 |
| X3 | No silent Plan mutation and no hidden waveform-preservation claims; technical evidence stays separate from artistic approval. | user-stated (baseline) | ongoing policy, honored per docs | Doc 1 repeatedly declines artistic-approval claims; rehearsal ABC labeled symbolic only |
| X4 | All edits go through the proposal-first flow (Coproducer proposal compilation, stored proposal validation, Apply transaction disposition, immutable Plan revision). No bypass. | inferred | implemented + tested | Doc 1: v1 edits, v2 pitch op, comparison wiring all route through this flow |
| X5 | Renderer notation is a derivative, not the Plan. | user-stated | implemented, as-reported | Doc 1 reconciled requirements; projection reports record losses |
| X6 | Azure T4 resource: keep the existing T4/one-replica profile; the CAD 25 budget alert threshold is **not** a blocker (user explicitly clarified 2026-09-28; more may be spent, but not unlimited and no new hardware). No Cloudflare route in this generation path. | user-stated (clarification 9-28) | as-reported policy | Doc 1: pinned revision `ca-serviceroad-yue2-gpu--receipt0924`, max 1 replica; one approved ingress rule replacement |
| X7 | Suno is a read-only reference (session/Studio/Learning Center observed; Sounds One-Shot/Loop, BPM Auto, Key Any observed). No generation, upload, project edit, or export in Suno. | inferred (mission guardrail) | honored per docs | Docs 1, 5: repeated no-Suno-action statements; one Mac-lock block noted |
| X8 | Production builds must not write to the inherited dirty `webui/native/dist`; use disposable overlays. | inferred | honored per docs | Doc 1: builds in `/tmp/service-road-native-build.*`, `/private/tmp/service-road-native-midi-export-20260928`, etc. |

---

# 1. Discuss

| ID | Requirement | Origin | State | Evidence |
|----|-------------|--------|-------|----------|
| D1 | The Discuss/conversation surface operates on the same durable Song (shared Song identity across phases, doc 1 reconciled R1). | user-stated | implemented, as-reported | Doc 1: one Song workspace; `/control` is the UI-to-control-plane route |
| D2 | Composition-target selection is visible in the workspace and **frozen with the proposal**; a selection change during a pending request must not retarget it. | inferred (safety) | implemented + live-exercised | Doc 2: target visible and frozen; selection change during pending request did not retarget |

---

# 2. Plan

| ID | Requirement | Origin | State | Evidence |
|----|-------------|--------|-------|----------|
| P1 | The Plan is a full editable musical source with stable section identity/occurrences, independent parts, harmony, events/rests, transitions, locks, and provenance. | user-stated (Sep 23) | partial | v1 + v2 models exist (see P3/P4); complete multi-part authored Plan with coherent ending is an **open gap** |
| P2 | Plan revisions are immutable. Apply saves a new revision; Undo restores prior musical content in a new revision; a stale Apply is rejected (409 / `stale_plan_revision`) without mutating the Plan. | inferred | implemented + live-exercised | Doc 2: bass-rhythm Apply to revision 3; Undo to revision 4; stale piano-upper Apply rejected; doc 1 repeats the guard |
| P3 | Plan schema v1 (canonical ABC) stays compatible; schema v2 (connected event grid `service-road-event-grid-v2`) uses a separate strict validator; do not relax validation when integrating. | inferred | implemented + tested | Doc 1: v2 bridge contract plan, tamper rejection, Plan v1 compatibility required; focused composition tests 55/55 |
| P4 | Connected-composition bridge: frozen versioned document retaining exact section-occurrence, part, phrase, event, transition, and source provenance IDs; complete source-event coverage; deterministic validation/replay; exact duration; current-revision rehearsal bytes; renderer export deliberately blocked; unsupported/lost event kinds rejected rather than silently lowered. | inferred | implemented + tested | Doc 1: bridge plan + pitch-proposal verification (control-plane 257/257, native 50/50, Svelte 0/0/0 at that increment); rehearsal-cache derivation |
| P5 | Rehearsal ABC / note-sketch audition is symbolic score-comparison evidence only, never presented as rendered audio or a saved Take. | inferred | implemented, as-reported | Docs 1-2: comparison audition wired (Exposed Minor 11-note Picked Passage both directions); UI labels note sketch as not rendered audio |
| P6 | A complete multi-part Plan with meaningful full-song structure, coherent duration, and an intentional ending exists and is the compositional basis for renders. | user-stated (mission) | **open gap** | Doc 1: "A full, authored multi-part Plan ... has not been assembled or rendered"; only the 8-bar fixture (34.3 s planned duration, 8-bar D minor draft) exists |

---

# 3. Composition (proposal-first edits on the editable source)

| ID | Requirement | Origin | State | Evidence |
|----|-------------|--------|-------|----------|
| C1 | Reusable proposal-first operations: composition drafting, phrase replacement, bounded rhythm changes (v1 `change_composition_rhythm`), instrument-role phrase replacement, harmony changes, voicing changes. Only the non-draft rhythm change is verified as successfully applied in the exercised path. | user-stated (Sep 25 Plan/composition reqs) + inferred | partial: implemented + live-exercised for rhythm; others implemented + tested or as-reported | Doc 2: bass-pulse rhythm change applied (bars 5-6); harmony/voicing attempt rejected by validation; harmony/voicing playback labeled unchanged note sketch |
| C2 | v2 pitch edits: deterministic per-event pitch change targeting existing stable note event IDs in exactly one Plan occurrence and part; bound to base revision and composition digest; preserves non-pitch data; rejects stale/duplicate/out-of-range/non-note/locked/cross-scope edits; rebuilds full/section/transition rehearsal caches; renderer export stays blocked. | inferred | implemented + tested | Doc 1: contract + verification; independent read-only reviewer found no material defect; review was static (no live SQL/browser) |
| C3 | v2 rhythm edits (`edit_connected_song_rhythm`): within-bar 16th-note onset/duration on stable event UUIDs, one part + one complete section occurrence; preserves identity/kind/pitch; rejects drums/chords/invalid bounds/out-of-selection/overlap; replay at Apply; Undo/disposition retained. | inferred | **planned**: increment plan written in doc 1; no completion/verification record was read | Doc 1: "Increment plan - proposal-first rhythm edits" |
| C4 | Harmony validator correctness: `maj9/11/13`, `m7b5` vs diminished seventh, altered-fifth replacement, required chord tones, slash bass must validate correctly (audit found maj9/m7b5/altered-fifths misclassification). | inferred (from audit defect) | implemented + tested, as-reported | Doc 1: audit reproduced defects in memory; later agent confirmed finite grammar handles the cases; three focused suites 55/55; unsupported-notation examples remain recorded |
| C5 | No-op edits must be detected: a voicing edit that leaves rehearsal ABC and YuE2 conditioning identical must change the relevant derived audition/projection or be reported as ineffective and unavailable on that route. | inferred (audit to decision) | **unknown** | Doc 1 audit reproduced the defect and decisions list "correct falsifiable validator defects first," but the read sources do not record whether the no-op-voicing fix landed |
| C6 | Composition proposal comparison: exact event matching by stable event UUID (including repeated identical chords); covered authored-harmony/voicing proposals wire comparison audition; ABC comparison carries accidentals between notes in a bar and retains tempo directives; compound part-and-harmony edits atomic; rejects unrelated score changes, stale bases, wrong-bar/missing-track edits, uncovered directives. | inferred | implemented + tested | Doc 1: continuation update; control-plane 231/231, native 38/38, focused 23/23 |
| C7 | Property-scoped locks restrict edits; locked events reject edits. | user-stated (reconciled R2) | partial | Doc 1: audit found incomplete property-scoped locks; v2 pitch op rejects locked edits; full lock model reconciliation is **planned** in the connected-composition plan |
| C8 | Scored occurrence reorder must propagate Plan order and score order together (audit: reorder could change Plan order while leaving score order unchanged). | inferred (audit defect) | **unknown** | Doc 1: defect recorded in audit and in decisions ("add tests that reject or correctly propagate ... scored occurrence reorder"); no fix record was read |
| C9 | 8-16-bar monophonic draft caps and the disconnected longer `connectedSong` event model are reconciled without discarding stable source/phrase/section/occurrence/provenance IDs. | inferred (audit to decision) | **planned** | Doc 1: decisions + "Continuation plan - connected composition as the Song's editable source" |

# 4. Preview

| ID | Requirement | Origin | State | Evidence |
|----|-------------|--------|-------|----------|
| PV1 | Constrained Preview A/B/C: request idempotency, A/B/C persistence, Candidate-to-Take lineage, user decision, Apply revision behavior. | user-stated (Sep 25 Preview) | implemented + tested | Doc 1: read-only Preview audit confirmed these; existing Preview/Flip A/B/C infra reusable |
| PV2 | Distinct per-axis treatments for each allowed axis: pure per-slot/axis treatment builder with defaults, editable values in the Preview panel, submitted map axis-specific and distinct across A/B/C; allowed/locked-axis validation, exact Plan revision context, pending-request recovery, explicit Generate button unchanged. | inferred (audit found the builder copied one prose treatment into every axis) | **planned**: increment plan written; a 240-char `mutation.description` overflow bug was found and being corrected before completion | Doc 1: "Increment plan - distinct Preview treatments"; completion not established in read sources |
| PV3 | Rendered (actual-audio) constrained Preview A/B/C with user selection of a candidate. | user-stated | **open gap** | Doc 1: "constrained audible A/B/C Preview has not been selected"; doc 4: `rendererJobs: 0` in the completion evidence |
| PV4 | Symbolic browser audition (note-sketch player) must be explicitly labeled as not rendered audio / not a saved Take. | inferred | implemented, as-reported | Docs 1-2: labels present; used for Exposed Minor Picked Passage comparison |

---

# 5. Commit / audio generation

| ID | Requirement | Origin | State | Evidence |
|----|-------------|--------|-------|----------|
| K1 | Full Commit flow: preflight (Ready/blocked) on the exact current Plan revision, Commit admission, Generation, Job, Take, with immutable request snapshots, idempotent admission/recovery, and durable receipts. | user-stated (mission) | implemented + live-exercised (bounded fixture) | Doc 1: failed first Commit `44C64F5E-8E68-4D03-94AE-511B9178B18C` (`renderer_not_ready`, HTTP 403, no Take); reconciled as terminal; fresh Commit `FC6B64D9-1472-428A-A5EB-C0EB3025E2E9` to Generation `0A889EE1-0D3E-471D-A6A1-ADE4065812DA` to Job `F5C405F5-C63E-4F15-BCDC-BC2AD848D988` succeeded on T4 (70,343.5 ms wall, 81,918.667 ms audio, RTF 0.8587) |
| K2 | Composition-to-renderer projection: v1 submits exact validated two-voice rehearsal ABC; v2 is opt-in only with explicit selection of one or two stable part IDs, validating monophony/timing/MIDI bounds, disclosing omitted parts/event classes and conditioning limits in the report and immutable Commit manifest; COT Melody/Full only (COT Off blocks; linked section ABC blocks); saved v2 `rendererExport` stays blocked with null ABC. | inferred | implemented + tested | Doc 1: projection increment; control-plane 291 tests; Commit compiler version 7; pinned YuE2 audit (ABC is BPE-tokenized; no grammar/voice validator in request code; two lanes labeled experimental) |
| K3 | UI frame cap of 2,048 frames (~81.92 s) blocks long-form requests; long plans (Exposed Minor: 128 bars / 5,159 semantic frames / 206.35 s) are reported blocked, not silently truncated. | inferred (policy) | implemented, as-reported | Doc 2: preflight marked the 128-bar plan blocked |
| K4 | Full-song renderer qualification: long-form route (~206.35 s / 5,159 frames), returned stop/truncation evidence, and T4 attention memory behavior. Renderer research: the 81.918667 s output equals the ~2,048-frame VAE cap after edge crop; pinned semantic max 9,000 is a generation ceiling, not completion proof. | user-stated (full-song audio) | **open gap** | Doc 1: "full-song T4 completion and termination evidence remain open"; approved render was the 8-bar fixture only |
| K5 | Generated-audio validation must be full decode/sample measurement before Take persistence (not RIFF/header-only); preserve commit revision lineage and idempotent worker semantics; handle truncation, malformed output, storage failure, late results, restart recovery. | inferred (audit to decision) | implemented + live-exercised for the fixture | Doc 1: retained Take asset verified by byte count, SHA-256, ffprobe metadata, and full FFmpeg decode; decisions list failure-mode tests; cancellation route still missing (doc 4 audit) |
| K6 | Bounded render batch: at most 2 sequential jobs (one short original instrumental, then one alternative from the same immutable Plan with a different seed); stop after failure/unknown; new disposable 12-bar 96 BPM fixture (~30 s planned); semantic tokens 0-750; proposed US$5 aggregate ceiling; live renderer identity/hardware check first. | inferred (proposal) | **proposed only - NOT authorized** | Docs 3-4: conditional proposal with unmet prerequisites (reviewable projection report, disposable Song, durable-route data, live identity check, cost ceiling); `authorized: false` |
| K7 | Style-text ceiling of 1,000 UTF-16 units (Service Road policy). | inferred (policy) | implemented, as-reported | Doc 2: preflight recorded a 971/1,000-character style for the fixture |
| K8 | No renderer request is dispatched without the bounded batch proposal and its authorization; renderer jobs stay serialized; only the named integration fixture is used for mutation. | inferred (mission guardrail) | honored per docs | Doc 1 current constraints |

---

# 6. Arrange / sample / stem editing

| ID | Requirement | Origin | State | Evidence |
|----|-------------|--------|-------|----------|
| A1 | Arrangement document over immutable Assets/Takes/source regions with explicit source-frame, timeline-time, beat/bar coordinates; reuse local FFmpeg and engine capabilities. | inferred | implemented + live-exercised | Doc 1: arrangement `7639AB28-D9AD-4BE2-A9EE-90E678E38837` saved in Plan revisions 5 and 6 with exact frames/lineage |
| A2 | Arrange is reachable from the normal human Song view (no second workspace); panel opens in the same Song surface, keeps the panel mounted when returning to the Song, filters all source/stem/Flip choices to the open Song. | inferred | implemented + live-exercised | Doc 1: `Arrange` button added; browser-verified embedded panel; cross-Song filtering regression tests |
| A3 | Timeline editing: start/source-start/source-end controls, sample trimming, midpoint split, repeat-after-duration, track and clip mute/solo, gain, pan, fades, optional planned-section references, one-step draft Undo, immutable Plan save, synchronized range audition. `clip.muted` is operative (muted source not fetched/mixed; unmute restores identical PCM). | user-stated (Sep 25 Arrange) | implemented + live-exercised (observed in UI; mute path fixture-tested) | Doc 1: capability observation; mute verified with fixture tests (control 2/2, native 3/3); SQL durability via stubbed boundary only |
| A4 | Arrangement render to local WAV with render receipts, then receipt-verified browser download (byte count + SHA-256 checked before download). | inferred | implemented + live-exercised | Doc 1: revision-5 render `B344823F...` (3,932,096 frames) and revision-6 render `5B98DB91...` (3,932,097 frames) downloaded; both independently hash/ffprobe/FFmpeg-decoded |
| A5 | Sample modes as distinct verified behaviors: `literal_sample`, `flip`, `inspiration`. Inspiration is reference-only (never placeable). Flip records derived audio + recipe; Flip lineage requires candidate asset in-Song and FlipSet pointing at the exact parent region. | user-stated (reconciled R4) | implemented + tested | Doc 1: lineage validation fixes + regression tests (wrong parent region / wrong candidate asset rejected) |
| A6 | Literal samples persist: exact source bytes, asset/hash, exact half-open sample range `[startSample, endSample)`, source sample rate; arrange placement preserves them at `playbackRate: 1` with no tempo-alignment inference. | user-stated | implemented + live-exercised | Doc 1: sample editor/arrange workflow; source bytes preserved |
| A7 | Literal-sample owner metadata: explicit one-shot/loop classification plus optional declared BPM/key survive save/reopen; legacy rows stay valid and unclassified; BPM/key are descriptive only (no stretch/resampling). Migration `011_literal_sample_metadata.sql` (nullable columns; BPM 1-999.99, 2 decimals; key label <= 32 chars; metadata limited to literal samples). | inferred | implemented + tested, **not live-exercised** | Doc 1: control-plane 281/281, native 59/59, Svelte 0/0/0; persistence tests mocked; migration not applied; browser save/reopen not exercised |
| A8 | Sample transcription, conditioning, and continuation as distinct verified behaviors. | user-stated (reconciled R4) | **open gap** | Doc 1: listed under remaining work ("sample transcription/conditioning/continuation contracts" not established); doc 2: ingestion/conditioning not verified; checked-in YuE2 parser rejects `audio_input` |
| A9 | Stems: estimated stems (HTDemucs drums/bass/other/vocals, labeled estimated with exact hash/lineage) are offerable as Arrange sources; stem role aliases can display distinct choices over shared asset bytes; no native instrument stem is claimed. | inferred | implemented + live-exercised | Doc 1: local HTDemucs job `542f0edb...` succeeded (pinned revision `83c5d96c03023ff5a7712570d057ce26c8769f98`, audio.cpp 0.8.1 Metal); four outputs verified by hash + FFmpeg decode; bass estimate placed in revision 6 arrangement and exported |
| A10 | Audio frame positions are explicitly distinct from planned musical ticks. | inferred | implemented, as-reported | Doc 1: capability observation ("Audio frame positions remain explicitly distinct from planned musical ticks") |
| A11 | Exact bar-to-audio edits are gated until alignment is measured. | inferred | enforced-by-absence (no exact alignment claimed) | Doc 1 decisions: "Gate exact bar-to-audio edits until alignment is measured"; no measurement evidence in read sources |

# 7. Save / reopen

| ID | Requirement | Origin | State | Evidence |
|----|-------------|--------|-------|----------|
| S1 | Reopening a Song through the normal picker recovers its saved Plan revision and composition. | user-stated (reopen/recovery) | implemented + live-exercised | Doc 2: fresh Song reopened, recovered revision 4 + composition |
| S2 | Saved-Take selection is restored on page reload only if the Take still exists (stale references cleared); selection never autoplays; separate Select / Play / Download actions; WAV download checks response, metadata, byte count, SHA-256 first. | inferred | implemented + live-exercised | Docs 3-4: browser-verified (take `EEB7691F-8E5A-4C2C-9857-7F5314AE0F7A`, 15,728,428 bytes, SHA-256 match); page reload restored selection; browser-process restart not verified |
| S3 | Arrangement save/reopen: immutable Plan revision records the arrangement (clips, exact source frames, asset hash, Take ID, Generation ID); reopening Arrange restores them. | user-stated (durable Takes, reopen) | implemented + live-exercised | Doc 1: revision 5 (Take clip) and revision 6 (bass-stem clip) reopened with full lineage; render receipts persisted |
| S4 | The separate Durable workstation route loads its records (currently shows "API online - database unavailable"). | user-stated (durable workstation) | **open gap** | Docs 3-4: route state unresolved; normal workspace works around it |
| S5 | Job/receipt recovery: idempotent admission, recovery of unknown outcomes without blind retries. | inferred | implemented + tested, as-reported | Doc 4 audit: immutable snapshots, idempotent admission/recovery, `outcome_unknown` handling exist |

---

# 8. Export

| ID | Requirement | Origin | State | Evidence |
|----|-------------|--------|-------|----------|
| E1 | Verified WAV export: the UI confirms receipt byte count and SHA-256 before starting the browser download; the received file is independently checkable (bytes, SHA-256, ffprobe, full FFmpeg decode). | user-stated (verified export) | implemented + live-exercised | Doc 1: two arrangement WAVs downloaded and independently verified; docs 3-4: Take WAV downloaded and verified |
| E2 | Revision-safe MIDI export for schema-v2 compositions: deterministic format-1 MIDI (960 PPQN; tempo/meter metadata; section-occurrence markers; named part tracks; full chord voicings; rests; channel-10 drums; stable event/section IDs in track metadata); route `GET /v1/songs/:songId/plan/midi?revisionId=` rejects missing/stale revisions and non-v2 Plans; `Download MIDI` action shown only for ready durable v2 Plans; copy states MIDI carries notes/timing, not instrument audio. | inferred | implemented + tested, **not live-exercised** | Doc 1: control-plane 273/273, native 54/54, Svelte 0/0/0; live route guard returned expected 400; actual browser binary download not exercised; no current saved v2 composition used for a real download |
| E3 | DAW-open verification of an exported file. | inferred | **open gap** | Doc 3: "DAW-open check" listed under remaining gaps; doc 4: `dawOpenVerified: false` |
| E4 | Owner artistic approval of the actual song (kept separate from technical evidence). | user-stated (acceptance boundary) | **open gap** | All docs: "owner listening/ending review remains open"; artistic approval explicitly pending |

---

# Reference-material requirements (from MUSIC_REFERENCE_INVENTORY.json)

These are context requirements for composition evidence, not workstation features.

| ID | Requirement | Origin | State |
|----|-------------|--------|-------|
| R-REF1 | Seven Suno-generated riff-compilation WAVs (`sources/`) are classified as *Suno-made artifacts*, not proven original/reference recordings; filename descriptions of content/tempo/tuning/structure are unverified; no riff/time-boundary map or rights record exists. | inventoried 2026-09-23 | as-reported; independent content inspection **not done** |
| R-REF2 | "A New Level" source package (4 UG PDFs, full-recording WAV, drum screenshot) is the dominant reference with explicit source manifest; score pages visually inspected per reports; WAV work is numerical analysis, not listening claims. | user-supplied | as-reported |
| R-REF3 | Metal-study library (19 entries: 13 UG score selections + A New Level study + 5 mixed-source comparisons) is explicitly *not* 19 complete score audits; uneven coverage preserved as conflicts, not normalized. | inventoried | as-reported |
| R-REF4 | Approved/rejected trait signals from chat-evidence exports (dominant reference ordering; dark/weighty/memorable groove with vocal room; rejections of happy/fast/overlong/washed-out drafts) must retain source message IDs and scope, not generalized into global bans. | user-stated (via chat evidence) | as-reported; raw exports **not read in this task** |
| R-REF5 | Provenance labels must be preserved: `original_or_user_supplied_asset`, `user_observation`, `measured_fact`, `source_grounded_research`, `hypothesis_or_assistant_proposal`, `approved_trait_or_rejected_trait`, `generation_or_derived_artifact`, `superseded_or_historical`. | inventoried | as-reported |
| R-REF6 | No assistant-generated tone chains, tempo interpretations, clip suggestions, or prompt drafts are promoted to canon without a direct user message adopting them. | user-stated (via inventory) | as-reported |

---

# Explicit coverage gaps (do not treat as closed)

1. **Absent archives:** `~/Desktop/Desktop History/` and `~/Desktop/Tab Database/` are unavailable. Retrospective conversation coverage is limited to accessible project conversations and identified attachments; the raw Sep 23/25/27 thread texts were not in the files read, only doc 1's reconciliation of them.
2. **Composition completeness:** no full authored multi-part Plan (P6); no rendered Preview A/B/C selection (PV3); no sample transcription/conditioning/continuation contracts (A8); no full-song T4 qualification or stop/truncation evidence (K4); no live migration or browser save/reopen of literal-sample metadata (A7); no DAW-open check (E3); no owner artistic approval (E4); Durable route data state unresolved (S4).
3. **Unverified-from-read-sources fixes:** no-op voicing-edit detection (C5), scored-occurrence-reorder propagation (C8) — defects recorded by audit, fix state not established in the five files read. v2 rhythm edits (C3) and per-axis Preview treatments (PV2) have written increment plans but no completion records in the read sources.
4. **Render batch:** the conditional 2-job bounded batch is a proposal with unmet prerequisites and `authorized: false` (K6); nothing authorizes a new GPU request.
5. **Reference integrity:** inventory existence checks only (R-REF1); content, hashes beyond the recorded ones, and musical interpretations remain to be independently inspected before use as composition evidence.

# Protected-data and change boundaries (standing)

- Song `Exposed Minor` (`85BEE9CC-D5B5-4165-93DA-394C6B3849AD`, Plan revision 4) and proposal `DA19E8C8-4F9E-4F05-9B8A-2C122DFC7B0B` (status `proposed`) remain untouched — do not apply, dismiss, regenerate, or overwrite. All read sources confirm they were preserved.
- No Song, proposal, Take, database, Azure configuration, or Suno project was to be changed by this read-only task; none was.
- No paid GPU/renderer work, Azure changes, or Suno changes were made.

# Method note for the next continuation

- This reconstruction was produced by a read-only subagent with device `files.read` only; no shell, no browser, no live API/database access. "Implemented + live-exercised/tested" states above reproduce the claims and receipts in the source documents (test counts, SHA-256 values, UUIDs, decoded durations); they are not independent re-verification.
- The highest-value next read targets are: the raw Sep 23/25/27 thread texts (if accessible), the chat-evidence exports (`style-chat-evidence.md`, `groove-chat-evidence.md`, `reverse-chat-evidence.md`, `tempo-lyric-chat-evidence.md`), and any newer continuation updates past 2026-09-28.
