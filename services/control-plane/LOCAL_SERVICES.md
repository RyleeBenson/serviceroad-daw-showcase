# Local macOS service supervision

The API and worker run as separate per-user `launchd` jobs. The installer writes
two LaunchAgent property lists and deliberately does not load them. Each job
restarts after exit, waits at least ten seconds between launches, and writes
stdout/stderr to `~/Library/Logs/ServiceRoadControlPlane/`. Both processes read
the checkout's `.env` through Node's `--env-file-if-exists` option. No secret is
copied into a plist.

## Install and start

First stop any manually started API/worker and confirm ports 8787 and 8788 are
free. Make the existing environment file private (`chmod 600 .env`), then run:

```sh
./scripts/install-launchd.sh
launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/ca.serviceroad.music-control-api.plist
launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/ca.serviceroad.music-control-worker.plist
./scripts/check-local-services.sh
```

The worker's single-instance lock is retained as a second guard against an
accidental duplicate worker. The installer refuses to write the LaunchAgents
while either port is occupied. Installation alone never starts a service.

## Inspect and stop

```sh
launchctl print gui/$(id -u)/ca.serviceroad.music-control-api
launchctl print gui/$(id -u)/ca.serviceroad.music-control-worker
tail -n 100 ~/Library/Logs/ServiceRoadControlPlane/api.log
tail -n 100 ~/Library/Logs/ServiceRoadControlPlane/worker.error.log
launchctl bootout gui/$(id -u)/ca.serviceroad.music-control-api
launchctl bootout gui/$(id -u)/ca.serviceroad.music-control-worker
```

`/healthz` on the API explicitly reports zero renderer calls; worker `/healthz`
is a process-liveness check. Neither health check contacts the T4 renderer.
Both unauthenticated listeners are restricted at startup to loopback hosts
(`127.0.0.1`, `::1`, or `localhost`). A non-loopback `CONTROL_API_HOST` or
`CONTROL_WORKER_HOST` prevents the process from starting.

The contextual co-producer uses the Microsoft Foundry Responses API with Azure
CLI Entra authentication (`https://ai.azure.com/.default`). It does not use an
API key. Set `CONTROL_COPRODUCER_ENDPOINT` and the confirmed Foundry deployment
name in `CONTROL_COPRODUCER_DEPLOYMENT` before enabling it; both remain blank
by default. The intended catalog model is GPT-6 Luna v2026-09-22, while the
request's `model` field must contain the actual deployment name. The bounded
request timeout defaults to five minutes and can be set between 30 seconds and
15 minutes with `CONTROL_COPRODUCER_TIMEOUT_MS`; output is capped at 8,192
tokens. Responses are not stored by Foundry (`store: false`); only validated
user-facing proposal fields, disposition, and returned token counts are stored
locally.
Context chips accept `song`, `plan_revision`, `section_definition`,
`section_instance`, `take`, `preview_set`, `preview_candidate`, `audio_asset`,
`audio_region`, `inspiration`, and `flip_candidate`. Each database-backed ID is
resolved against the route Song; an inspiration must identify a region marked
with inspiration intent. Preview and audio context is bounded metadata only;
the co-producer does not receive waveform or binary asset contents.
Before a Foundry request, the provider recursively removes lyric text, ABC,
compiled requests, and prompts from the Plan and resolved context. Preview
candidate context contains only stable IDs, slot/status, and brief duration
metadata. Plan mutations use a strict operation union: scalar field update,
server-ID occurrence addition, occurrence reorder, reference-only Preview
direction, or reference-only Inspiration attachment. `lyricsState` is the only
lyric operation. Hard-locked definitions cannot be edited; treatment changes
and additions to locked sections require `preserveMelody: true`. Preview
candidates and Inspiration regions are rechecked for Song ownership/readiness
when a Plan revision is appended.
The compiler also checks generated text locally against stored lyrics after
the provider response: it rejects an exact normalized lyric line of 5–7 words
or any exact 8-word contiguous sequence from a lyric line. It refuses to
compile if stored lyrics exceed 1 MiB total or generated text exceeds 128 KiB.
This bounds verbatim reuse checks; it does not detect paraphrases or shorter
overlaps. Matched lyric text is never included in the error or logs.
