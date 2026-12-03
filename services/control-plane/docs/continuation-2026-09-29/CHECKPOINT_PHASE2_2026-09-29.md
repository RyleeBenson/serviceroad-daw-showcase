# Phase 2 checkpoint — Service Road continuation, 2026-09-29 (~09:25 MDT)

Lane: device file-IO only (files.* on Rylee's MacBook Air). No shell execution, no port/process inspection, no test/build runs, no browser operation, no direct DB/API queries from this lane. Nothing was modified on the Mac except this file and the Phase 1 reports it builds on.

## Protected identifiers (untouched this phase)
- Song `Exposed Minor` (`85BEE9CC-D5B5-4165-93DA-394C6B3849AD`, Plan revision 4) — never opened for write.
- Proposal `DA19E8C8-4F9E-4F05-9B8A-2C122DFC7B0B` — remains proposed.
- Test fixture Song `SR Integration Test — Fresh Ambient Sketch` (`5E77FC94-0FD8-4C1E-90F3-4EE00BC62A3C`), Plan revision 6.
- Preview test Song: intentionally instrumental, Plan revision 3 (Song ID not in this lane's records — resolve from DB before any Song-scoped write).
- PreviewSet `040A1E90-8407-593E-836F-C168E9F2AECB` — NOT resubmitted. Azure ingress rule NOT touched. No paid GPU/renderer job started.

## Lane A.1 — runtime state (file evidence only)

### launchd labels — IMPLEMENTED (plists exist, load state unknown)
- `ca.serviceroad.music-control-api`: KeepAlive=true, RunAtLoad=true → `scripts/run-local-service.sh api` → `exec node --env-file-if-exists=.env src/api.mjs`, cwd = control-plane checkout. Stdout→`~/Library/Logs/ServiceRoadControlPlane/api.log`, stderr→`api.error.log`.
- `ca.serviceroad.music-control-worker`: same shape → `src/worker.mjs`, logs `worker.log` / `worker.error.log`.
- `ca.serviceroad.music-console`: unrelated legacy Azure-console python server (`deployment/music-azure/console/server.py`) — not part of the :5173/:8787/:8788 path.
- `launchctl list` / port binds NOT checkable from this lane. Loaded/running state: UNKNOWN.

### API log — TESTED (tail read), liveness UNCONFIRMED
- Last write `api.log`: 2026-09-28T23:49:36Z (~15.5 h silence as of this checkpoint).
- Tail (lines 4700–4825 of 4825): normal 200 traffic on `/v1/preview-sets/:id`, `/v1/assets/:id/content` (206/200), then `GET /v1/songs/:id status=500 duration_ms=351709.6` after `pool_connect label=azure_sql outcome=error code=ETIMEOUT duration_ms=322230.3`, then recovery: `GET /v1/songs status=200`. No shutdown/crash marker in tail.
- KeepAlive=true would write `control_api_listening=127.0.0.1:8787` on restart — no such line after 23:49:36Z. Silence is consistent with (a) alive-but-idle overnight, or (b) dead with job unloaded. Cannot distinguish without `launchctl list` / port check.

### Worker log — TESTED (full read), liveness UNCONFIRMED
- Last write `worker.log`: 2026-09-28T22:07:58Z (~17 h silence). Shows repeated `worker_started` / `worker_notify_listening=127.0.0.1:8788` restarts and `generation_succeeded` incl. `0A889EE1` (Main take). No error tail.

### Vite :5173 — UNKNOWN
- No launchd plist supervises it (started manually per history). Proxy map verified in `webui/native/vite.config.ts`: `/control` → `http://127.0.0.1:8787` (rewrite strips prefix); `/v1`, `/health` → `http://127.0.0.1:8080`. Whether :5173 currently serves, and whether it serves the patched checkout, needs the browser lane.

## Lane A.2 — suites and build: BLOCKED (no shell in this lane)
Handoff commands for a shell-capable lane (do NOT run from here):
- Control plane: `cd service-road-control-plane && node --test` (package.json `"test": "node --test"`, node >= 22). Last doc-asserted count: 294/294.
- Native UI: `cd webui/native && node --test` (12 `*.test.mjs` files under `test/`, discovered by node --test). Last doc-asserted count: 67/67.
- Svelte check: `cd webui/native && svelte-kit sync && svelte-check --tsconfig ./tsconfig.json` (npm script `check`; pnpm wrapper previously hit ignored-esbuild-script block — direct binary worked). Last: 0 errors / 0 warnings.
- Isolated production build: copy `webui/native` to a disposable overlay (include catalog/helper files, EXCLUDE `.env`/secrets), run `vite build` there. NEVER write to inherited `webui/native/dist` (dirty, modified 2026-09-28T12:39:02Z — leave untouched).
- Test counts above are doc-asserted from Phase 1 records, NOT re-verified this phase.

## Lane A.3 — migration 011 live state: UNKNOWN (no DB query from this lane)
- File `sql/011_literal_sample_metadata.sql` exists in source (653 bytes, modified 2026-09-28T20:48:13Z). Content verified by Phase 1: T-SQL `ALTER TABLE dbo.AudioRegions` adding nullable SampleType/TempoBpm/MusicalKey + 3 CHECK constraints.
- Applied-state is tracked in `dbo.SchemaMigrations(MigrationName, Sha256, AppliedAt)` per `src/migrate.mjs` (checksum-validated, gap-rejecting).
- READ-ONLY check for a DB-capable lane: `SELECT MigrationName,Sha256 FROM dbo.SchemaMigrations ORDER BY MigrationName;` against Azure SQL — expect 001–010 present (010 sha256 `272a6b34efad4a3c8a212f069bb4f0b8d46d8b3438680a178b31f5845594ca07` per Phase 1); 011 present = applied, absent = not applied.
- `node src/migrate.mjs` (no `--apply`) lists checksums WITHOUT opening a DB connection — safe. NEVER run with `--apply` without explicit owner authorization (writes shared Azure SQL).

## GUID patch — IMPLEMENTED + source-verified; LIVE-SERVED status unverified
- `sameId()` re-verified in source `webui/native/src/lib/workspace/SectionPreviewPanel.svelte` (~L251–255): `toLocaleLowerCase('en-US')` comparison, both args must be strings. Phase 1 confirmed call sites: sourcePlanRevisionId (~L201), sectionDefinitionId/sectionInstanceId (~L202/226/229/379/556–558), songId (~L605).
- Whether Vite :5173 serves THIS checkout (vs a stale build) requires the browser lane: load the UI, confirm the Preview panel no longer falsely reports the same occurrence as different (the false-disable the patch fixes).

## Lane B — browser exercise: NOT STARTED (generic subagent cannot operate a live browser or launch browser tasks)
Delegated to parent via browser-task route. Required exercise, in order:
1. Confirm :5173 serves the patched checkout (GUID patch live, not just in source).
2. Open PreviewSet `040A1E90-8407-593E-836F-C168E9F2AECB`: exercise candidate A/B playback and A/B comparison switching; reload the page and confirm recovery (selection restored, no autoplay).
3. Apply-gate check: confirm the patch fixes the false "different occurrence" disable. Verify stale-revision, hash-mismatch, and cross-Song lineage rejections still hold (negative cases must still disable).
4. If Apply is exercised: use ONLY the unprotected instrumental Preview test Song (Plan revision 3 — resolve its Song ID from records; do NOT conflate with integration fixture revision 6); label any agent-chosen candidate explicitly as a TEST choice, never owner approval; preserve same-Song rules.
5. Do NOT generate new audio. Do NOT resubmit the PreviewSet. Do NOT touch protected Song/proposal.

## What this phase did
- Read Phase 1 checkpoint + 3 lane reports in full; reconciled against live file evidence.
- Verified launchd plists, log tails/mtimes, vite proxy map, package.json scripts, migrate.mjs state-tracking contract, and sameId() in source.
- Wrote this checkpoint. No Song/DB/Azure/Suno writes; no paid jobs; no renderer submissions.

## Still blocked (exact failing operation + minimum action)
1. Process/port liveness (`:5173`, `127.0.0.1:8787`, `:8788`, launchd loaded state): failing operation = no shell/port tooling in this lane. Minimum action = parent shell lane runs `launchctl list | grep serviceroad`, port check, and `GET /control/healthz` (note: bare `/health` 404 on :8787 is normal; UI routes through `/control`).
2. Suite/build reruns: failing operation = no code execution in this lane. Minimum action = parent shell lane runs the four commands in Lane A.2.
3. Migration 011 applied-state: failing operation = no DB access in this lane. Minimum action = parent DB lane runs the read-only `dbo.SchemaMigrations` SELECT above.
4. GUID-patch live verification + Preview Apply exercise: failing operation = no browser in this lane. Minimum action = parent delegates Lane B via browser-task route per steps 1–5.
5. Any new paid GPU/renderer job: blocked on owner's explicit authorization (not given). Reuse completed paid results.
