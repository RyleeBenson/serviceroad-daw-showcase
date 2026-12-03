# Offline transcription component regression

`../audio-transcription.mjs` SSR-renders and hydrates the actual production AudioTranscription Svelte component and uses its actual fetch client. The parent is an isolated synthetic source/revision fixture. Every transcription endpoint is mocked; external browser requests are blocked. No original user audio, live model, SQL, Blob, or full-product acceptance is established.

From repository root:

```sh
node apps/web/test/browser/audio-transcription.mjs
```

An already-installed compatible Chromium can be selected with `SERVICE_ROAD_CHROMIUM`; the runner does not install one. `SERVICE_ROAD_PLAYWRIGHT_MODULE` supports an existing Playwright module. Evidence and screenshots are written into ignored `apps/web/.browser-test-output` by default (`SERVICE_ROAD_BROWSER_OUTPUT` overrides it).

Scenarios cover selected-source request identity, returned warnings, attach, corrected ABC, explicit confirmation, preservation of original ABC, lost response/reload/recovery without a second start, stale responses after source/Song or revision changes, and execution-unavailable disclosure. They are browser assertions, not live engine qualification.

`SERVICE_ROAD_BROWSER_VALIDATE_ONLY=1` checks SSR and client compilation without launching Chromium. Its evidence intentionally retains `completed:false`.

`SERVICE_ROAD_BROWSER_SERVE_ONLY=1` serves the isolated synthetic fixture and API on an ephemeral loopback port for manual verification through an available browser. This does not execute scripted assertions or mark them passed. Stop with Ctrl+C after inspection. The correction fixture expects `X:1\nM:4/4\nL:1/4\nK:C\nC E G c|` (newlines replacing the literal `\n` sequences). A served fixture is not a production deployment.
