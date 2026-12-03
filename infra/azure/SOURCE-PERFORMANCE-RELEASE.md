# Source-backed exact performance release contract

This route uses a Song's generated or provided recording as instrument material,
then plays independently authored canonical events through the existing native
sampler. The default image installs the pinned engine and no stock sample pack.
The separately named `Dockerfile.legacy-instrument-assets` retains the historical
opt-in bundle build. The default Dockerfile contains no stock-download stage.

## Runtime and cost boundary

- Exactly the existing `control-api` and `control-worker` containers, each 1 CPU /
  2 GiB. No third sampled-worker container, replica, volume, credential or model.
- `CONTROL_PERFORMANCE_DISPATCH_ENABLED=true` requires the existing reviewed
  gates. Desired configuration explicitly sets
  `CONTROL_PERFORMANCE_WORKER_MODE=supervised_single_flight_v1`.
- The control worker supervises one child. The existing global sampled SQL lease
  serializes performances. A shared kernel-lock subprocess guard additionally
  serializes heavy local audio within each container; `util-linux` is installed.
- Source native jobs carry immutable hard ceilings: 512 MiB address space, 120
  CPU seconds, 300 seconds of output and at most two isolated sampler lanes.
  Actual usage is recorded. These limits are not an advance promise that every
  sample or score will succeed. Existing sampler voice-capacity detection remains
  fail-closed; musical/source constraints may reject a smaller request.

## Preparation and immutable evidence

1. `prepareSourceSampleProfile` resolves the actual same-Song source Asset and
   selected frame range, retains a bounded sample, analysis and source profile.
2. `qualifySourceSoundProfile` is an explicit live preparation action. It plays a
   short, server-authored audition of the actual sample with the actual generated
   SFZ. It measures native execution and independently verifies WAV hash/frames.
   It persists audition and qualification Assets linked to the same Song.
   Original sample frames/rate remain unchanged; the common Song output rate is
   independently pinned and measured through native sample-rate conversion.
   Only that measured output rate becomes assignable. Natural source durations
   are converted to output frames with an explicit ceiling.
3. A deterministic create-only intent/index retains exact source, owner-request
   authority, engine/compiler/adapter, resource and output identities. No pass is
   inferred from image construction, transcription or a stock instrument.
4. `resolveSourceSamplePerformanceProfile` only reads retained qualification. Its
   `source_admitted` state is distinct from a stock instrument's `passed` state.
   The profile hash binds the source definition and actual qualification receipt.
5. The saved composition/material binding supplies part and profile identities.
   `preparePartPerformance` rejects unsupported notes/hits, no-loop sustains,
   rates, isolated lanes or output length. The immutable job contains its exact
   command schedule, source profile snapshot, sample manifest and resource limits.
6. A restarted worker rehydrates the exact source Assets and runtime. It compares
   every immutable path/hash before executing the already queued request.
   Finished/failed recording recovery consumes receipts and never rerenders.

Source pitch/isolation estimates are heuristic. Source timbre realism, artist
acceptance and acoustic attack alignment remain explicitly unreviewed. Command
frame scheduling is not a claim of perceived attack alignment. A mixed phrase
cannot be relabeled as a monophonic multisample instrument; this initial route
has no invented sustain loops and no automatic reconstruction after performance.

## Unknown outcomes and ordinary retries

The source audition preserves local work and durable checkpoints after failure.
`recoverSourceSoundQualification` validates a retained qualification Asset and
repairs its final index without native execution. An explicit
`retryStoppedAttempt:true` call may proceed only when the preceding immutable
terminal record proves the native process emitted `close` and independent output
inspection found no exact valid WAV. Attempts retain their predecessor evidence;
there are at most three additional attempts per exact source/runtime identity.
A finite five-minute intent window reports in-progress observation without
renewal or replay. A read-only recovery inspector checks the immutable attempt
chain and returns only a verified receipt or stopped/no-valid-output proof.
A timeout, missing receipt or restarted coordinator alone does not prove the old
process stopped. A hard crash without a terminal record needs actual process/
container reconciliation before retry; do not fabricate the stopped proof.

## Rollout/readback

The CPU workflow uses the existing dependency-aware `build_cpu.py` prepare/build/
record path with its pinned Buildx/BuildKit versions and trusted-main GHA-v2 layer
cache. The source-only owned-image overlay is ineligible for this change because
the Dockerfile, tools and generated-catalog inputs changed. Its strict delta guard
remains unchanged. Valid unchanged native compiler layers may be reused by the
content-addressed build cache; cache hits and successful exports are not assumed.
The engine-only and stem metadata builders are explicit hashed manifest inputs,
and the complete control-plane build-context tree remains pinned. The existing
20-minute job, upload caps and exact-built-image promotion contract remain intact.
Registry/base-image resolution is still required and can fail on authentication,
rate limits or network access. No replacement stock pack, stale catalog overlay,
automatic extra build or unmeasured qualification is used to bypass such failure.

Preserve the existing old-revision drain/stop guard in `verify-control-update.py`.
It intentionally rejects enabled old workers and is not a desired-state blocker.
`render-control-app.py` and `verify-control-app.py` require the two-container
layout and explicit supervised mode. The ARM receipt reports configuration, not
musical or native-runtime acceptance.

After the reviewed deployment, authenticated `GET /v1/performers` reports the
observed loopback child `workerId`, readiness, mode and exact engine pins. The
state `configured_source_audition_required` means packaging and child identity
match; each actual source still needs its retained audition receipt. A complete
functional check also needs a real same-Song prepared source, saved authored
material, immutable queued job, completed audio/receipt, and listening acceptance.
No such execution is performed by packaging or syntax parsing.

The older sampled-allocation instructions describing a third container and stock
bundle are historical; they do not apply to this source-backed route.
