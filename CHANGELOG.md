# Changelog

Newest first. A PR is **live** only after CI, the deploy and Pages have all run (see [Releasing](README.md#releasing)).

## 2026-10-30 / 31

### Planning (step by step)
- **#52 Planning step 2: part list.** Works out which parts a song has (drums, bass, guitar…) and where each comes from, using card assignments first, then your wording, then the genre's usual band. Audio cards get a **"for"** picker (Drums, Bass, Guitar…). `POST /v1/songs/{id}/part-list`.
- **#51 Planning step 1: song map.** Reads tempo, key, meter, sections and chords off the SheetSage2 score with no model call. `GET …/audio-transcriptions/{id}/song-map`. Pantera riff → 151 BPM, D♯m, 4/4, intro 2 + verse 9 bars.
- **#50 Create: transcribe riffs and show planner failures.** Riff, Melody and Groove cards are transcribed, recovered and attached before sending, and the card shows the planner's real error instead of "Planning…" forever. Adds the [step-by-step planning draft](docs/STEPWISE_PLANNING.md) (full song mode vs planning mode).

### Create screen
- **#49** A selected riff region reaches YuE2 as notes instead of being blocked.
- **#48** Audio cards: upload or record, drag a region, choose "use it as".
- **#47** Create panel that always renders. [Product and UI plan](docs/PRODUCT_UI_PLAN.md).

### Deploys
- **#46** Deploy check reads the exact shared GPU lock instead of listing blobs.
- **#45** Deploys no longer need a feature-flag pause. They only wait for in-flight GPU work.
- **#44** The release check trusts CI job conclusions, not GitHub's flaky step lists.

### Rendering restored (first live render since about 20 Oct)
- **#43** Accept engine receipts with `renderer_revision: null`.
- **#42** Keep renders made without a score (`cot: off`).
- **#41** Accept current audio plans (schema v5/v6).
- **#40** Render any Song on the T4 without a per-request cost policy.

## Before 30 October

Earlier work (six-stem guitar selection, reconstruction, continuation, transcription transport, durable jobs) is in `git log` and the dated notes under [docs/](docs/) and [docs/history/](docs/history/operating-guidance-2026-10-28/README.md).
