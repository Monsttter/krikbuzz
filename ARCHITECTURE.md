# Krikbuzz Live architecture

## Runtime topology

```mermaid
flowchart LR
  Browser[Browser: React UI]
  Next[Next.js frontend and same-origin API adapter]
  API[Express HTTP API]
  WS[Match WebSocket gateway]
  DB[(PostgreSQL)]
  Sim[Persistent simulator]
  Worker[Commentary worker]
  AI[Shared AI provider and scheduler]
  Ollama[Local Ollama qwen2.5:1.5b]
  Gemini[Optional Gemini adapters]

  Browser -->|HTTP /api requests| Next
  Next -->|KRIKBUZZ_BACKEND_URL| API
  Browser -->|WSS /ws; one socket per match/tab| WS
  API --> DB
  WS --> DB
  Sim -->|transactional delivery ingestion| DB
  Sim -->|post-commit notification| WS
  Sim -->|post-commit delivery job| Worker
  Worker --> DB
  Worker --> AI
  API --> AI
  AI --> Ollama
  AI --> Gemini
```

The Next.js adapter proxies browser HTTP through a same-origin route and keeps session JWTs in an HttpOnly cookie. WebSocket traffic goes directly from the browser to the backend because it needs a persistent connection. The backend itself does not depend on Next.js.

## Data model

Migrations are ordered `001` through `010`. UUIDs are internal primary keys; public match URLs and WebSocket `matchId` use the stable `matches.external_key`.

```mermaid
erDiagram
  COMPETITIONS ||--o{ MATCHES : organizes
  TEAMS ||--o{ MATCHES : participates_as_a
  TEAMS ||--o{ MATCHES : participates_as_b
  MATCHES ||--o{ INNINGS : contains
  TEAMS ||--o{ INNINGS : bats_or_bowls
  MATCHES ||--o{ DELIVERIES : sequences
  INNINGS ||--o{ DELIVERIES : records
  PLAYERS o|--o{ DELIVERIES : batter
  PLAYERS o|--o{ DELIVERIES : bowler
  PLAYERS o|--o{ DELIVERIES : dismissed
  MATCHES ||--o{ COMMENTARY_ENTRIES : describes
  DELIVERIES o|--o{ COMMENTARY_ENTRIES : optionally_describes
  USERS ||--o{ PREDICTIONS : submits
  MATCHES ||--o{ PREDICTION_ROUNDS : offers
  INNINGS ||--o{ PREDICTION_ROUNDS : targets
  PREDICTION_ROUNDS ||--o{ PREDICTIONS : receives
  USERS ||--o{ CHAT_MESSAGES : authors
  MATCHES ||--o{ CHAT_MESSAGES : rooms
  MATCHES ||--o{ SIMULATOR_INNINGS_STATE : simulates
  MATCHES ||--o| SIMULATOR_PENDING_DELIVERIES : resumes
  DELIVERIES ||--o| COMMENTARY_JOBS : queues
```

| Migration | Main objects and behavior |
| --- | --- |
| 001 | `teams`, `competitions`, `players`; case-insensitive reference uniqueness and trimmed values. |
| 002 | `matches`; participants, public `external_key`, genuine/simulated data kind, status/format constraints and `last_delivery_sequence`. |
| 003 | `innings`, `deliveries`; multi-innings records, match/innings composite integrity, idempotency and ordered delivery positions, deferred participant validation. |
| 004 | `commentary_entries`; optional composite delivery reference and match ownership. |
| 005 | Active-innings state and nullable historical post-delivery score snapshots; no fabricated backfill. |
| 006 | Simulator-managed match state, `simulator_control`, `simulator_innings_state`, `simulator_pending_deliveries` and stable synthetic roster identities. |
| 007 | `users`, normalized email, scrypt password hash and user/admin role. |
| 008 | `prediction_rounds` and `predictions`, server-controlled lifecycle and settlement. |
| 009 | `chat_messages` and match-local `last_chat_sequence`. |
| 010 | Commentary provenance and canonical delivery uniqueness plus durable `commentary_jobs`. |

Delivery sequences are match-wide, increasing, persisted and replayed in ascending order. Innings aggregates count legal balls separately; display overs derive from the legal-ball integer. `over_number` and `delivery_in_over` are one-based event positions, including illegal attempts. `NULL` innings extras mean unknown. The demo match is simulated and its initial score is an aggregate baseline, not historical ball-by-ball data.

## HTTP API inventory

All API paths below are backend paths; the frontend’s same-origin adapter allowlists and forwards supported browser requests. Match paths use `:matchKey`, the public external key.

| Method and path | Auth | Purpose |
| --- | --- | --- |
| `GET /api/health` | Public | Process health. |
| `GET /api/health/db` | Public | Safe database reachability probe. |
| `GET /api/matches` | Public | Persisted match listing and filters. |
| `GET /api/matches/simulator/status` | Public | Current simulator match and service state. |
| `GET /api/matches/:matchKey` | Public | Match details and innings aggregates. |
| `GET /api/matches/:matchKey/scorecard` | Public | Persisted innings/scorecard aggregates; player detail may be unavailable. |
| `GET /api/matches/:matchKey/balls?since=&limit=` | Public | Ascending delivery replay page after a sequence cursor. |
| `GET /api/matches/:matchKey/commentary?limit=&cursor=` | Public | Newest-first commentary page; delivery commentary is ordered by delivery sequence. |
| `GET /api/matches/:matchKey/stats` | Public | Statistics derivable from persisted match/innings/delivery observations. |
| `GET /api/matches/:matchKey/predictions/current` | Optional auth | Current eligible over-run opportunity and caller’s pick when authenticated. |
| `POST /api/matches/:matchKey/predictions` | Required | Submit a bounded bucket for the server’s current opportunity. |
| `GET /api/matches/:matchKey/leaderboard?limit=&offset=` | Public | Match leaderboard. |
| `GET /api/leaderboard?limit=&offset=` | Public | Global leaderboard. |
| `GET /api/predictions/me?limit=&offset=` | Required | Private prediction history. |
| `GET /api/matches/:matchKey/chat?limit=&after=&before=` | Public | Approved match-room history with sequence cursors. |
| `POST /api/matches/:matchKey/chat` | Required | Moderated, idempotent chat submission. |
| `POST /api/matches/:matchKey/ask` | Required | Grounded Ask request. |
| `POST /api/auth/signup` | Public | Create a regular user. |
| `POST /api/auth/login` | Public | Authenticate and issue access token. |
| `GET /api/auth/me` | Required | Resolve active user and role. |
| `POST /api/admin/simulate` | Admin | Start, stop or execute one simulator step. |

Frontend `POST /api/auth/logout` clears the Next.js session cookie; the backend has no refresh-token or server-side logout endpoint. Consult route controllers and [authentication docs](docs/AUTHENTICATION.md) for exact body shapes and status codes.

## WebSocket protocol

Endpoint: `ws(s)://<backend-origin>/ws?matchId=<external_key>&since=<last-contiguous-delivery-sequence>`.

1. The server registers the match-room subscription and captures a fixed replay boundary.
2. It sends `subscribed`, then persisted `ball` frames in ascending `seq` order, then `replay_complete` at the boundary.
3. New committed deliveries continue on the same stream. `chat_message` and `commentary` frames share the socket but do not advance the delivery cursor.
4. The browser’s shared manager maintains one socket per match per tab, suppresses duplicate/out-of-order ball sequences and reconnects from the greatest contiguous accepted sequence.
5. Chat history and commentary history reconcile over HTTP after successful replay; delivery history comes from WebSocket replay/REST gap recovery. Consumers merge by stable message/commentary IDs.

Server ping/pong heartbeat defaults to 30 seconds. A socket that does not answer the check is terminated on the next heartbeat pass (up to about 60 seconds, plus scheduling). Browser `offline` state is surfaced immediately; browser `online` is only a hint, and the app stays Reconnecting until replay readiness. The frontend has a 20-second timeout for a socket that never completes subscription readiness.

## Authentication and security boundaries

Passwords use asynchronous scrypt. JWTs are HS256 access tokens with issuer/audience and a default 24-hour expiry. The backend reloads active-user and role data on protected calls. The browser receives an HttpOnly, SameSite=Lax cookie set by the Next.js adapter; production cookies are Secure. The adapter forwards the bearer token server-side and applies strict route/body allowlists and same-origin mutation checks. There is no default admin, refresh token, MFA, password reset or distributed revocation store.

Chat submission requires a session, derives identity from the verified active user, consumes the per-user in-memory rate limit before moderation, and persists/publishes only approved text. Moderation fails closed when the configured provider is missing or unavailable. Database queries are parameterized. Logs and public responses should not contain secrets, access tokens or rejected message bodies.

## Simulator lifecycle

When `SIMULATOR_ENABLED=true`, the backend startup path asks the `PersistentMatchSimulator` to acquire a PostgreSQL session advisory lock and start one loop. One lock holder advances the managed simulated match through the same transactional delivery-ingestion service used by live events. In-flight writes and sequence increments commit together. A pending-delivery record lets restart recovery resume the same idempotent event instead of duplicating it. Match rotation adds a successor while completed matches remain queryable. Admin start/stop/step commands are serialized; process shutdown uses permanent shutdown semantics. Simulator, worker, WebSocket bus and control rate state are process-local except the PostgreSQL ownership lock and persisted data.

## Prediction scoring

The prediction market asks for one bounded bucket (`0-5`, `6-10`, `11+`) of total runs in an eligible match/innings/over. The API derives eligibility and closing from persisted delivery positions, locks the target on the first attempt (including an illegal first attempt), and settles from stored deliveries. Runs from illegal attempts count; legal-ball progress does not. Exact/adjacent/incorrect scoring is server-side; ties use competition ranking. An incomplete or unverifiable over is not reconstructed from aggregate totals. Clients cannot submit outcome, deadline, user ID or points.

## Chat moderation

Chat is match-specific and persisted with a match-local room sequence. Message bodies are normalized/bounded and submissions require a UUID idempotency key. Only approved messages are stored and published after commit; duplicate retries return the original message. Five valid eligible attempts per user in a rolling ten-second window are allowed by the current process-local limiter. Ollama accepts only exact `SAFE` or `UNSAFE`; Gemini adapters validate structured decisions. Unsafe content is HTTP 422; unavailable, malformed or timed-out moderation fails closed with HTTP 503. Provider and limiter state are not shared across replicas.

## AI commentary and grounded Ask

Delivery inference runs after commit in a bounded worker. Ollama chooses from an allowlist of styles; server-authored templates render all event facts and score values. Unavailable/invalid style selection uses deterministic stored-fact fallback. Provenance distinguishes `ai_assisted_template`, `ai`, `deterministic` and `manual`.

Ask uses the selected match snapshot, innings aggregates and bounded recent delivery context. Supported factual calculations are server-computed. AI-assisted answers do not receive a conversation history and must pass conservative numeric/analytical validation; unavailable or ungrounded output returns an error. This reduces common unsupported output but cannot guarantee semantic correctness. Ollama is currently restricted to loopback and therefore cannot be reached from a remote host without a future secured private provider arrangement.

## Deployment architecture and trade-offs

Intended hosted shape: a Next.js-compatible frontend service, one long-running Node backend service with both HTTP and WebSocket upgrade support, and managed PostgreSQL. Set `KRIKBUZZ_BACKEND_URL` to the backend’s server-reachable HTTPS origin; set `NEXT_PUBLIC_KRIKBUZZ_WS_ORIGIN` to its browser-reachable WSS origin; add the exact frontend origin to `WS_ALLOWED_ORIGINS`. The backend must support persistent WebSockets and graceful process shutdown. Do not deploy the local Ollama loopback configuration expecting a remote backend to reach the submitter’s computer.

Keep a single backend instance for the current architecture: simulator state ownership uses a DB advisory lock, but WebSocket notifications, commentary worker, provider scheduler and rate limits are process-local. Multiple API replicas can therefore miss cross-process events or enforce different limits even though only one simulator may own the DB lock. Horizontal scaling needs shared event transport and coordinated work/rate limits. Other trade-offs include bounded recent-history recovery rather than historical reconstruction, aggregate-only scorecards when player facts are absent, and local model availability affecting chat acceptance.

No hosting manifest or public service URL is established by this repository documentation. For final submission, the operator must verify the public repository and live app, configure secrets, test HTTPS/WSS and DB recovery, and own availability/monitoring through January 31, 2027. No production availability claim is made here.

## Engineering and AI-assisted work log

OpenAI Codex assisted code and documentation work during this project, including repository preparation for this submission. This repository does not identify a complete model/version history or preserve every prompt, so the submitting team should complete those details if required. The application runtime separately contains Ollama and Gemini integrations; their presence in source does not prove which provider was enabled in each environment. See the [project history](docs/PROJECT_HISTORY.md) for phase-reported verification results and their limitations.

The operator reported these prior runtime results in the project conversation: real Ollama commentary smoke 16/16, Ask smoke 11/11, analytical grounding 2/2, and moderation 25/25. This document author did not rerun AI-provider requests. The operator should add execution dates, raw log/artifact locations and human review notes. A model smoke score is not a general guarantee of accuracy or safety.
