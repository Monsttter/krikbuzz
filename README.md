# Krikbuzz Live

Krikbuzz Live is a cricket match centre with persisted match data, a live delivery feed, match chat, predictions and match-focused AI features. The repository has two independent applications: a Next.js frontend in `frontend/` and an Express API/WebSocket backend in `backend/`.

## Features and implementation status

| Area | Status in this repository |
| --- | --- |
| Match listing, selected match overview, scorecard aggregates, delivery history, commentary and match statistics | Implemented against backend read APIs. Detailed batter/bowler scorecard analytics are not available from the current stored aggregates. |
| Simulated live match | Implemented. The demo seed is classified `simulated`; the simulator records new deliveries after startup. It does not invent historical deliveries for the initial demo aggregates. |
| Genuine provider ingestion | Schema supports `genuine` data, but a live external cricket provider adapter is not included. |
| Authentication and admin simulator controls | Implemented with signup/login, JWT-backed server session cookie, user/admin roles and authenticated admin controls. No default test account is created. |
| Predictions and leaderboards | Implemented for supported persisted delivery and match state. Picks are server-authoritative and results settle from stored deliveries. |
| Fan Zone chat | Implemented with persistent match-local history, authenticated submissions, idempotency and fail-closed moderation. |
| AI commentary | Implemented as AI-assisted template selection: the model selects an allowed style and server templates render cricket facts. Deterministic fallbacks are labelled. It is not unrestricted generated commentary. |
| Ask the Match | Implemented with deterministic answers for supported questions and bounded, grounded AI assistance for supported analysis. It is not guaranteed to be semantically correct. |
| Frontend sample fixtures | Legacy mock-backed screens/data were removed after import/route/test reference checks. Backend pages do not silently fall back to fixtures after API failure. |

## Technology

- Frontend: Next.js 16, React 19, TypeScript, Tailwind CSS, pnpm.
- Backend: Node.js, Express 5, TypeScript, `pg`, `node-pg-migrate`, `tsx`, dotenv and `ws`.
- Database: PostgreSQL. The migrations target `public`; no ORM is used.
- Package tooling currently follows each app’s lockfile: npm for backend and pnpm 12.3.4 for frontend.
- Realtime: one match-keyed WebSocket stream carries ordered delivery replay, chat and commentary events.
- Local AI: Ollama with `qwen2.5:1.5b` is the documented local setup. Gemini moderation adapters are also present in source.

## Prerequisites

- Node.js 22 LTS (Node 20.9 or newer is required by Next.js 16).
- Corepack/pnpm 12.3.4 for the frontend, as declared in `frontend/package.json`.
- npm for the backend.
- A PostgreSQL instance reachable by the backend. PostgreSQL 16 is the documented and previously operator-tested version. The repository does not provision a database.
- Ollama and the configured model only if enabling local AI features.

## Local setup

Run these commands from the repository root in PowerShell. Use two terminals for the backend and frontend. First configure the database and secrets in the ignored backend environment file as described below.

### Backend terminal

```powershell
Set-Location .\backend
npm ci
Copy-Item .env.example .env
```

Edit `backend/.env` locally. Set `DATABASE_URL` to the PostgreSQL database you intend to use and generate a unique `JWT_SECRET` with the command in [Authentication](docs/AUTHENTICATION.md). Do not commit `.env`.

Once the database exists and `DATABASE_URL` is configured:

```powershell
npm run build
npm run migrate:up
npm run seed:demo
npm run dev
```

The API listens on port 4000 by default. The demo seed is idempotent: it creates reference data, the simulated `demo` match and its known innings aggregates, and leaves existing operational match/innings state untouched. It creates no historical deliveries or commentary.

Useful local checks:

```powershell
Invoke-RestMethod http://localhost:4000/api/health
Invoke-RestMethod http://localhost:4000/api/health/db
Invoke-RestMethod http://localhost:4000/api/matches
```

Do not point integration tests at a development or production database. The database-backed test suite has a dedicated local database safety guard; see [Delivery testing](docs/DELIVERY_TESTING.md).

### Frontend terminal

```powershell
Set-Location .\frontend
corepack enable
corepack pnpm install --frozen-lockfile
Copy-Item .env.example .env.local
```

The frontend example points the server-side route adapter and browser WebSocket at local ports. For local development, keep:

```dotenv
KRIKBUZZ_BACKEND_URL=http://localhost:4000
NEXT_PUBLIC_KRIKBUZZ_WS_ORIGIN=ws://localhost:4000
```

Start Next.js:

```powershell
corepack pnpm dev
```

Open `http://localhost:3000`. The browser sends HTTP through the Next.js same-origin adapter. WebSocket subscriptions connect directly to the configured WebSocket origin.

## Database migrations

The reviewed migrations are applied in order by `npm run migrate:up` from `backend/`:

1. `001_create_reference_tables` — teams, competitions and players.
2. `002_create_matches` — matches and participant/data-kind constraints.
3. `003_create_innings_deliveries` — innings, delivery ledger, integrity constraints and deferred match-team validation.
4. `004_create_commentary_entries` — persisted commentary.
5. `005_add_delivery_ingestion_state` — active innings and post-delivery score snapshots.
6. `006_simulator_state` — simulator ownership, player state and pending delivery persistence.
7. `007_auth_users` — users and authentication fields.
8. `008_create_predictions` — prediction rounds and picks.
9. `009_create_chat_messages` — match-local persistent chat sequence and messages.
10. `010_commentary_provenance_and_delivery_uniqueness` — commentary source, canonical delivery commentary uniqueness and durable commentary jobs.

Do not edit applied migration files in an existing environment. Review [MIGRATIONS.md](docs/MIGRATIONS.md) before applying or rolling back. Rollbacks must respect dependencies; they can remove application data. `DATABASE_URL` is required for both the migration runner and seed.

## Simulator startup

The safe default is `SIMULATOR_ENABLED=false`. To enable automatic startup locally, set `SIMULATOR_ENABLED=true` in `backend/.env` and restart the backend after migrations. The simulator acquires a PostgreSQL advisory lock, resumes/creates a managed simulated match and sends new events through normal transactional delivery ingestion. It does not reset existing delivery state. Use an operator-provisioned administrator for `POST /api/admin/simulate` start/stop/step controls; see [Simulator](docs/SIMULATOR.md) and [Authentication](docs/AUTHENTICATION.md). Simulator controls are not available to guests.

## AI model setup

The local Ollama configuration is safe-by-default and restricted to loopback. Install/start Ollama separately, then obtain the configured model on the same host as the backend:

```powershell
ollama pull qwen2.5:1.5b
ollama run qwen2.5:1.5b
```

In `backend/.env`, set `AI_MODERATION_PROVIDER=ollama` (or `AI_PROVIDER=ollama` to select the shared Ollama runtime when the moderation-specific variable is omitted). The example config uses `OLLAMA_BASE_URL=http://127.0.0.1:11434`, `OLLAMA_MODEL=qwen2.5:1.5b`, `OLLAMA_NUM_CTX=2048` and a 30-minute keep-alive. The local provider is not reachable from a separately hosted backend unless that service is explicitly and securely arranged; the current URL validator only permits loopback. If moderation is not configured, chat submission fails closed with service unavailable rather than approving without moderation.

`AI_PROVIDER=gemini` with `GEMINI_API_KEY` and `GEMINI_MODERATION_MODEL` selects the legacy Gemini Generate Content path. `AI_MODERATION_PROVIDER=gemini-decisions` requires `GEMINI_PROJECT_ID`, `GEMINI_DECISION_MODEL`, `GEMINI_DECISION_LOCATION` and `GOOGLE_APPLICATION_CREDENTIALS` pointing to a service-account file kept outside Git. Never commit credentials. See [AI.md](docs/AI.md). `npm run ai:smoke` and `npm run ai:product-smoke` make real provider requests; do not run them as ordinary unit tests.

## Authentication and test login setup

There is no seeded test user or default password. After migrations are applied and both applications are running, create a normal account through `http://localhost:3000/signup`, then sign in at `/login`. The browser session is stored in an HttpOnly cookie by the Next.js adapter; the backend bearer token is not exposed to browser JavaScript.

To provision an administrator for simulator controls, run `npm run admin:create` from `backend/` in an interactive terminal. The script asks for explicit confirmation and hidden password input; it creates an admin account and does not promote an existing account. Keep the resulting test credentials private and remove or deactivate test accounts before public judging if they are not required.

## Tests and builds

Backend commands run from `backend/`:

```powershell
npm run build
npm test
npm run test:integration
```

Frontend commands run from `frontend/`:

```powershell
npm test
npx tsc --noEmit
npm run build
```

`test:integration` requires the explicitly selected, dedicated local test database and its existing safety guard. It is not a substitute for unit tests and must not point to Supabase or another shared database. AI smoke commands are separate because they contact a real provider.

### Package manager review

The backend is npm-based and has `backend/package-lock.json`. The frontend declares `packageManager: pnpm@12.3.4`, has `frontend/pnpm-lock.yaml` and pnpm workspace settings, and also contains `frontend/package-lock.json`. Frontend unit/type/build commands have run through npm in project history, but a clean install from either lockfile was not tested during this audit. For eventual repository-wide consistency, **npm is the least disruptive recommendation** because both projects have npm lockfiles and the backend already uses npm scripts. The frontend’s pnpm declaration and lockfile conflict with that recommendation; this cleanup did not modify/remove either lockfile or package metadata. Resolve that choice explicitly before claiming the repository is standardized or switching frontend installs to npm.

## Environment variable names

These names are the configuration surface present in the repository. Values below are not supplied here; set production values in the hosting provider’s secret/environment settings.

| Scope | Variable names | Notes |
| --- | --- | --- |
| Backend core | `DATABASE_URL`, `PORT`, `NODE_ENV` | `DATABASE_URL` points to PostgreSQL; `PORT` defaults to 4000. |
| Authentication | `JWT_SECRET`, `JWT_ISSUER`, `JWT_AUDIENCE`, `JWT_ACCESS_TOKEN_TTL_SECONDS` | Secret must encode at least 32 bytes of high-entropy material. TTL defaults to 86400 seconds and is limited to 60–86400. |
| WebSocket | `WS_ALLOWED_ORIGINS`, `WS_HEARTBEAT_INTERVAL_MS`, `WS_MAX_CONNECTIONS`, `WS_MAX_ROOM_CONNECTIONS`, `WS_REPLAY_PAGE_SIZE`, `WS_MAX_PAYLOAD_BYTES`, `WS_MAX_BUFFERED_BYTES`, `WS_RECONCILE_INTERVAL_MS` | Configure exact HTTPS frontend origin(s) in production. |
| Simulator | `SIMULATOR_ENABLED`, `SIMULATOR_DELIVERY_INTERVAL_MS`, `SIMULATOR_INNINGS_BREAK_MS`, `SIMULATOR_MATCH_BREAK_MS`, `SIMULATOR_MAX_CONSECUTIVE_ILLEGAL` | Keep disabled unless the hosted demo is meant to advance. |
| AI runtime and limits | `AI_PROVIDER`, `AI_MODERATION_PROVIDER`, `AI_REQUEST_TIMEOUT_MS`, `AI_MAX_CONCURRENT_REQUESTS`, `AI_MAX_QUEUE_WAIT_MS`, `AI_MODERATION_MAX_REQUESTS_PER_MINUTE`, `AI_MODERATION_MAX_REQUESTS_PER_DAY`, `AI_MODERATION_MAX_INPUT_TOKENS_PER_MINUTE` | Provider selection is explicit; moderation fails closed if unavailable. |
| Ollama | `OLLAMA_BASE_URL`, `OLLAMA_MODEL`, `OLLAMA_KEEP_ALIVE`, `OLLAMA_NUM_CTX` | Current implementation restricts base URL to loopback HTTP. |
| Gemini | `GEMINI_API_KEY`, `GEMINI_MODERATION_MODEL`, `GEMINI_PROJECT_ID`, `GEMINI_DECISION_MODEL`, `GEMINI_DECISION_LOCATION`, `GOOGLE_APPLICATION_CREDENTIALS` | API key and service-account JSON must remain secret; the latter is a path, not JSON content. |
| Frontend | `KRIKBUZZ_BACKEND_URL`, `NEXT_PUBLIC_KRIKBUZZ_WS_ORIGIN` | First is server-side Next adapter origin; second is browser-visible WS/WSS origin. |

`backend/.env.example` and `frontend/.env.example` contain configuration names, safe defaults and placeholders only. Replace placeholder database components and provide secrets through ignored local files or deployment secret settings. Never copy real credentials into documentation or Git.

## AI usage log

This section separates development assistance from AI features that run in the application.

| Use | What is known | Human verification / details to complete |
| --- | --- | --- |
| Development assistance | OpenAI Codex assisted repository work in this project conversation, including implementation and documentation changes. Exact model build/version and a complete historical prompt log are not recorded in the repository. | The operator should add the competition-required disclosure, dates, model/version if available, and contributions from other tools/team members. |
| Runtime moderation | Source configures Ollama `qwen2.5:1.5b` and includes Gemini adapters. Runtime provider use depends on deployment configuration. | Operator reported the last real Ollama moderation smoke as 25/25 passed. Attach the actual run date/log location if the submission requires evidence. |
| Runtime commentary and Ask | Commentary uses AI-assisted style selection with server-authored templates and deterministic fallback. Ask may use bounded grounded AI analysis; deterministic answers are also used. | Operator reported commentary smoke 16/16, Ask smoke 11/11 and analytical grounding 2/2 passed in prior verification. These results were operator-reported, not rerun while preparing this README. Add run dates and evidence links if available. |

No claim is made that every sentence was AI-authored, that AI output is always correct, or that the project uses unrestricted AI-generated commentary. Human review and actual judging disclosure remain the submitting team’s responsibility.

## Submission and availability checklist

The request requires a public source repository and a live application kept available through **January 31, 2027**. This local repository does not establish either requirement. Before submission, fill in and verify:

- Public repository URL: **[human completion required]**.
- Public frontend URL and backend health check: **[human completion required]**.
- Hosting owner, billing/plan, renewal and uptime monitoring through January 31, 2027: **[human completion required]**.
- Production database backup/retention owner and restore check: **[human completion required]**.
- Production environment variable setup, WSS origin allowlist and smoke evidence: **[human completion required]**.
- Public-facing test login details, if judging requires a shared account: **[human completion required; do not add passwords to this repository]**.

## Known limitations and deployment risks

- The simulator, notification buses, AI scheduler, chat/prediction rate limiters and commentary worker are process-local. Keep one backend instance for this hackathon deployment unless shared event distribution and workload coordination are added.
- The PostgreSQL advisory lock prevents multiple healthy simulator owners but does not make WebSocket notifications cross-process.
- The included local Ollama configuration cannot reach a developer’s computer from a remote backend. Do not expose Ollama’s unauthenticated local port.
- Chat moderation fails closed when a provider is unavailable; this protects the approval path but makes new chat submissions unavailable during provider outages.
- The seed contains only approved demo aggregates; it does not backfill history. Scorecard player-level analytics and genuine provider feeds are not implemented.
- Prediction and chat limits are in-memory and per process, not distributed.
- Access tokens have no refresh or revocation list; account deactivation is checked per protected request, and a stolen token remains useful until expiry unless the account is disabled.
- Ask validation and AI-assisted template selection reduce unsupported output but cannot guarantee semantic correctness.
- Public hosting, HTTPS/WSS, database retention, public repository visibility and uptime through January 31, 2027 still require operator verification.

## Project documentation

- [Backend migrations](docs/MIGRATIONS.md)
- [Authentication and admin controls](docs/AUTHENTICATION.md)
- [Simulator](docs/SIMULATOR.md)
- [Predictions](docs/PREDICTIONS.md)
- [Chat](docs/CHAT.md)
- [AI providers](docs/AI.md)
- [WebSocket protocol](docs/WEBSOCKETS.md)
- [Delivery integration testing](docs/DELIVERY_TESTING.md)
- [Project history and verification evidence](docs/PROJECT_HISTORY.md)




## Live Demo

https://krikbuzz-live-murex-rho.vercel.app/

### Evaluator Test Account

- Email: demo@krikbuzz.test
- Password: Rahul#123456789
- Role: Standard user

Visitors can browse live matches without authentication.
Sign in to participate in predictions, fan chat and Ask the Match.
All match data is simulated.
