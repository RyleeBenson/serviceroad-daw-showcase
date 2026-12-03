# Read-only renderer queue observation

`GET /control/v1/operations/queue-readiness` (control API path: `/v1/operations/queue-readiness`) uses the existing production Cloudflare Access JWT verification and exact configured owner-email allowlist. Local development retains the existing loopback development policy. There is no new credential, client, listener or schema.

The endpoint works while `CONTROL_PROVIDER_DISPATCH_ENABLED=false`. It performs one parameterized SELECT through the existing runtime identity against `Jobs`, `GenerationAttempts` and the named `WorkerLeases` row. The read-only batch first declares one database timestamp at the lease column's millisecond precision, shared by observation time and expiry comparison. It never wakes the worker, acquires a lease, claims/requeues/repairs a job, changes a flag or calls a provider. The API's existing startup kick when dispatch is enabled is unchanged and is independent of this endpoint.

## Reading the result

- `inventory.totals` includes all queued, starting-renderer and running jobs, plus terminal `outcome_unknown` jobs kept visible for operator review. `active` excludes terminal unknown outcomes; `relevant` includes them
- `jobs` includes at most 100 relevant job/generation IDs in queue order, counts and latest attempt identity/status, timestamps, and fencing-presence/owner-match booleans
- Job and worker lease tokens are separate fences. Their raw values and worker IDs are never returned; `workerOwnerMatchesLease` compares owner IDs, not the two tokens, and does not certify active ownership
- `workerLease.status` is `missing`, `expired` or `active`, calculated with the database clock. An expired lease does not prove that a previously dispatched provider request stopped
- A pre-dispatch claim has `starting_renderer`, zero armed attempts and no recorded attempt. It is described but never automatically requeued by this read
- `dispatchArmedOrAmbiguous` includes running jobs, recorded/armed attempts and unknown outcomes. `outcomeUnknown` is explicitly separate from queued work; the endpoint grants no retry permission and performs no retry
- Prompts, request bodies, receipts, errors and raw fencing tokens are absent from the response. Errors are sanitized by the existing API error handler

`readiness.status=clear` means only that this observation found no relevant jobs, no active worker lease, dispatch off in this API process, and no detected incomplete data. `blocked` identifies observed reasons requiring review. `incomplete` means the bounded detail inventory was truncated or did not reconcile with aggregate counts; it must never be treated as clear. Malformed/missing SQL results fail with an error, never an empty-success fallback. The API deliberately rejects filtering, limits, cursors and other query parameters so a partial page cannot look like a complete inventory.

## Limits

This is an observation, not a transactionally reserved snapshot, a deployment check, a provider health check or authorization to enable dispatch. Concurrent state can change during or immediately after the SELECT; matching counts do not prove transactional consistency. `activationAuthorized`, `singleJobGuarantee` and `automaticRetryPermitted` are always false.

The configuration field describes the serving control API process only; it does not prove the independently running worker uses the same configuration. The scope is the existing renderer Jobs queue, not every provider/planning operation in the application. Enabling the shared dispatch flag can start the worker pump across queued work; this view does not add one-generation admission or execution fencing. Operator review and the existing activation authorization remain necessary, even after a clear observation.

Local SQL-seam and HTTP tests establish code/query/auth behavior. They do not establish live Azure SQL execution, deployed route availability or absence of real concurrent provider work.
