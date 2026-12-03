# Native-control qualification checkpoint — Service Road, 2026-09-29 (~12:06 MDT)

Lane: device file-IO + computer-control diagnostics on Rylee's MacBook Air. No shell execution,
no tunnel, no ttyd, no browser-task, no DB connection, no mutation of protected material.
Per the 2026-09-29 recovery addendum: no new infrastructure created; no Automation toggles
requested; no bypass attempts.

## 1. Native execution qualification result: NOT QUALIFIED (evidence-backed)

### Device identity and session state (live, this session)
- Device: `688056a8-379e-f563-57a2-4f06609433cb` (Rylee's MacBook Air), connection_state=online,
  platform=macos, family=Mac16,12.
- Granted permissions (from live device.describe): accessibility, filesystem_read,
  filesystem_write, full_disk_access, screen_recording. No automation entry; no shell entry.
- Command catalog: 56 commands covering files.*, notes, mail, imessage, calendar, reminders,
  contacts, camera, screen, connection.*, computer.control/observe/session. There is NO shell
  or program runner in the catalog. Mac-app docs state: "The Mac has no shell or program runner."
- computer.session cc-8 started 12:03 MDT (user_can_see_preview=false — owner cannot see the
  preview/Stop UI); later actions rotated session ids cc-9, cc-10, cc-11, cc-12. Session ended
  cleanly at end of diagnostics.

### Command-execution route: DENIED by Muse's own policy
- Exact operation: `device.invoke` command=`computer.control`, params action=`open_app`,
  app=`Terminal`, on device 688056a8-379e-f563-57a2-4f06609433cb, session cc-8,
  at 2026-09-29 12:03:28 MDT.
- Raw error: `app_blocked: 'Terminal' is on the blocked-apps list and can't be opened.
  Action ID: 47AAFC40-8CD5-4E86-B8F9-4E9459F2993D. No retained evidence.`
- Classification (addendum §3): category (3) — Muse's own application/action policy.
  The error string itself names Muse's blocked-apps list. It does NOT name macOS
  Accessibility, Automation, or TCC. No Automation prompt has ever appeared in any window;
  user_can_see_preview=false, so the owner could not approve one anyway. Earlier Automation
  theory (tccutil etc.) is unsupported and was not repeated.
- No agent-invokable permission-request or recovery command for Terminal exists in the
  56-command catalog. The only documented owner surface is Muse Settings → Computer use
  (https://agent.meta.ai/?settings_tab=computer-use); its contents are not visible from the
  agent side, and whether it covers the blocked-apps list is unverified. No toggle was requested.

### Browser/UI route: PARTIALLY observable, input DENIED — does not qualify for UI exercise
- `list_windows` 12:03 MDT: 5 windows — 3× Finder, 1× Safari (window 12103,
  "Personal — Service Road Compute Ltd."), 1× System Settings ("Remote Desktop"). No Terminal
  window visible (does not prove Terminal has no running process).
- `open_app Finder` + observe: WORKS (12:03:34 and 12:05:36 MDT, actions 7E68CDEA / 0690F3F8).
  Full accessibility observation returned. This is the one permitted real action with matching
  observed result on the correct Mac.
- `open_app Safari` (no window_id) + observe: initially WORKED — window 12103, serviceroad.ca
  page, 14 controls observed (12:04:24 MDT, action C58BF2E6). `activate Safari window_id=12103`
  returned ok:true with a target binding, but the follow-up `computer.observe` failed with
  `observation_unavailable` (binding did not hold).
- Foreground input attempt: click on Safari address bar (element 10, observation E270F234)
  dispatched but effect unverifiable — raw error: "A foreground action was attempted before this
  request failed: This app or browser page is blocked or cannot be verified; Muse can't view or
  control it. For allowed websites, use `computer.control` and `screen.snap` with the user's
  installed browser." (action A8F3B704, ~12:05 MDT, window 12103).
- After that attempt, even `computer.observe` on Safari fails: `app_blocked: Screenshot blocked:
  the current app or browser page is blocked or cannot be verified. Use the guarded browser tool
  for websites.`
- Net: Safari input is denied and observation is now denied for that page. The local UI at
  http://127.0.0.1:5173/ cannot be driven through the supported connection. The managed
  live-browser route cannot substitute (its localhost is the cloud VM, not the Mac).

### Consequence for the mission
- Suites/builds reruns, `node src/migrate.mjs` (even dry-run), DB reads, API/CLI-driven v2
  edit → proposal → Apply → revision → reopen → reversal, renders, and exports have NO
  supported execution route on this connection. File-IO and Finder-window observation work;
  everything requiring command execution or browser input does not.
- No workaround was created (no tunnel, no ttyd restart, no keystroke/AppleScript/Spotlight
  bypass, no routing around via another app). The computer.control docs explicitly forbid
  bypassing denied access through UI or shell.

## 2. File inspection (permitted, read-only except this file)
- docs/continuation-2026-09-29/: CHECKPOINT_2026-09-29.md, CHECKPOINT_PHASE2_2026-09-29.md,
  REQUIREMENTS_RECONSTRUCTION_2026-09-29.md, RENDERER_FULLSONG_ROUTE_2026-09-29.md,
  TIMELINE_SAMPLE_STEM_INVENTORY_2026-09-29.md all present — three unfinished investigations
  remain recovered; not re-generated.
- sql/011_literal_sample_metadata.sql (653 bytes, 2026-09-28T20:48:13Z): content re-verified —
  T-SQL ALTER TABLE dbo.AudioRegions adding nullable SampleType/TempoBpm/MusicalKey + 3 CHECK
  constraints. Applied-state remains UNKNOWN from this lane (needs DB read; migration 011
  reported unapplied; --apply NOT authorized and not run).
- src/migrate.mjs contract read: dry run (`node src/migrate.mjs`, no --apply) opens NO DB
  connection and lists per-file sha256; --apply uses serializable transactions + applock,
  gap-rejecting, checksum-validating, writes dbo.SchemaMigrations. Neither can run here.
- src/ tree intact (49 files incl. migrate.mjs, api.mjs, preview.mjs, composition-edit-operations.mjs).
  node_modules mtime 2026-09-29T17:08:21Z (pnpm install repair). work/ contains only
  stem-qualification/. No PreviewSet resubmission; Azure ingress untouched; no paid jobs started.

## 3. Protected identifiers (untouched)
- Song `Exposed Minor` `85BEE9CC-D5B5-4165-93DA-394C6B3849AD` (Plan revision 4)
- Proposal `DA19E8C8-4F9E-4F05-9B8A-2C122DFC7B0B` (remains proposed)
- Test fixture Song `SR Integration Test — Fresh Ambient Sketch` `5E77FC94-0FD8-4C1E-90F3-4EE00BC62A3C` (Plan revision 6)
- PreviewSet `040A1E90-8407-593E-836F-C168E9F2AECB` (not resubmitted, no decision applied)

## 4. Active/completed jobs
- No active subagents (all prior mission/browser agents: done). No stale computer sessions
  (cc-8..cc-12 ended). cron `brain-rot-engine-hourly` enabled and healthy (unrelated to mission).
- Last successful native operation: `computer.control open_app Finder` + observation,
  2026-09-29 12:05:36 MDT (action 0690F3F8-CDDF-4B7F-8233-ED3B98A602F0).

## 5. Unresolved failures
1. Terminal control: `app_blocked` (Muse policy). 2. Safari page input/observation: blocked/
   unverifiable (Muse policy). 3. Migration 011 applied-state: unverifiable without DB.
   4. Canonical-v2 live acceptance (edit/reopen/reversal), Preview playback/reload exercise,
   full-song render qualification, save/reopen/export: all blocked on (1)/(2).

## 6. Precise next step
Owner/vendor action required — exactly one, stated once: the Terminal and browser-page denials
come from Muse's own application policy (blocked-apps list / page verification), not from macOS
permissions the owner can toggle and not from anything an agent command can request. The minimum
path is a vendor-side change to that policy, or an owner-side change in Muse's computer-use
access settings if that surface covers these lists (unverified from here). Until a command or
UI-input route exists, continue only file-IO work (docs, drafts, receipts); do not claim live
acceptance progress from installs or reads.
