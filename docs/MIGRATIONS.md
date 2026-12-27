# Database migrations

The migration runner borrows a client from the backend's existing PostgreSQL pool, so migration commands use the same `DATABASE_URL` loading and Supabase SSL configuration as the API.

Delivery writes must use one transaction:

1. Begin a transaction.
2. Lock the target match row with `SELECT ... FOR UPDATE`.
3. Check whether `(match_id, idempotency_key)` already exists. If so, return that delivery without allocating a sequence.
4. Otherwise increment `matches.last_delivery_sequence` and insert the delivery with the allocated sequence.
5. Commit both changes together.

The unique idempotency constraint is the final safeguard. If an idempotency conflict still occurs, roll back the transaction, then read the existing delivery in a fresh transaction. Never issue that read on an aborted transaction. Because the sequence counter update is transactional, a rolled-back duplicate does not consume a sequence number.

Transactions that modify multiple matches should acquire match-row locks in a consistent ascending ID order where practical. PostgreSQL may abort a transaction if a deadlock occurs, so callers should be prepared to retry the entire transaction.

The migration commands are configured but should only be run after the migrations have been reviewed and the target database is explicitly selected.

Migration 008 creates `prediction_rounds` and `predictions`. Roll it back before migrations 007 or earlier: it has restrictive foreign keys to users, matches, innings, and deliveries. Its down migration removes only the two Phase 5A tables and their indexes; it does not cascade into retained match or user records.

The `innings.extras_*` columns are nullable: `NULL` means the extras breakdown is unknown, while `0` means it is known to be zero. The demo seed uses conflict-do-nothing behavior for existing teams, competition, match, and innings, so rerunning it does not reset operational match or innings values. The demo match is stored as simulated data; sample fixtures, players, historical deliveries, and commentary are not seeded.

Migration 005 adds an explicit `matches.active_innings_number`, `innings.is_complete`, and nullable post-delivery score snapshots. The active innings is initialized for the demo only when its known teams, format, status, and aggregate baseline match the expected seeded values. No historical deliveries or complete-history claim are created. `active_innings_number = NULL` while a live match has a completed first innings represents the innings break.

The first new delivery after an innings with no delivery rows starts at the over derived from its aggregate legal-ball count. Its one-based `delivery_in_over` starts at the legal-ball remainder plus one. This is a documented bridge position because historical illegal delivery attempts are unknown; it does not claim to reconstruct the original attempt number. Once a newly recorded delivery exists, subsequent event positions follow stored delivery attempts. `over_number` and `delivery_in_over` describe event positions; the legal-ball count is authoritative for cricket display notation (`floor(legalBalls / 6)` overs plus the remainder).

New delivery rows store their post-event innings totals and nullable extras in snapshot columns. These snapshots let an idempotent retry return the historical score immediately after that event while also returning current match state separately. Pre-005 delivery rows have no snapshot and are returned with an unavailable historical score (`null`); the migration does not backfill a made-up score.

The ingestion service supports ordinary batter runs, wides, no-balls with exactly the no-ball penalty plus optional batter runs, byes, leg-byes, and common bowled/caught/LBW/stumped/hit-wicket/run-out dismissals. Penalty extras and unsupported dismissal/scoring combinations are rejected. This is a deliberately limited T20/ODI model, not a complete implementation of cricket laws.

Migration 009 adds `matches.last_chat_sequence` and `chat_messages` for persistent match-room messages. It depends on the users table from migration 007 and matches from migration 002, so roll it back before either dependency. Its down migration drops only `chat_messages`, its named check constraint, and `matches.last_chat_sequence`; it does not use `CASCADE` or remove user/match data. Only moderation-approved messages are inserted. Message ordering is match-local and independent of delivery sequences.

Migration 010 adds `commentary_entries.source` to distinguish unrestricted AI, AI-assisted template selection, deterministic fallback, and manually authored text while keeping `ai_generated` consistent with the two AI-related sources. Before adding the partial unique index for one canonical `delivery` entry per delivery, it checks for existing duplicates and aborts without deleting data if any are found. It also creates a bounded-work handoff table: delivery ingestion writes one `commentary_jobs` row in the same transaction as each new delivery, and the worker deletes it only after canonical commentary is persisted. This closes the commit-to-process-crash gap without running inference in the delivery transaction. `failed_at` records a processing/database failure so the process does not retry that job in a loop; failures remain visible in the jobs table until 15-minute job cleanup. Other commentary entry types may still reference no delivery and are not covered by the uniqueness rule. The down migration removes the jobs table, this index, its two checks, and the new column in dependency order. Do not apply until the duplicate preflight is reviewed against the target database.
