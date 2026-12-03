# Service Road — Phase A implementation

## Finish line

A reviewed Song plan produces a complete editable composition. Supplied sources remain exact. The composition reaches the current music only through the existing proposal and Apply flow. Closing, reopening, interruption, and deliberate continuation preserve completed work.

Phase A closes only after all 80 catalog cases, deterministic failure checks, and the normal creation journey pass. UI, UX, and whole-product work follow afterward.

## Execution units

1. Preserve the inherited working files and confirm the served checkouts and migration registry.
2. Preserve immutable reference originals, hashes, ranges, roles, and provenance; import exact symbolic material and retain uncertain analysis for review.
3. Save complete musical plans and bind approval to the exact revision, content, and reference set.
4. Support independent polyphonic and percussion parts with exact rational timing while retaining existing document versions.
5. Compose recoverable sections against one approved plan and vocabulary, validate the whole, and offer a complete proposal.
6. Exercise intake, review, composition, Apply, Undo, reopen, and development in the ordinary workspace on isolated engineering Songs.

## Current implementation

- Additive migrations 012–014 provide references, reviews, runs, immutable provider attempt events, and an explicit engineering Song registry.
- Reference intake preserves original audio, MIDI, ABC, score images/PDFs, lyrics, and notes. Audio ranges are pinned to original decoded bounds. Confirmed score readings retain their source locations.
- Plan approval checks completeness, exact source relationships, lyric placement, timing, and the current immutable reference set.
- Composition v3 represents rational event timing, independent voices, harmony, percussion, rests, ties, tuplets, swing, and tempo/meter maps. Editing, audition, MIDI, source locks, proposal Apply, and revision persistence consume it.
- The composer uses GPT-6 Luna at max effort. Strict section response schemas bind the approved identities and part kinds. Completed sections and append-only provider evidence survive deliberate recovery; failed or partial work cannot become the current musical source.
- The normal workspace exposes reference intake, complete Plan review, explicit approval, Compose, progress, Stop, continuation, and composition review.
- Provider calls request streamed Responses output; only the complete terminal response supplies a candidate. Interrupted streams preserve bounded diagnostic evidence and never trigger an automatic retry. Historical non-streamed receipts keep their original request hashes.
- Catalog plan and composition reviews save exact request intents and raw provider responses before interpretation. Case ownership prevents duplicate workers; completed responses are reused, and unknown outcomes need explicit bounded continuation. Published-result recovery rechecks both objective results and the retained independent review.
- Planning requests retain exact inputs and full candidate responses. A newer planning request supersedes older candidates; recovery requires explicit acknowledgment and rejects changed references or revisions.

## Evidence and outstanding qualification

As of 2026-09-30, the control-plane regression suite passes **628/628** checks. Native type checking passes with no errors or warnings. These checks are separate from the 80 generated musical cases.

The percussion-only stress case and first Jazz case are qualified: their objective checks, independent GPT-6 Luna max symbolic musical reviews, Apply, and exact reopen all passed. The percussion composition has 1,223 events and hash `d503d1253e312129307ba52e6ad7a793a0140f25cfedeba469154e614d2b9672`, revision `2453B926-3DED-4540-B01B-4A6B83F7C00C`. The Jazz composition hash is `9ac05ad3f39eebee190e5e4224ef38c6bdb108467dea0cdf5c8d587091315688`, revision `4560E950-0AF6-48C9-8C7B-5A14F6395A97`. **3/80 catalog cases are qualified.** The first Pop case passed after one mapping-only Luna correction to the retained independent review; its 2,222-event composition remained exact through Apply and reopen (`e8282706771f0b802cff6073e13eb6709a32c242b8f6c4336fadc674cd099f43`). The streamed mapping completed with HTTP 200, 44 SSE events, and a full terminal response. Catalog recovery is continuing on fresh stream-enabled code after the earlier connection failures; all completed sections and evidence were preserved. The second Pop run’s retained chorus retry completed in 157.927 seconds with 549 SSE events and a full terminal response; its saved intro and verse were reused. The ordinary two-section creation journey has completed composition, review, Apply, edit, exact Undo, close/reopen, and MIDI export.

The first three catalog arrangements have all their sections saved. Whole-score validation exposed motif relation, motif membership, and boundary-reference omissions. These checks now run before a section is attached. Recovery preserves the original notes and receipts: exact boundary pointers are compiled from authored event positions, and bounded Luna metadata repairs can add missing motif receipts or correct disputed relations. Persisted attempt counts survive restart and cannot reset the repair limit.

Complete-score review can use verified occurrence patterns or exact event tables, whichever is smaller. Both representations must reconstruct the saved musical content exactly; event tables preserve original ordering, rational positions, pitches, chords, hits, ties, tuplets, and tags. The percussion measurement reduced 1,223 event records from 279,928 to 87,898 bytes without changing their hash. This measurement is not a catalog qualification.

Evidence lives under `work/phase-a/`; the versioned catalog and its objective criteria live in `test/fixtures/phase-a-catalog-v1.mjs`. `scripts/run-phase-a-catalog.mjs` retains each case's plan review, exact generated score, objective checks, independent musical review, revision identity, and recovery evidence.

The normal workspace has already demonstrated rejection of an invalid timing edit, saving a valid edit, exact Undo, close/reopen, and MIDI export on an isolated persisted engineering composition. An independent Luna max agent inspected the saved new-Song score against its full brief and found no missing requirement. The new-Song journey reused its retained ending after a validator correction without another provider attempt. Its MIDI preserves the complete 32-second duration, including the final silent beat. Audition startup, stopping, replay, and natural completion passed in the ordinary workspace; asynchronous startup is invalidated safely on navigation and revision changes.

A separate normal-workspace intake journey saved supplied Unicode lyrics with their exact whitespace, imported original ABC and MIDI files, confirmed the engineering references, and closed/reopened the Song. All three original hashes and file bytes remained exact; MIDI symbolic events matched the deterministic import.

Real Song approvals and musical decisions remain owner decisions. Engineering approvals are marked in the explicit registry and saved review records.

The first Pop case also passed an explicit simulated interruption after Apply. Recovery recomputed objective checks, validated the retained raw review and mapping proof, and returned the same published revision and composition without a provider call (`work/phase-a/pop-1-after-apply-recovery-proof.json`).

The three qualified cases were independently compared with their current SQL revisions and retained provider evidence. Jazz and percussion had older derived review envelopes; their two missing objective-report hash fields were rebuilt from the exact retained original responses with zero provider calls. All other review fields and raw provider evidence remained exact (`work/phase-a/historical-review-envelope-upgrade-proof.json`).

The second Pop recovery retains its saved prefix and completed streamed responses, but its instrumental-break candidate currently fails a same-voice overlap check. Its sequential piano and guitar motif statements had eight authored onset errors. The ordinary workspace now supports exact failed-section editing, a server-validated before/after proposal, explicit Keep or Dismiss, durable reopening, and continuation. On this engineering Song, the eight onset-only corrections were saved, reopened pending, kept, reopened again, and reused by Continue; six of nine sections are now saved. Failed raw responses and the five earlier sections remain retained. Metal recovery reused its retained transition with audited voice-declaration ordering and no new transition request; all note events remain unchanged. Its final coda has separately authored pattern-offset overlaps undergoing review. The disjoint remaining 75-case sweep continues. The first Rock plan was independently rejected for an ending contradiction; a new engineering revision changes only three intent fields to define a closing riff variation, a one-beat A-major accent, and a full final beat of silence. The original rejection remains saved and the new revision passed independent Plan review. Its first section is saved; the following verse now requires investigation of duplicate event IDs.

## Reviewed failed-section recovery

Corrections are pinned to the completed GPT-6 Luna max receipt, resolved model, exact approved Plan and reference set, and full saved section prefix. The server retains the raw failed output, derives and saves the complete diff, and rejects malformed editor material, stale pins, changed evidence, or pending decisions. Keep and Dismiss are explicit append-only decisions. Continue revalidates a kept unit, checkpoints its attachment, and requests only later missing sections. Completed corrections never bypass whole-arrangement validation or the existing composition proposal and Apply flow. Crash/restart tests preserve both original failed attempts and resume without a third request for the corrected section.

Shared occurrence instructions now state exact cumulative motif timing and the existing absolute occurrence-local pattern arithmetic. They also distinguish direct event IDs from per-pattern template IDs. No schema or expansion semantics changed. Focused arithmetic and captured-request tests passed; an independent Luna max review checked the wording against the actual expander and polyphony rules.

The event-identity compiler preserves every authored event and renames only later unreferenced ID collisions, with exact before/after hashes and an occurrence/attempt audit. Duplicate entry identities and duplicate identities referenced by music or the Plan are rejected. Independent review and focused tests passed. Rock1 reused its 319-event Verse 1 from receipt `b4e81a59-5ccd-4ebd-8702-ce77c9c8d090` without another verse request, recording two ID-only renames; its saved Intro is unchanged.

The doom-metal case completed objective checks, independent musical review, Apply, and reopen with hash `9ae49ee143849558c701036d8b552751df52c7539e9b1b449ece8b5496e630f6` and revision `649A5F31-4255-45CD-A893-3D1D1D75D6FA`. Its catalog manifest reports a pass, but an additional audit is checking the reviewer-noted crash-cymbal entrance difference against the exact approved Plan before treating all approved decisions as satisfied.


## Approved Plan-to-score conformance (2026-09-29)

The composer now runs a content-bound whole-score review before proposing a completed composition. Requirements are derived from the exact approved Plan paths: part roles, occurrence harmonic intent, outgoing transitions or final-tail intent, motif descriptions and assigned occurrences, and ending. Review evidence pins the full approved document, complete score, exact structured Responses request, GPT-6 Luna max completion, and retained output text. The reviewer cites saved event IDs; passing transitions and endings need written boundary evidence. Percussion, intentional rests, and non-tonal material remain valid evidence when the Plan calls for them.

New runs require this review. Proposal publication and Apply each independently reconstruct and verify the SQL completion receipt. A negative assessment retains all sections and the complete score for deliberate correction. A changed score has a different review stage. Catalog qualification retains and revalidates the composer's independent whole-score review instead of dispatching the same review twice; historical compositions receive their missing content-bound review. Broad style-review receipts remain unchanged and cannot substitute for these local musical commitments.

Focused checks exercise negative-review recovery without repeated requests, changed-score rejection, genuine and altered SQL review receipts at publication and Apply, and a percussion-only intentional silent bar. The native failed-section editor now supports adding independent voices, exact timed notes/chords/percussion/rests, changing event kind, protected-ID-aware deletion, exact rest splitting, and visible added/removed event differences. The normal Plan review passes the approved parts and occurrence duration into that editor.

An observed concurrent SQL deadlock is retried only for SQL Server error 1205 (the transaction was rolled back), at most twice; other database failures are retained. Provider admission failures now retain explicit not-dispatched evidence and do not consume a musical repair attempt. This is not applied retroactively to historical timeouts that lacked dispatch evidence.

Completion remains the full 80-case catalog, deterministic failure/recovery checks, and normal-app creation/development acceptance. Existing broad review passes are awaiting the new exact-Plan conformance review where no such receipt existed.

## Deliberate interrupted-section continuation (2026-09-30)

The normal workspace now distinguishes a verified no-dispatch admission failure from the older output-free timeout whose dispatch outcome cannot be proved. The latter requires a separate acknowledgement bound to the exact stopped run state, current approved Plan/reference pins, unchanged saved prefix, and authenticated start/failure receipts. The decision is appended before the run is claimed. It does not change the historical failed attempt or assert that the composer received no request.

The composer authenticates that decision again before changing run state. A one-use, hashed attachment binds it to the new retry attempt before dispatch. The original possible request still counts toward the two-attempt limit. Startup authentication failure returns the owned run to review; a lost lease cannot overwrite newer work. Engineering fixture decisions are labeled from the registered Song identity.

The unit request also carries mechanically derived current-section requirements, incoming transition, musical roles, and assigned ideas beside the full approved Plan. It explicitly checks actual register, harmony, rhythm, entry, cutoff, silence, and source preservation. Saved completed responses are still reused from their original receipts.

Integrated control regression: 689/689 checks passed in `work/phase-a-interruption-prompt-full-regression.log`; native check reported zero errors and zero warnings. Live interrupted-Song eligibility was checked read-only against its original seven-section state and exact local receipts. Browser continuation is a separate acceptance step.

Independent whole-score reviews have identified specific musical misses in historical engineering compositions and a contradictory opening/bass instruction in one approved Plan. Those scores and provider histories remain retained. They are not counted as qualified merely because their form and persistence checks passed.

### Native interruption continuation and saved-score continuation (2026-09-30)

The Pop 2 engineering Song resumed its unknown-outcome final-chorus section through the normal workspace. The saved decision survived a connection interruption before the run claim; reopening reused the same decision and started exactly the remaining attempt. The seven previously saved sections and all earlier attempts remained unchanged. The run subsequently saved all nine sections. The complete score's independent Plan review retained three musical findings and exposed an incorrectly scoped citation, so it has not become current music.

Evidence: `work/phase-a/pop-2-native-interruption-continuation-proof.json`, `work/phase-a/pop-2-native-interruption-continuation.jpg`. The review source is retained under run `95d13fb8-659d-4df0-8e7e-48ef4954c199`, attempt `089d2e48-fd61-4c97-b6cc-32dc739cb5b2`.

New continuation integration carries a completed score's units and shared palette into a distinct run under an exact current approval. Immutable imported snapshots are separate from editable units; original provider attempts are not copied into the new run. The continuation source and correction helpers authenticate the original run/proposal, exact Plan/reference pins, and correction history. Native controls are gated on an API capability response, preventing an older API from interpreting a continuation as an empty new composition. This integration is under focused review; native checks report zero errors and warnings. The current complete deterministic regression run passed 711 checks before the remaining source-lineage and citation integration changes.

The Metal 2 engineering Plan's contradictory opening bass requirements have a saved clarification draft at `work/phase-a/metal-2-plan-clarification-draft.json`. It preserves the existing bar-3 bass entry and all score material; it has not yet been saved as a Plan revision or approved.

## 2026-09-30 — authenticated whole-score correction integration

The current integration regression passes 778/778 checks; the native app check reports zero errors and zero warnings. The source snapshot and installed API process (87143) are recorded in `~/.codex/service-road-checkpoints/20260929-152551/semantic-api-install-20260930-0408/install.json`. The API was restarted while it held no provider lease; the catalog provider call was left running.

An automatic section correction now authenticates the exact completed original negative whole-score review, including a separate citation repair only when needed. All targets are prepared from the same retained score. Completed corrections are independently compiled and assembled; invalid or unchanged responses preserve the section, retain both completion and rejection receipts, and allow independent targets to proceed. Restart authenticates rejected receipts and never repeats those calls. A new complete-score review must pass before a proposal can be published. SQL completion and Apply replay successful and rejected corrections against the actual immutable provider events.

The normal workspace Continue action was exercised on the isolated Pop2 engineering Song (`1838feb3-9332-4ba1-b0f6-669eb9becf30`, run `95d13fb8-659d-4df0-8e7e-48ef4954c199`); the app shows all nine retained sections and full-arrangement review in progress. Screenshot: `work/phase-a/pop-2-native-semantic-review-start.jpg`. This is an in-progress test, not a passing catalog result or owner musical decision. Manual editing after automatic correction and reuse of a completed continuation are still being integrated and tested.


## Saved Plan input and reversible prompt encoding (2026-09-30)

Plain-text Plan fields now capture input as it is typed; Save is disabled when the saved Plan has no draft changes. The Metal engineering fixture saved only the reviewed bass-entry clarification at revision D837DA47-0B51-42F4-AAA8-BAA5CC2532EB, approved by engineering review b13b48dc-720e-43e6-9339-909dd9a39511. Its source notes, references, lyrics and arrangement were unchanged. The native editor check reports zero errors and warnings.

The Pop fixture retains all nine sections after its first semantic correction request received a terminal token-rate error. That dispatched request and its raw stream remain immutable; no correction was received or applied. Deliberate manual section corrections are being prepared from its genuine completed source and negative score review.

New version-2 review and semantic requests share repeated score material through exact typed references, with complete-document hashes and reversible event ordering. Historical version-1 requests remain reproducible. The retained Metal document shrinks from 388,003 to 33,785 bytes; unmatched old score values remain explicit. Current integrated checks passed 808/808, with subsequent independent review and catalog-runner version integration still in progress. Phase A is not complete until all 80 composition cases and the full stated acceptance journey pass.

## Current qualification and recovery work (2026-09-30)

This section supersedes earlier catalog pass counts above. The stricter exact-Plan reviews found musical differences in previously published engineering cases. Those historical results and their receipts remain saved; they are not current qualification passes. All 80 complete-song cases still require the stated objective, musical, and recovery checks.

The current complete control regression passes 882/882 checks (`work/phase-a-uuid-continuation-full-regression.log`); the native app check reports zero errors and warnings. These deterministic results do not qualify a generated musical case. The historical retry authentication fix was independently reviewed and installed at 05:34 UTC, recorded in `historical-receipt-api-install-2026-09-30T05-32-47.875Z/install.json` beneath the original checkpoint directory. API process 63643 installed the reviewed UUID continuation and MIDI voice-lane changes at 06:05 UTC while the API held no provider lease; its checkpoint is `uuid-continuation-midi-install-2026-09-30T06-05-05.400Z/install.json` beneath that same directory. Valid UUID comparisons accept equivalent capitalization without rewriting stored identity strings or hashes. V3 MIDI exports preserve independent simultaneous voices even when their display names match, and retain the exact prior bytes for the pinned noncollision fixture.

Manual recovery now saves an explicit mode and exact run-state decision. Keeping one replacement section can request a review of that correction without automatically dispatching further section repairs. The composer authenticates and attaches the correction, retains the completed arrangement, and runs a fresh whole-score review. A failed review keeps this mode across restart; returning to automatic correction is a separate explicit action. Publication and Apply still require the authenticated passing whole-score receipt.

V3 notes, chords, and percussion can carry exact MIDI intensity values. Omitted intensity preserves the existing default and old hashes. MIDI export and native audition consume the value; ties require consistent effective intensity. Exact MIDI references protect supplied intensity along with notes and timing. The failed-section editor exposes these changes and shows original and proposed intensity in the saved correction review.

The Pop 2 engineering fixture's first manual proposal changes only 72 closed-hat intensity values from the existing default 96 to 55. It preserves the closed-hat pitches, grid, all other parts, lyrics, Plan, and reference hashes. The native Keep action persisted, and the native review action started a fresh whole-arrangement conformance review in manual-only recovery mode. Separately prepared Verse 2 and Chorus 2 drafts restore the approved repeated melodies without changing their words or unrelated material. They are not applied musical source.

New review and correction requests use version-3 instructions explaining the reversible event dictionaries and exact original/current Plan distinction. Historical version-1 and version-2 requests remain reproducible. New started retry receipts now persist the actual repair input sent to the provider. Historical receipts are retained and can be authenticated only by reconstructing that repair input from the exact preceding SQL completion and validation-failure evidence.

New semantic requests explicitly pin interior-rest normalization version 1. Only uniquely bracketed interior gaps in an existing voice can gain rest notation; all original events remain exact. The audit and replay retain the provider output, inserted rests, hashes, and completed-attempt identity. Old sealed requests keep their previous behavior, and historical validation failures cannot be silently reclassified as accepted repairs.

Native recovery exposed database connection-acquisition pressure during refresh. References/approval reads and runs/history reads now use separate batches; periodic polling skips a refresh already in progress. Plan review lookup reads reference IDs/hashes under consistent shared locks; approval and mutation paths still authenticate full reference snapshots. Continuation Keep authenticates its immutable source before the run update transaction and revalidates its exact snapshot under CAS, avoiding a nested source transaction and rejecting intervening state changes.

The Metal engineering fixture saved and approved a second one-field clarification at revision `1eb14879-de9c-4eab-914d-0979992353ec`, review `47c8bf6a-7c52-4935-a021-0b9a0c15bff5`, document hash `5243fbd75c24c452be8f458be8e6fc1181bcd9af51e85a2fb2cc55777996d935`. It clarifies F minor at the coda arrival and preserves the source score and references. Native continuation created run `ba448cdd-fb06-4668-be8a-1b450f103003` with all six source units and no provider attempt. Starting it exposed a case-sensitive comparison of SQL's uppercase revision UUID with the approved lowercase UUID; the fix normalizes identity comparisons while preserving existing stored documents and run hashes. The queued continuation was stopped through the normal app for deliberate recovery after installation. Different revision identities remain rejected.

After the UUID fix, the native Continue action reused all six Metal sections and dispatched only the whole-arrangement review. That review is retained with specific boundary findings; its subsequent database timeout did not erase the score. Exact event inspection disproves its claim that the Transition lead guitar continues through count 6: the saved note ends at local beat 23.5 and the explicit rest covers 23.5–24. The Opening cutoff, Theme B arrival, and immediate coda voicing remain deliberate correction work. Evidence: `work/phase-a/metal-2-current-review-observation.json` and `work/phase-a/metal-2-exact-transition-interval-proof.json`.

Pop 2's Verse 2 correction was kept through the native review and attached in manual-only recovery. It retains all nine sections and three kept corrections, with score hash `52ef5f805de6e2d6e98fa821200d3ae3319178a10780bb6ba16f6cefd0436c76`. A database timeout occurred before any provider attempt for that score's new review, so the old score review cannot authorize further correction or publication. The full read-only snapshot is `work/phase-a/pop-2-current-complete-held-run.json`.

The installed source adds lossless gzip transport for CompositionRuns state while retaining the exact existing SQL NVARCHAR content. A read-only SQL round-trip recovered the original 16,007,642 UTF-16LE bytes from a 1,035,347-byte compressed payload, with identical SQL and client SHA-256. New whole-score review instructions use version 4 to distinguish written performance directions from audible claims and to require exact rational event intervals. Version 1–3 request hashes remain pinned. Independent codec review and 70 focused checks passed, including compressed-size expansion at the raw-state limit. The complete regression passes 907/907 and the native check reports zero errors and warnings. API process 26686 installed this snapshot at 06:36 UTC with no API provider lease; checkpoint `wire-v4-install-2026-09-30T06-36-23.377Z/install.json` is beneath the original checkpoint directory. The running catalog provider call was preserved. These checks do not qualify a catalog composition.

The normal Pop workspace then resumed the exact 52ef score with all nine units, preserving manual-only mode and its kept corrections. Its resume request returned 202 in 7.7 seconds, compared with the prior 128-second timeout cycle. The new saved started receipt uses prompt encoding version 4; evidence is `work/phase-a/pop-2-wire-review-resume-proof.json` and `work/phase-a/pop-2-native-wire-review-resumed.jpg`. The musical result is still awaiting its review.

The current catalog worker retains completed sections and reviews specific missing musical decisions. Phase A remains active until all 80 cases and the complete normal-app acceptance journey pass.

## Recovery and review update — 2026-09-30 07:08 UTC

The integrated source passes 929/929 automated checks (`work/phase-a-held-v5-full-regression.log`); native checking reports zero errors and warnings. This source is awaiting independent held-draft review and installation. The running API remains the 06:36 snapshot while its hip-hop continuation saves sections.

Fresh version-5 musical reviews include a deterministic ledger of exact saved part directions and their Plan counterparts. This corrects the Pop review's unsupported missing-role claim without changing its negative receipt or asserting that written directions prove musical execution. Independent review passed 25 focused checks; historical version-1 through version-4 request hashes remain pinned.

The new held-complete-draft continuation uses exact run-state and score hashes, authenticates its negative SQL review and provider/correction origins, and requires a newly approved Plan and fresh full-score review. Pending corrections and kept corrections not yet attached reject continuation. Completed-score continuation retains its prior request shape. The held path has no published whole-score proposal and cannot become current music by seeding alone.

Pop's Chorus 2 correction was reviewed and kept in the normal workspace, but is not yet attached. Its 13 changed vocal events restore the first chorus melody while preserving the distinct hook and every other part. The current saved score remains `52ef5f805de6e2d6e98fa821200d3ae3319178a10780bb6ba16f6cefd0436c76`. The paired verse and ten-note bridge corrections remain separately validated drafts.

The hip-hop interruption was acknowledged through the normal workspace and resumed after its saved intro. Its shared palette and intro were reused. There are no current exact-Plan catalog passes; all 80 cases remain the completion requirement.

## Installed recovery increment — 2026-09-30 07:44 UTC

API process 75289 serves the intended control checkout with the independently reviewed saved-response selector, strict pending-correction/source pairing, and deliberate retry for an authenticated output-free terminal stream error. The complete regression passed 953/953 checks; native diagnostics reported zero errors and warnings. Installation and source hashes are retained beneath checkpoint `response-stream-recovery-install-2026-09-30T07-42-09.847Z`. Later malformed-stream guard refinements are saved source awaiting the next installation; they did not change this installed snapshot.

The old catalog worker was retired after two maintenance admissions drained its provider calls. Its completed response and validation rejection were retained in SQL and local receipts. Both stopped engineering runs preserve their exact state hashes (`catalog-maintenance-stopped-run-proof.json`). Worker 75768 now runs the updated catalog source; seven specific cases remain under deliberate manual recovery to avoid concurrent writes.

The first hip-hop Song acknowledged its terminal bridge error through the normal workspace and started retry attempt `a565fd88-1697-4e1d-ba01-e374a788687e` with its five completed sections retained. The second Song reopened the genuine earlier response, reviewed an annotation-only correction with all 495 musical events preserved, kept proposal `d08425ff-e2b8-4c4d-8ecd-d1259bee86f4`, and resumed. These are engineering decisions; final attachment and full-arrangement results remain to be checked.

The neo-soul Plan was recovered from its earlier completed local planning receipt with provider invocation explicitly disabled. Revision `e3c31b27-dccd-43e2-84d9-05af46cea6b9` preserves the exact 931-character requested lyric draft, SHA `d339d3593f4a3addce19a699130e1767aef6df7491c291c6cab28d0b927cb821`. A later independent reviewer incorrectly required legacy section instances before composition; a separately versioned, stage-specific review contract is being added without replacing that negative record.

No case is claimed as a current exact-Plan qualification pass. All 80 complete composition cases and the stated failure, recovery, and normal-app checks remain the finish line.
# Current-arrangement review increment — 2026-09-30 08:17 UTC

The installed API now supports explicit review of a complete saved arrangement. The request binds its full state SHA, exact approved Plan revision, and review identity. An immutable selection pins the score, section units, palette, and references. This path reuses saved music and skips palette, section, and semantic-repair generation. A fresh V5 review is retained; an unknown review cannot cause a second dispatch. Explicit section recovery clears the active selection but keeps its immutable history.

Independent inspection found and resolved a misleading repeated-review button: progress summaries expose the active selection and the native view hides that action after selection. The full control regression passed 982/982, native checks reported zero errors/warnings, and the focused native picker/current-arrangement tests passed 5/5.

API PID 43181 serves the intended control checkout on port 8787. The checkpoint is `current-arrangement-review-install-2026-09-30T08-16-07.174Z` under the original checkpoint directory. All 350 included files are hashed. Provider admission was held during restart; the retired catalog worker PID 75768 had no active provider lease. Three affected engineering runs were archived and stopped with exact before/after state hashes unchanged. The updated catalog worker PID 43826 runs one catalog lane while normal-workspace fixture recovery uses the other available provider slot.

The recovered Hip-hop 1 run completed eight sections and its full composition was kept through the normal workspace as revision 4 on Engineering: Receipts in the Drawer. This is an engineering test decision. Catalog qualification and close/reopen/edit/recovery checks remain to be completed before counting the case. R&B 1's current-revision clarification passed its separate V2 Plan review without another composition request.

No exact catalog pass is claimed by this increment. Phase A remains unfinished until all 80 complete cases and required failure/journey checks pass.

## Current qualification and recovery checks — 2026-09-30 09:30 UTC

Hip-hop 1 is now the first current catalog qualification pass. The retained run passed objective coverage, V5 Plan conformance, and an independent GPT-6 Luna max musical-content review. The normal workspace applied it, saved one note edit, undid that edit, reopened revision 6, auditioned the symbolic score, and exported its MIDI. The live result and qualification artifact were reconciled without generation. Proofs are `work/phase-a/hip-hop-1-root-current-qualified-proof.json`, `hip-hop-1-native-apply-edit-undo-reopen-proof.json`, and `hip-hop-1-native-midi-audition-proof.json`. This is an engineering qualification; human artistic approval remains pending.

The source now includes a separate explicit unknown-response section retry, authenticated against the exact saved start/unknown receipts, current Plan approval and state hash. Original unknown attempts remain unknown. One durable decision permits one new request for the first missing section; an unconsumed attachment or third attempt cannot authorize another dispatch. API eligibility is derived separately from the persisted state hash. The native action says that the previous request may have completed unseen and requires deliberate acknowledgment. Both real R&B interruptions passed read-only eligibility checks with their three- and four-unit prefixes unchanged (`r-and-b-unknown-stream-root-live-proof.json`).

The Hip-hop 2 checkpoint failure was a missing pair of recovery attachment fields that produced invalid JSON. The append-mode result now supplies both fields; repository serialization rejects invalid JSON before SQL writes. An independent actual-state SQL diagnostic passed a checkpoint update inside a rolled-back transaction, preserving the live state. The normal app stopped the stalled run with its exact state unchanged, ready to attach the already-kept correction after installation.

Repeated manual recovery selections retain their original history. Authenticated selection source frames restore the missing proof; same-choice reselection is now idempotent. Root's current Metal 2 preparation verifies the proposed proof append leaves the composition, all units, palette, attempts, correction decisions and two recorded selections unchanged.

The current source regression passes 1041/1041 checks. Native tests pass 86/86; native diagnostics report zero errors and warnings. These sources await final independent integration review and installation. API PID 35702 still serves the earlier 08:59 installed snapshot. The catalog worker remains PID 43826; Electronic/dance 1 has saved all seven sections and is reviewing the arrangement. The two Funk ending clarifications passed independent V2 Plan reviews with no issues; their candidates remain separate from current saved Plans.

Phase A is unfinished: 1 of 80 current catalog cases is qualified. The remaining 79 cases and the complete declared failure/journey requirements remain the finish line. Real Song decisions are untouched.
