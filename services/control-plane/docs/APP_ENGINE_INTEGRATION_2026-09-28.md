# Service Road app and music-engine integration

Review boundary: 2026-09-28. Normal UI: `http://127.0.0.1:5173/`.

## Capability record

| Journey | State | Evidence and limit |
|---|---|---|
| Describe and create | Working in the normal UI | A new Song was created from its own brief and received an eight-bar Luna draft. |
| Plan and develop | Working for the exercised path | The draft is saved as composition data in the versioned Plan. A scoped bass-rhythm change was proposed and applied. Other edit types below have narrower evidence. |
| Add a reference or sample | Partial | The normal workspace exposes its inspiration/audio area. A linked source is not proof of waveform conditioning; ingestion and conditioning were not verified here. |
| Generate and compare alternatives | Partial | Composition suggestions can be compared as browser note sketches. The normal Song Commit view now offers an explicit composition-to-YuE2 projection and report. The exact current projection passed preflight; it has not yet produced a rendered Preview or audio-generation A/B flow. |
| Select something to change | Working for section, phrase, and supported part targets | The target is visible in the workspace and frozen with the proposal. A selection change during a pending request did not retarget it. |
| Preserve what should remain | Partial | The accepted rhythm edit changed only its declared bars and retained the remaining composition. Broader locks and repeated-section occurrence behavior were not fully exercised. |
| Apply and Undo | Working in the exercised path | Apply created an immutable Plan revision; Undo restored the prior musical content in a new revision. A stale Apply returned 409 and did not change the Plan. |
| Return to the project | Working | Reopening the fresh Song through the normal picker recovered the saved revision 4 and composition. |
| Export useful audio | Partial | An existing saved Take played in the normal workspace. The WAV link was opened, but arrival in the local Downloads folder was not confirmed. |

## Integration evidence

- Existing Song `Exposed Minor` loaded from the live database at revision 4. Its existing `DA19E8C8-4F9E-4F05-9B8A-2C122DFC7B0B` proposal remained proposed and unapplied. The 11-note `Picked Passage`, bars 17–28, compared and played in both directions in the browser's symbolic note-sketch player. This is not rendered audio or musical approval.
- The same Song's 128-bar plan is 5,159 semantic frames at 25 fps (206.36 seconds). Preflight showed a 2,048-frame UI allowance (81.92 seconds), marked the composition blocked, and stated it was not sent to a render request.
- Fresh engineering Song `SR Integration Test — Fresh Ambient Sketch` (`5E77FC94-0FD8-4C1E-90F3-4EE00BC62A3C`) was created through New Song, without database seeding. Its eight-bar, 56 BPM draft was saved. A `change_composition_rhythm` proposal changed the piano bass pulse only in Open Light bars 5–6; Apply saved revision 3. Normal Undo saved revision 4, and reopening the Song recovered revision 4.
- On September 28, 2026, the normal workspace's Create audio path opened that same Song and Plan revision 4 in the existing Commit view. It did not create a second Song or workspace. The composition projection was explicitly selected in browser-local pending settings; the saved Plan was not edited. Read-only preflight reported Ready for the exact 345-byte rehearsal ABC (SHA-256 `ea44efd7483459ac536608c575ba7eb7cf3fecb2d65c026fdfb10a44b15f3d64`), an eight-bar 34.29-second sketch (858 semantic frames at 25 fps), a 971/1,000-character style, and a 2,048-frame request maximum. No Commit, Generation, Job, or Take was created; the renderer was not called.
- A selected piano-upper phrase proposal was superseded by the preceding Apply. Its stale Apply was rejected with `stale_plan_revision` and did not mutate the Plan. A previous harmony/voicing attempt was rejected by validation because the output did not satisfy the requested chord change; no successful harmony or voicing edit is claimed.
- Legacy score-less compositions can audition an exact saved-section range when its tie boundaries are safe. An arbitrary phrase range is withheld if one comparison side has no score grid; that behavior is safe but remains a coverage gap.
- Reusable operations now include composition drafting, phrase replacement, bounded rhythm changes, instrument-role phrase replacement, harmony changes, and voicing changes. The valid rhythm change is the only non-draft edit among these verified as successfully applied in this increment. Harmony/voicing playback is explicitly labeled as an unchanged note sketch because those metadata changes are not sonified.
- Existing Take `Main take` played from the Durable Workstation. Its stored WAV metadata reports 81,918.667 ms, 48 kHz stereo, and 15,728,428 bytes. The browser playback confirms a saved Take is reachable; it does not verify successful local file export.

## Renderer boundary

- The style-text ceiling of 1,000 UTF-16 units is Service Road policy, not a demonstrated YuE2 model limit.
- For the inspected plan, 5,159 planned frames exceed the UI limit of 2,048 frames. The API allowance is 32,768 frames; the upstream v0.8.1 fallback is 9,000 frames. These limits do not qualify a long-form render or prove audio completion.
- The short-composition projection sends the unchanged two-voice rehearsal ABC plus compact role and chord-symbol guidance. It records motifs and placements in the projection report/Commit manifest, and labels exact voicings and role-to-voice mapping as unsupported. This qualifies the request shape, not YuE2's adherence to it.
- The composition contains eight musical roles; the current YuE2 candidate represents two monophonic conditioning lines plus chord labels. Exact voicings, independent entrances, bends/slides, cymbal choke, dynamics, separated bass/drums, and arrangement mix are not fully represented. Runtime completion, stop behavior, ending completeness, and transport remain unqualified.
- No renderer request, T4/GPU work, or infrastructure change occurred in this increment. Browser preflight and source-level capability evidence are not a render result.
- The renderer is the already provisioned Azure Container Apps T4 app, with one-replica maximum; its active healthy revision was at zero replicas during this inspection. No Cloudflare renderer route is configured or needed for this Azure path. No new hardware or service was provisioned.

## Code and next increment

Files changed since the integration checkpoints include control-plane `openapi.yaml`; `src/api.mjs`, `src/commit-api.mjs`, `src/commit.mjs`, `src/composition-edit-operations.mjs`, `src/composition-projection.mjs`, `src/composition-proposal-integrity.mjs`, `src/composition-score.mjs`, `src/composition.mjs`, `src/coproducer.mjs`, `src/coproducer-repository.mjs`, `src/domain.mjs`, `src/preview.mjs`, `src/preview-repository.mjs`, `src/renderer-snapshot.mjs`, `src/repository.mjs`, `src/song-plan-repository.mjs`, `src/sql.mjs`, and `src/worker.mjs`; and tests `test/commit.test.mjs`, `test/composition-edit-operations.test.mjs`, `test/composition.test.mjs`, `test/domain.test.mjs`, `test/generation-result-envelope.test.mjs`, `test/preview.test.mjs`, and `test/renderer-snapshot.test.mjs`. The UI changes are `webui/native/src/lib/control-api.ts`; workspace `CommitPanel.svelte`, `CompositionSketch.svelte`, `ConversationPassagePlayer.svelte`, `HumanSongSurface.svelte`, `SectionPreviewPanel.svelte`, and `SongWorkspace.svelte`; routes `webui/native/src/routes/+page.svelte`, `Arena.svelte`, `LegacyStudio.svelte`, and `durable/+page.svelte`. This list is relative to the archived checkpoints; unrelated inherited changes remain preserved.

No database migration was applied; edits use the existing versioned Plan JSON. Preserve inherited working-tree changes and the checkpoint archives made for this increment.

Smallest next audio increment: qualify one short, bounded renderer request whose score representation and semantic duration fit the verified synchronous transport. Add truthful job/audio-returned/truncation/completion evidence for that path, keep long-form requests blocked, then perform one separately authorized bounded render and review its returned audio. Do not infer musical completion from a valid WAV.

## Continuation update — 2026-09-28

The prior no-Commit status above is superseded for the eight-bar fixture: Safari’s normal Song workspace submitted Commit `44C64F5E-8E68-4D03-94AE-511B9178B18C` for Song `5E77FC94-0FD8-4C1E-90F3-4EE00BC62A3C`, revision 4. The retained Generation `20986E51-B396-43FE-9ACB-2F3333B63345` and Job `DBBA7CE1-F374-4F9D-827E-99772F33AB2F` ended `failed` with `renderer_not_ready`; the worker surfaced `Renderer /health returned invalid JSON (HTTP 403)`. No Take was created, no retry was sent, and the test Song remains at revision 4.

The local worker directly calls the external Azure T4 Container App. Its only ingress rule is currently `129.222.137.93/32`; this Mac’s live IPv4 egress read is `170.203.218.97`. Azure did not provide a retained deny event that identifies the exact request source, so the allowlist mismatch is a strong hypothesis, not proven caller attribution. IPv6 and dynamic egress remain relevant. No Azure or Cloudflare configuration changed.

The existing Arrange panel is now reachable via **Arrange** in the normal human Song surface, retaining the Song identity and mounted draft when toggling back to the Song. Browser inspection showed zero saved audio sources for this fixture. Consequently there is still no browser-proven Take placement, saved arrangement revision, reopened arrangement, arrangement export, or received/downloaded WAV. API tests pass 230/230, native UI tests pass 24/24, and Svelte checking reports 0 errors / 0 warnings.
