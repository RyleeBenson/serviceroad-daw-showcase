# On-demand CPU worker and dispatch safety

This is the existing SQL queue and API/worker sidecar architecture. No broker, extra
service, GPU replacement or min-zero topology is introduced. It relies on the API
being the only production queue writer and failed processes eventually restarting.
Permanent loss of the API after SQL commit but before notification can strand work
until another explicit kick/restart. That limit is intentional and not exactly-once
or a durable outbox guarantee.

## Provider gate

CONTROL_PROVIDER_DISPATCH_ENABLED is strict true/false. Production defaults false;
local development defaults true for compatibility. Empty/malformed values fail
configuration instead of enabling work. Both containers must use the same value.
Provider admissions (generation, Preview, Commit, coproducer, new musical planning,
composition/resume/retry/review) check before provider work or queue mutation. Actual
Foundry calls, ARM model verification and renderer health/model/inference paths check
again. Worker startup/notify/retry/recovery do not acquire or reconcile SQL leases
when disabled. Existing pending and ambiguous records remain untouched.

Reads and normal local edits remain usable. Score-image analysis calls a provider
and is gated; CPU-only audio/symbolic work is not. Verified retained planning candidates
and exact saved-section-response salvage remain zero-call recovery paths. A normal
resume may call providers and is gated, even if some initial work is local.

This is a process configuration gate, not remote instantaneous cancellation. Drain
or disable the old enabled revision before changing deployments; never presume a new
revision's false setting stops the old process. Review eligible queue contents and
uncertain historical outcomes before separately authorizing dispatch=true.

## Wake protocol

1. A queue persistence attempt is followed immediately by a loopback kick in a
   finally path, before any fallible readback. This includes uncertain SQL COMMIT
   acknowledgments: an empty extra scan is safer than stranding a committed job.
   Pending idempotent Commit/Preview recovery and Preview reads also kick safely;
   partial Preview sets with queued candidates count as pending. Disabled reads
   never kick.
2. Notifier requests are sequence-tracked. A commit that arrives while an earlier
   request is awaiting ACK causes another request; it is not covered by that old ACK.
3. Only HTTP 202 with accepted:true acknowledges delivery. Connection errors, timeout,
   non-202 and malformed ACKs log worker_wake_pending and retry until acknowledged
   while the process lives. Delay starts at 1 second, doubles to a configurable cap
   CONTROL_WORKER_RETRY_MAX_MS (default 30 seconds). It is not a limit on retry count.
4. Every enabled API startup kicks recovery. Every enabled worker startup scans SQL.
   These repair commit→API crash before notify and ACK→worker death before claim.
5. Worker ACK means a pump has started or a repeat scan is scheduled. Duplicate kicks
   coalesce while pumping. SQL leases serialize claims; active leases renew. SQL
   unavailability and lease contention retain retry state with bounded delay.
6. If a claim transaction fails with an uncertain COMMIT result, the worker stops
   renewal and forces fenced lease reconciliation before scanning again. A second
   empty scan under the old lease cannot prove the first claim was rolled back.
   The claim query does not READPAST locked enqueue rows: the singleton fenced
   worker waits for those transactions rather than falsely treating them as absent.
   SQL timeout/deadlock remains a retry/reconciliation condition, never empty proof.
   Only an empty successful scan followed by lease release permits idle. A kick
   received during release is preserved. No idle queue timer touches SQL. The
   existing 5-second pool cleanup retains active-operation/transaction guards.
7. Startup SQL reconciliation may requeue known pre-dispatch work, but already-armed
   or dispatched attempts become outcome_unknown and never automatically rerender.
   Normal SIGTERM aborts in-flight renderer HTTP and attempts durable quarantine;
   forced process death relies on expired-lease reconciliation.

API /healthz reports dispatchDisabled and workerWake (pending/retrying/acknowledged).
Worker /healthz reports dispatchDisabled/pumping/retryPending without SQL. Neither
an ACK nor a queued response claims inference success. Generation, Commit and Preview
enqueue responses include wake status when applicable. Authentication still protects
the production API and artifact routes; worker notification remains loopback-only.

Tests use real child processes/HTTP scheduling with fake SQL/provider contracts plus
real repository dispatch guards. They cover retries, duplicate/overlapping kicks,
idle release race, startup recovery, SQL/lease errors, disabled defaults, and safe
pool drain. Actual Azure SQL fencing, pause/resume, identity permissions, networking,
rolling revisions and deployed crash recovery require separately approved acceptance.

SQL locking reference: https://learn.microsoft.com/en-us/sql/t-sql/queries/hints-transact-sql-table?view=sql-server-ver17
