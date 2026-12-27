# Phase 6A — Persistent match chat

## Confirmed assignment requirements

The available project documentation did not include the original hackathon brief. The confirmed requirements supplied for this phase are: authenticated fans can submit persistent match-associated chat; the limit is five messages per authenticated user in a rolling ten-second window; and inappropriate content receives HTTP 422 from moderation. Phase 6A defines the interfaces and fail-closed behavior but does not claim to provide AI moderation.

## Decisions

- Chat is match-specific. Read access is public; only an authenticated active user may submit.
- Chat is available for any persisted match status, including scheduled, live, completed, postponed, and abandoned records. Completed history stays on its original public match key. The simulator successor receives a different room. Unknown keys, including frontend-only sample IDs, return 404.
- Messages are NFC-normalized plain text, line endings become LF, and surrounding whitespace is trimmed. Length is 1–280 Unicode code points. NUL and other disallowed control characters are rejected; tab and line feed are allowed. Request JSON is already capped at 16 KiB.
- A client-supplied UUID `idempotencyKey` is required. It prevents transport retries from inserting or publishing the same accepted message twice. Reusing it with different content or another match returns 409. Duplicate accepted retries return 200 with `duplicate: true` and the original message.
- Only approved messages are stored. Rejected content and provider diagnostics are not persisted. The DB therefore contains only public approved chat rows and needs no moderation status or private rejection log.
- Authors are resolved from the server-authenticated user record. Public responses expose the display name only; neither email nor account ID is included.
- Moderation uses the configured backend AI deadline (6 seconds by default). Provider exceptions, timeouts, invalid decisions, and unavailable or incomplete provider configuration fail closed with 503.

## Migration 009

`009_create_chat_messages.js` adds `matches.last_chat_sequence bigint NOT NULL DEFAULT 0` with a nonnegative check, then creates `chat_messages`:

| Column | PostgreSQL type | Purpose |
| --- | --- | --- |
| `id` | `uuid` | Stable public message identity; generated with `gen_random_uuid()` |
| `match_id` | `uuid` | Restrictive FK to the match room |
| `user_id` | `uuid` | Restrictive FK to the authenticated author |
| `idempotency_key` | `uuid` | Prevent duplicate submissions/rebroadcast on retries |
| `room_sequence` | `bigint` | Transactionally allocated, one-based sequence local to a match |
| `content` | `text` | Approved plain-text message, 1–280 characters |
| `created_at` | `timestamptz` | Server/database-generated timestamp |

`UNIQUE (match_id, room_sequence)` supports stable room ordering and cursor scans. `UNIQUE (user_id, idempotency_key)` prevents duplicate author retries, including retries sent to a different match. The down migration drops only `chat_messages` and its FK/indexes, then removes the chat sequence constraint and column from `matches`; it does not cascade into user or match records. Roll migration 009 back before migration 008 or earlier because chat rows reference `users` and `matches`.

Sequence allocation locks the match row, checks the idempotency key again inside the transaction, increments `last_chat_sequence`, inserts the row, and commits. The increment and insert roll back together. If a concurrent unique-key race occurs, the transaction is rolled back and the existing row is read using the pool in a fresh transaction. Publication occurs only after commit. Match-row locking serializes chat sequence allocation per room and can contend with delivery writes for that same match; there is no inverse lock order in the chat write path.

## HTTP contracts

All paths use the public match `external_key`, not the database UUID.

### Read approved history (public)

`GET /api/matches/:matchKey/chat?limit=50`

`limit` is 1–100. `after` and `before` are optional positive decimal `bigint` cursors and cannot be combined. With neither cursor, the endpoint returns the latest bounded page in ascending room order. `before=N` returns older messages with sequence `< N`; `after=N` returns newer messages with sequence `> N`. Pages are deterministic and bounded.

```json
{
  "matchKey": "demo",
  "messages": [
    {
      "id": "37eea90a-7414-4cab-8c2b-68d5847f8af2",
      "sequence": "12",
      "text": "Good over from the bowler.",
      "author": { "displayName": "A Fan" },
      "createdAt": "2026-12-27T12:00:00.000Z"
    }
  ],
  "pagination": { "limit": 50, "after": null, "before": null, "direction": "latest", "nextCursor": null, "hasMore": false }
}
```

`sequence` and cursors are decimal strings to preserve the complete PostgreSQL `bigint` range. For `latest`/`before`, `nextCursor` is the oldest returned sequence when older rows exist. For `after`, it is the newest returned sequence when more newer rows exist. Empty pages return `nextCursor: null` and `hasMore: false`.

### Submit a message (authenticated)

`POST /api/matches/:matchKey/chat`

```json
{ "idempotencyKey": "550e8400-e29b-41d4-a716-446655440000", "text": "Good over from the bowler." }
```

New approved message: HTTP 201 with `{ "matchKey": "demo", "message": { "id": "…", "sequence": "12", "text": "…", "author": { "displayName": "A Fan" }, "createdAt": "…" }, "duplicate": false }`. An identical idempotent retry returns HTTP 200 with the same message and `duplicate: true`.

Errors: 400 for malformed/unsupported fields, empty or oversized text, bad UUID, or invalid pagination; 401 for missing, invalid, expired, or inactive authentication; 404 for an unknown match; 409 for an idempotency key reused with different content/room; 422 `{ "error": "Message rejected by moderation", "category": "inappropriate|spam|other" }` for a valid unsafe classification; 429 with `Retry-After` for the per-user rolling limit; 503 `{ "error": "Chat moderation is unavailable" }` when AI moderation is disabled, misconfigured, overloaded, rate limited, timed out or unavailable; generic 500 for database failures. No response includes rejected content or provider details.

## Rate limiting

The limiter stores at most five timestamps per active user key, prunes entries at the exact ten-second boundary, and denies a sixth attempt until the oldest retained attempt expires. Its synchronous `consume` operation runs before moderation, so same-process concurrent requests cannot pass a stale count; structurally valid requests rejected by moderation still consume a slot. Malformed bodies and unauthenticated requests do not. The map is capped at 10,000 user keys and expired entries are swept on each consume; under capacity pressure, an unseen key is temporarily denied rather than growing memory without bound. This is per-process, not distributed. Multiple backend instances require a shared atomic store in a later phase.

## Moderation

`ChatModerationProvider` accepts only normalized message text and an abort signal, and returns approved, rejected with a safe category, or unavailable. Ollama is the primary local adapter selected with `AI_MODERATION_PROVIDER=ollama` (or `AI_PROVIDER=ollama` when no moderation selector is set). It accepts only exact `SAFE` or `UNSAFE` after trimming; unsafe maps to the existing API category `other` and HTTP 422. Invalid, incomplete, timed-out, overloaded, failed or unavailable responses fail closed with HTTP 503. Gemini Generate Content and Gemini Decisions remain selectable, and a valid previous `AI_PROVIDER=gemini` setup remains supported. Moderation runs before opening the write transaction. Automated Ollama tests use mocked transport and do not make inference requests. See [AI.md](AI.md) for configuration and manual smoke instructions.

## Realtime and reconnect

The existing match WebSocket emits a distinct `chat_message` frame on the match room after the committed chat bus notification. The frame carries the external match key and public message DTO; its bigint room sequence remains a decimal string. Chat frames bypass the delivery dispatcher and cannot advance or gap-check the delivery cursor. Only the matching room receives each event. The frontend shared match-feed registry parses chat and delivery independently, using one match socket for both consumers.

The bus and default server are process-local. PostgreSQL persists authoritative messages, so reconnect recovery does not depend on bus retention. The browser subscribes before loading the latest HTTP page, buffers bounded chat frames during loading, merges by message ID and room sequence, and performs an HTTP `after` reconciliation after history load and each successful WebSocket replay. This closes the history/subscription race and reconnect gap without chat polling. Older history uses `before` cursors. The client caps its in-memory message window at 500; PostgreSQL remains authoritative beyond it.

## Security and CSRF

The server derives author identity from `requireAuth` after active-user lookup. Extra request fields, including author identifiers, are rejected. SQL values use parameters; only fixed SQL fragments vary for cursor direction. Message text is rendered as text, never parsed as HTML. The Next.js same-origin adapter allowlists chat GET/POST, validates pagination and the submission body, checks Origin/Sec-Fetch-Site on POST, and forwards the HttpOnly cookie server-side. The browser never receives the JWT. Guests can read public history; the composer requires an active session.

## Tests and limitations

Unit tests cover body/cursor validation, rolling-window boundaries, concurrency limits, Gemini and Decisions contracts, Ollama prompt/request shape and strict output handling, cancellation/timeouts, bounded scheduling priority and sanitized failures. The database integration suite uses the dedicated guarded local `krikbuzz_delivery_test` database and migrations 001–009; it was not run as part of this implementation unless the final report says the guard was available. Mocked tests do not establish live model access or moderation accuracy.

Fan Zone is available at `/fan-zone` for the current simulator match and `/matches/:matchKey/fan-zone` for a fixed room. Global routing follows simulator rotation; an explicit match URL remains attached to its selected key. The UI displays persisted messages, author names, timestamps, connection state, older-page control, empty and sign-in states, code-point count, moderation pending, and safe submission errors. Each new submission uses a UUID idempotency key; only an explicit retry of an uncertain submission reuses that key. Messages are not optimistically published before approval. Provider concurrency and chat rate limits are process-local. Ollama must run on the same host reachable by the backend; do not expose its unauthenticated port. Gemini Decision 2 remains Preview and requires service-account OAuth credentials.
