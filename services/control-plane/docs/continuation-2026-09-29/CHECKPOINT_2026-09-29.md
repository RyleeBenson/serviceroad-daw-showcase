# Restart-safe checkpoint — Service Road continuation, 2026-09-29

Owner objective: one full editable composition in the normal Song workspace → meaningful Preview → real full-song audio → reversible Arrange/sample/stem editing → save/reopen → verified exports. Technical verification stays separate from artistic approval.

## Protected identifiers (never apply / dismiss / regenerate / overwrite)
- Song: `Exposed Minor` (live DB revision 4 at last inspection; Song ID not yet resolved from records — resolve before any Song-scoped write)
- Proposal: `DA19E8C8-4F9E-4F05-9B8A-2C122DFC7B0B` (remains proposed, unapplied)
- Test fixture Song (mutation-allowed, clearly named): `SR Integration Test — Fresh Ambient Sketch` (`5E77FC94-0FD8-4C1E-90F3-4EE00BC62A3C`), last recorded at Plan revision 6
- Separate Preview test Song: intentionally instrumental, Plan revision 3 (distinct from the integration Song's revision 6 — do not conflate)

## Completed and verified (from reconciled record, 2026-09-29 ~09:15 MDT)
- PreviewSet `040A1E90-8407-593E-836F-C168E9F2AECB`: all three candidates (A/B/C) succeeded serially on the existing single-replica T4; each returned 17.9187 s, 48 kHz stereo WAV; downloaded SHA-256 matched durable asset receipts. DO NOT RESUBMIT.
- Azure ingress rule `owner-current-ip = 170.203.218.97/32` verified in place; one bounded `/health` returned HTTP 200 (CUDA, 1 model). DO NOT REPEAT the setup loop.
- GUID-case normalization patch CONFIRMED IN SOURCE (2026-09-29): `SectionPreviewPanel.svelte` line 252 `sameId()` does case-insensitive compare; used for sourcePlanRevisionId (L201), sectionDefinitionId/sectionInstanceId (L202/226/229/379/556-558), and songId (L605). Live-serving status unverified (needs browser check that Vite :5173 serves this checkout).
- Sample migration `011_literal_sample_metadata.sql` EXISTS in source (`sql/`, 653 bytes, T-SQL for Azure SQL `dbo.AudioRegions`). Last direct statement: NOT applied. Live DB state unverifiable from this lane (no shell/DB query available).
- Execution record `docs/SERVICE_ROAD_WORKSTATION_EXECUTION_2026-09-28.md` (267 lines) and `docs/APP_ENGINE_INTEGRATION_2026-09-28.md` fully re-read; baseline reconciled.
- API log tail (to 2026-09-28T23:49:36Z): API served traffic through 23:49Z; 23 historical status=500; 2 Azure-SQL pool ETIMEOUTs, one causing a 500 on `GET /v1/songs/:id` after ~322 s pool_connect. DB is Azure SQL Server (not local SQLite). No log writes after 23:49:36Z as of 09:15 MDT — API/worker liveness unconfirmed (needs process/port check).

## Current task (this lane, read-only capable)
- Recovered: NO output files exist on the Mac for the three unfinished tasks (Requirements reconstruction, Renderer full song route, Timeline sample stem inventory). Searched `/tmp`, `/private/tmp`, and the full workspace tree by name. Parent agent may hold their handoff results in its own context — check there before treating this as lost.
- Redoing all three as read-only analysis lanes (spawned 2026-09-29 ~09:20 MDT), outputs to `docs/continuation-2026-09-29/`:
  1. `REQUIREMENTS_RECONSTRUCTION_2026-09-29.md` — rebuild requirements list from docs + evidence bundle + codex inventory; mark coverage gaps.
  2. `RENDERER_FULLSONG_ROUTE_2026-09-29.md` — qualify the full-song audio path from pinned audio.cpp/YuE2 source; honest limitation report (2,048-frame VAE cap vs 5,159-frame plan).
  3. `TIMELINE_SAMPLE_STEM_INVENTORY_2026-09-29.md` — inventory saved stems (HTDemucs job `542f0edb-dafd-5672-8330-677db0de273c`, 4 outputs @44.1 kHz), revision-6 arrangement, sample-metadata state.

## Active jobs / next actions
- NEXT (needs shell-capable lane — parent delegation): verify live processes (Vite :5173, API :8787 via /control, worker :8788), rerun full suites (control-plane, native, Svelte check), isolated production build, confirm GUID patch live in browser, check Azure SQL migration state for 011.
- NEXT (needs browser lane — parent delegation): PreviewSet Apply-gate exercise in the normal UI (decision → Apply → revision), candidate A/B comparison playback, reload/recovery.
- BLOCKED without owner authorization: any new paid GPU/renderer job. Reuse completed paid results. The user's spend stance: the CAD 25 alert threshold is not a blocker, but that is not unlimited authorization — each new paid batch needs its own explicit approval.
- DO NOT: create a second Song workspace/composition authority; treat the 8-bar fixture or 17.9 s previews as the product; add Cloudflare to the renderer path; change hardware; touch Suno projects (Safari read-only reference only).

## Environment constraints of this lane
- This lane runs as a subagent with device file-IO only (`device.invoke files.*` on Rylee's MacBook Air). No shell execution, no test/build runs, no browser operation, no direct DB/API queries from this lane. Shell/browser work is delegated to the parent (main agent) lanes.
