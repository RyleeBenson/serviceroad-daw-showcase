# Offline production browser verification

This suite drives **real Chromium against the built static production UI** with an isolated, synthetic control API. It cannot establish Azure/SQL/Blob connectivity, provider/GPU readiness, musical correctness, or live deployment acceptance.

Dependencies are pinned by the root pnpm lockfile: Playwright **1.62.1**, with the Chromium revision selected by that exact package. The manual diagnostic workflow runs Node 22.22.0 and pnpm 11.19.0.

As of October 8, 2026, `.github/workflows/browser-diagnostics.yml` runs this
unchanged 13-command suite only on explicit `workflow_dispatch`. It is no longer
a source/deployment gate. The separate workflow fails on a failed assertion or
timeout and retains bounded evidence with the exact source/run/attempt and actual
browser-step outcome. An early failure still leaves later commands unexecuted.
No automatic dispatch or diagnostic retry is authorized by a deployment.
Historical failures remain failures; the recording full-Chromium change and the
downstream production-stages/audio-transform journeys were not executed by run
37719229811, which exhausted its source-job bound after slow apt downloads.
Actual private-site browser acceptance remains a separate required release task.

```sh
pnpm install --frozen-lockfile
pnpm build
pnpm --filter @serviceroad/web exec playwright install --with-deps chromium
pnpm --filter @serviceroad/web test:browser:offline
```

The suite serves `apps/web/dist` on an ephemeral loopback port, mocks `/control`, blocks all external browser requests, and seeds an isolated browser profile with synthetic archive/pending-request data. It never starts the control API, worker, full development stack, Azure CLI, or a paid provider. It covers canonical view switching, unsaved-edit cancellation, saved revision/Undo, uncertain Commit and raw admission acknowledgment recovery, permission interruption, archive preservation, developer gating, and route Back/Forward. It also covers a mounted Arrange catalog refreshing after a synthetic original-byte audio upload, literal-sample create/edit, and deterministic mock Flip generation/Keep, while preserving unsaved tracks, placement, selection, one-step draft Undo, and exact asset/region/candidate lineage. These catalog assertions run while Arrange is hidden, before returning to it, so activation-time refresh cannot mask broken mutation notifications. A rejected region save and a closest-only Flip decision must not claim source changes. No real DSP, source upload, or provider job runs. Unit tests separately cover the grouped importer and polling policy.

`SERVICE_ROAD_BROWSER_OUTPUT` selects evidence output (default `.browser-test-output` in apps/web). The manual diagnostic workflow uploads fixture JSON and screenshots even on test failure, with its own run/attempt-specific artifact name. `completed: false` is not a browser pass. `SERVICE_ROAD_CHROMIUM` optionally selects an existing compatible Chromium; `SERVICE_ROAD_PLAYWRIGHT_MODULE` can identify an already-installed Playwright module in restricted build environments. These overrides are unused in CI.

Optional `SERVICE_ROAD_BROWSER_SERVE_ONLY=1` starts the same offline fixture server for manual verification on an environment that supports local previews. `/__offline/setup` explicitly seeds only synthetic data on its isolated origin. This mode does not run the tests or mark them passed. Stop it with Ctrl+C. Do not expose the fixture server as a real deployment or change network controls to bypass a blocked preview.

## Canonical generated A/B/C component

The main `test:browser:offline` suite now includes this fixture, so the manual diagnostic browser step also checks canonical generated auditions. `pnpm --filter @serviceroad/web test:browser:canonical` runs it independently and exercises the real Svelte canonical-preview panel against an isolated loopback fixture. Native preflight uses the pure production compiler; admission, saved jobs/takes, and feedback are synthetic. It covers explicit selection and conversion-loss acknowledgement, unsupported harmony, lost admission and feedback receipts, reload recovery, stale revision and Song navigation, partial/unknown results, and manual Take handoff. It never starts the cloud-backed API/worker or calls a provider.

`SERVICE_ROAD_BROWSER_VALIDATE_ONLY=1` runs SSR/client fixture compilation only and records `completed: false`; this is not a browser pass. On this October 5 executor, Chromium launch was blocked by its Unix-socket permission boundary, so browser assertions remain unverified here. The independently executed `canonical-preview-state.test.mjs` uses production component functions with explicit reactive flushes to exercise races and recovery without claiming DOM behavior.

## Source-correction navigation

The transcription fixture verifies that an unsaved ABC correction stays dirty when its panel is closed, can be explicitly discarded without changing saved notation, survives a failed save, reports in-flight work, and is cleared after a saved correction. `transcription-navigation.test.mjs` evaluates production parent state and the Song navigation guard: unsaved corrections trigger the existing discard decision, in-flight transcription mutations block navigation, and retired reference identities cannot leave stale busy/dirty state. These script tests use explicit reactive flushes and are not browser evidence. Uploaded originals with unsaved reference selections also participate in the navigation guard; discarding a selection keeps the saved original.

The production-navigation fixture now calls the pure production full-Song projection compiler behind its synthetic preflight route. It checks native Vocal/Ins assignments and the blocked full-score-export path before the existing synthetic Commit/lost-acknowledgment/reopen assertions. `SERVICE_ROAD_BROWSER_VALIDATE_ONLY=1 node test/browser/production-navigation.mjs` runs the fixture contracts without opening a browser or starting cloud services. `commit-navigation-state.test.mjs` separately executes the production async handlers to reject stale preflight/admission/status/result/feedback callbacks after Song changes, including leaving and returning to the same Song.

## Explicit full-Song harmony increment

The optional harmony control selects exact saved chord-symbol event IDs, deliberately omits native chord symbols, or leaves the existing melody-only request format unchanged. `commit-harmony-selection.test.mjs` executes the production settings/recovery functions and API client, covering explicit choice, no automatic COT changes, immutable envelope copies, malformed/stale IDs, cross-Song reset, and exact preflight/Commit payload equality.

The production-browser fixture includes a synthetic unsupported A5 selection that must block; an explicit no-harmony choice that can prepare; and a separate synthetic saved chord correction to Am whose exact source IDs and native symbols must appear in preparation. The final synthetic Commit and reload preserve that explicit canonical choice. `offline-evidence.json` includes `harmonyEvidence` with the pure compiler reports and submitted synthetic ABC. No real audio or model inference is exercised. Locally, only `SERVICE_ROAD_BROWSER_VALIDATE_ONLY=1` fixture contracts were run; actual DOM assertions remain for permitted Chromium CI.

## Source-aware producer evidence

`node test/browser/producer-evidence.mjs` mounts the actual source findings and production choices components with synthetic silence and mocked API responses. It is included in `test:browser:offline`. Source-window identity, uncertainty, capability rejection and saved-request recovery are visible. No private audio or provider calls are used. `node test/producer-evidence-dom.mjs` is a separate happy-DOM test covering verified WAV download/corruption, double clicks, cancellation/late result, paused inference, missing-attempt same-key retry, uppercase SQL IDs and navigation. Happy-DOM and SSR/client compilation do not establish real-browser or musical acceptance. A launch denied with socket EPERM must be reported as blocked, never treated as a screenshot or listening pass.
