# Source-development host and durable checkpoint transport

This is a **separate experimental, unqualified operation**. It does not alter any
accepted `/opt/waveform` bytes, reconstruction route, continuation route, cloud
job, model package, financial policy, deployment, or user recording. No cloud
write, model inference, GPU run, paid build, or runtime deployment was performed
by this deliverable.

## Implemented production path

`new_operation_host.py` is an actual Python entrypoint, not a callback sketch.
It connects the supplied native executables through:

1. Exact request/admission SHA-256 readback, strict operation/source-use/runtime
   and financial matching, whole original and canonical scopes, retained complete
   reference observations, explicit immutable original-to-canonical evidence.
2. Full canonical float32 WAV -> complete mono24 evidence -> complete semantic
   codes, using the existing `run_tokenization_checkpoint` and finite-deadline
   process-group kill helper. No source crop, overlay, notes or score is used.
3. Managed-identity, create-only Blob publication of **all** verified encoding
   artifacts and receipt, then a publication marker. Every stored body is read
   back and checked against its exact SHA/count before the callback acknowledges.
4. The real native file-manifest bridge and real-tokenizer all-section preflight.
   Each AR section receives the entire primary code vector and every earlier NEW
   code, on both CFG branches when active, with fresh reference-derived text.
5. Exact actual prefix/code/control/receipt verification, then only `new-only.i32`
   through base-model NEW-code NAR and VAE. The source is never reconstructed and
   cropped away. Required native logs must report actual `backend: CUDA...` for
   AR/NAR/VAE; a requested-device string is not accepted as backend evidence.
6. Independent readback of every generated artifact followed by the final
   `receipt.json`, **last**. A lost final PUT acknowledgement never triggers
   another write, a contradictory failure marker, or a retry.

A successful process/receipt is not source-development quality, exact rhythm,
no-vocals, genre/motif adherence, artist acceptance, VRAM qualification or cost
settlement. Runtime logs are retained; GPU peak memory is explicitly unmeasured.

## Dedicated namespaces and transport limits

- Requests: `source-development-jobs/v1/requests/{job UUID}/request.json` and
  `admission.json`. Input paths are strictly relative `inputs/...` paths.
- Outputs: `source-development-jobs/v1/outputs/{same job UUID}/...`.
- Request/admission JSON: <=4 MiB; each retained evidence input: <=16 MiB.
- Full canonical WAV input: <=512 MiB, exact declared byte count/hash, whole scope.
- Every PUT: <=64 MiB, `If-None-Match: *`, BlockBlob, no redirects, no retries.
- Only an oversized **encoding evidence** artifact may span deterministic
  `.part-000000` files. They are independent create-only Blobs, not Put Block/List.
  Ordered remote body bytes must recover the complete logical SHA/count. Source
  dimensions bound mono bytes; no partial/cropped evidence is acknowledged.
- New audio is always one <=64-MiB complete output. No hidden output slicing or
  full canonical/source WAV duplication into generated storage.
- Final generated roster: <=128 exact expected files and <=512 MiB total.
- POSIX main-thread wall-clock alarms enforce total Blob IO deadlines, including
  slow/trickled bodies and credential retrieval. Socket read timeout alone is
  not treated as a total deadline. Cancellation interrupts IO and native groups.

Journal records are local, fsynced before each PUT; any prior attempt permanently
blocks reattempt within this job. Job roots are create-only. An uncertain outcome
requires independent read/verification by the coordinator, not another PUT/job.

## Exact wire schema

`request_contract.py` is authoritative. Required top-level fields:

- `schemaVersion: serviceroad.source-developed.request.v1`
- `operation: source_developed_recording`
- `qualification: experimental_unqualified`
- `jobId`: canonical UUID
- `sourceUseDispatch`: exact compiler-owned embedded proof
- `inputs`: `primaryOriginal`, `canonicalSource`, `referenceOriginal`,
  `conversionEvidence`, `listeningEvidence`, `progressionMap`
- `style`, `lyrics` (must be empty for this instrumental experiment)
- `sampling`: `seed`, `guidanceScale`, `prefillChunkTokens`, `temperature`, `topP`,
  `topK`, `repetitionPenalty`, `penaltyWindow`. No inferred/default values.
- `finalMinNewCodes`: explicit codec budget, not inferred musical duration
- `runtime`: `imageDigest`, `engineSha256`, `semanticEngineSha256`,
  `templateSha256`, `hostManifestSha256`, `nativeSourceCommit`, `deadlineSeconds`,
  `threads`, `device: cuda`, `attention`, `narSteps`
- Optional `checkpointReuse`, defined below. No other fields are accepted.

Original source identities contain `assetId`, `sha256`, `sampleCount`,
`sampleRateHz`, `channels`, and `region: {startSample:0,endSample:sampleCount,
sampleRateHz}`. Canonical source also has `path` and `byteCount`, must be 48-kHz
float32 WAV, and preserves the original asset identity. Evidence descriptors
are `{path,sha256,byteCount}`.

The source-use proof has an actual material-source `development` obligation and
whole-reference `progression_control` obligation. Its compiler input hash is:

`sha256(stableJson({type:'source_development', body: request without sourceUseDispatch}))`

The full wire adds the proof afterward, avoiding a self-hash cycle. The financial
admission binds the final exact request bytes independently. The host hashes
nested proof JSON from **original received number lexemes**, not Python float
rendering. Keys sort in UTF-16 order; strings normalize JSON escapes; duplicate
keys, nonfinite values and lone surrogates fail. Coordinator output must use JS
JSON serialization. Mismatched representations fail; numbers are never silently
rounded or normalized to guess missing authority.

## Financial trust boundary

`admission.json` is accepted only under an independent trusted launch-provided
SHA-256. A request, model label, reserve row, arbitrary JSON or this host cannot
authorize itself. Schema `serviceroad.source-developed.admission.v1` requires:

- `status: dispatched`, operation, task UUID, `policySha256`
- `parentImmutableSha256`, `parentRequestSha256`, parent `actionId` UUID,
  `attemptId` UUID, `jobId` UUID
- exact `nativeWireSha256` and canonical `sourceUseDispatchSha256`
- positive `maximumNanoUsd`, `reservationId`, `reservationFingerprint`,
  `ledgerScopeId`, `dispatchEvidenceSha256`
- `issuedAt`, `notAfter` UTC timestamps
- `runtimeBinding` exactly equal to the request runtime
- `hardJobTimeoutSeconds`, `allocationTailAllowanceSeconds`

Parent action/immutable/request identities are compared to the independently
retained source-intent proof, not merely syntax-checked. Runtime deadline is
finite, shorter than hard job timeout and bounded by `notAfter`. No runtime,
spending limit, financial reservation, policy, owner authority or settled cost
is invented. Coordinator is responsible for actual budget-cap admission, exact
maximum calculation, one-use `markDispatched`, same-owner/Song authority and
exact platform image/template configuration before creating the admission.

## Original conversion and retained reference inputs

Conversion schema: `serviceroad.source-developed.canonical-lineage.v1`, status
`complete`, exact `originalSource` and `canonicalSource` identity objects,
`originalConsumption: {startSample:0,endSample:N,decodedSampleCount:N,
droppedSamples:0,paddedSamples:0}`, `canonicalFramesWritten`, and
`originalPcmLosslessClaim:false`. This is authenticated coordinator conversion
coverage, **not** a claim the worker independently decoded original compressed
bytes. Sample-rate rounding arithmetic alone never certifies consumption.

Listening schema: `serviceroad.source-developed.whole-listening.v1`, status
`complete_retained_listening_not_rhythm_qualification`, exact original `source`,
complete contiguous `observations`, `exactBeatGridQualified:false`, and
`musicalAcceptance:false`. Progression map is the existing experimental map
schema and binds the exact listening artifact hash. Observations/uncertainty are
retained; no BPM, meter or exact onset grid is fabricated. Additional provenance
fields remain in the map; native receipt comparison projects the five fields
actually emitted by the native implementation.

## Explicit verified checkpoint reuse

A new independently admitted request may contain:

- Previous `jobId`, `requestSha256`, `admissionSha256`, `publicationSha256`,
  `publicationByteCount` for `checkpoint/encoding-publication.json`.
- `authorization: {sameOwnerVerified:true,sameSongVerified:true,songId,
  authorizationReceiptSha256}` from coordinator verification of the retained
  previous parent, Song and source, not mere possession of a hash.
- `sourceBinding: {primaryOriginal,canonicalSource,encoder}` with complete
  original/canonical identities and encoder `{engineSha256,
  semanticTokenizerSha256,nativeSourceCommit,hostManifestSha256}`.

This descriptor participates in the compiler input and final financial wire
hash. Host reads only the exact old job's checkpoint namespace, rechecks every
remote part and full logical SHA/count/order, restores local artifacts, reruns
whole-source native-coverage validation, and compares complete source, model,
exact binary and reviewed host/source identity. Exact binary identity also binds
its coverage implementation; no changed-patch/engine cache reuse is inferred.

Only an original encoding marker is accepted, not an unbounded chain of reuse.
After all validation a new small publication marker binds the CURRENT job and
adds `reusedFrom`. Its code/mono/log/receipt locations carry `storageJobId` of the
original job, while the new marker itself is in the current namespace. The
original checkpoint is not altered or republished. Native encoding is skipped;
new generation is still a fresh, separately funded/admitted operation.

The JS caller must explicitly support constructing this descriptor from retained
authorization before exposing reuse. Host support alone does not claim the
product retry/resume entrypoint is integrated.

## Launch environment and packaging

Entrypoint: `/opt/source-development/transport/new_operation_host.py`.

Required `WAVEFORM_` variables: `REQUEST_SHA256`, `ADMISSION_SHA256`,
`REQUEST_BLOB`, `OUTPUT_PREFIX`, `RUN_TIMEOUT`, `WORK_ROOT`, `CLIENT_ID`,
`STORAGE_ACCOUNT`, `CONTAINER`, `MODELS`, `ACCEPTED_RUNNER`, `IMAGE_DIGEST`,
`TEMPLATE_SHA256`. Credentials are obtained exclusively from managed identity;
no bearer token is persisted, printed, put in a URL or passed to a subprocess.

Expected inherited paths: `/opt/waveform/models` and
`/opt/waveform/runner.py`. The accepted parser's actual bytes are hash-verified;
its old 60-second request admission is never invoked. New binaries live in
`/opt/source-development/bin`.

Static `host-manifest.json` uses schema
`serviceroad.source-developed.host-manifest.v1`, `nativeSourceCommit`, optional
`buildContextSha256`, and the exact eight-file hash/byte roster: these three
transport modules, the three existing Python checkpoint/accounting/manifest
modules, and the two new native binaries. Models use the retained pinned model
identities. The image cannot include its own final digest; actual image/template
verification belongs to the coordinator, with exact launch values compared here.
Caller must keep runtime and model mounts immutable. Hash/stat checks do not
replace that mount guarantee against another equally privileged writer.

## Failure and remaining qualification limits

Completed encoding persists before later failure. Logs and a failure receipt are
published create-only while the original total deadline permits; local logs
always remain. On cancellation/deadline exhaustion, remote diagnostic upload may
not finish and is explicitly not promised. Existing durable checkpoint remains.
Nothing extends the paid deadline to salvage logs. A final receipt PUT with an
uncertain outcome stays uncertain and no further remote write occurs.

Still required before a live experiment: reviewed exact source/image build,
real binary/model package verification, current financially admitted deployment
and job timeout configuration, real GPU inference, measured long-context memory
and duration, independent full result verification, and actual musical/listening
acceptance. Actual long-model hashing/encoding/prefill performance is not inferred
from these offline tests.

## Offline verification

`python -m unittest discover -s transport/tests -v`

The suite covers fake HTTP read/write bodies, hard wall deadline/cancellation,
no uncertain PUT retry, strict namespaces/files/caps, full checkpoint bytes and
receipt barrier, exact request/financial/source pairings, JS lexical canonical
hash parity, real process-group termination, actual native CLI and manifest
orchestration against explicit fake models, new-only vectors, later-stage failure
retention, and explicit reuse with corruption/source/engine/owner rejection.

The compiled semantic CLI uses real native adapter/parser/protocol source but a
fake model/tokenizer. Codec stages are labeled Python doubles. Runtime model-pin
verification is bypassed **only in that test harness**; fake model file hashes
are honestly retained, so these fixtures must fail a production pin verifier.
`tests/export_native_fixture.py` exports actual synthetic bytes for separately
labeled cross-language schema tests. No test is audio/music/GPU qualification.
