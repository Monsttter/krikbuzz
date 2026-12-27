# Persistent match simulator

## Architecture and ownership

`PersistentMatchSimulator` runs as an internal service inside the backend process. It has no start/stop/write HTTP endpoint. The safe default is `SIMULATOR_ENABLED=false`. When enabled, it acquires a PostgreSQL session advisory lock and keeps that connection for the worker lifetime. The lock is database-wide, so a second backend process waits rather than independently advancing matches. Delivery and lifecycle writes still use their own short transactions.

Migration `006_simulator_state` is required before enabling the simulator. It is additive and reversible, and must be applied manually with the other migrations. It marks only the known `demo` identity as managed when its T20 teams, live state, aggregate scores, active innings and empty delivery history match the expected baseline. It does not add deliveries or historical player identities. Previous migrations 001–005 are unchanged.

The migration adds:

- `matches.simulator_managed` and a per-simulator match number, with a partial unique index allowing only one active managed match.
- Optional `players.team_id` and stable `simulator_player_key` values for synthetic roster members.
- A singleton control row pointing to the current match and next successor number.
- Per-innings persisted batting/bowling selection state and a pending-delivery record.

Synthetic roster names use the form `Australia Simulated Player 1`; these are simulator identities and do not assert a verified real-world lineup. They are stable and idempotent across restarts. Player roster and delivery state are not professional scorecard analytics.

## Configuration and start

Defaults from [`backend/.env.example`](../backend/.env.example):

```text
SIMULATOR_ENABLED=false
SIMULATOR_DELIVERY_INTERVAL_MS=2000
SIMULATOR_INNINGS_BREAK_MS=3000
SIMULATOR_MATCH_BREAK_MS=5000
SIMULATOR_MAX_CONSECUTIVE_ILLEGAL=4
```

Set `SIMULATOR_ENABLED=true` in the backend process environment only after migration 006 has been applied to the intended database. Start the backend normally with `npm run dev` or `npm start`. The simulator is internal and has no public control endpoint. Its public read-only discovery route is `GET /api/matches/simulator/status`, which returns the current external match key, status, simulator match number, configured enablement and service status.

For local PowerShell use, with the backend directory selected and an already configured database URL in the process environment:

```powershell
$env:SIMULATOR_ENABLED = 'true'
$env:SIMULATOR_DELIVERY_INTERVAL_MS = '2000'
$env:SIMULATOR_INNINGS_BREAK_MS = '3000'
$env:SIMULATOR_MATCH_BREAK_MS = '5000'
npm run dev
```

Observe current match discovery and REST state:

```powershell
Invoke-RestMethod http://localhost:4000/api/matches/simulator/status
Invoke-RestMethod http://localhost:4000/api/matches/demo
Invoke-RestMethod http://localhost:4000/api/matches/demo/balls?since=0&limit=20
```

To observe actual delivery broadcasts, open a browser developer console and run:

```javascript
const live = new WebSocket('ws://localhost:4000/ws?matchId=demo&since=0');
live.onmessage = ({ data }) => console.log(JSON.parse(data));
```

Admin `stop` is restartable: it prevents future ticks, waits for any in-flight delivery/state update, and releases the session advisory lock. A later admin `start` reacquires that lock and starts exactly one loop. Repeated start while running does not add another loop; repeated stop while stopped is idempotent. Admin `step` while stopped takes the advisory lock temporarily, performs one serialized simulator tick through the existing ingestion engine, releases the lock and remains stopped. It returns a conflict if the simulator is disabled, another process owns the lock, or a tick is already active.

Stop the backend with Ctrl+C for permanent application shutdown. The signal handler uses a separate permanent shutdown operation: it prevents new simulator work, waits for in-flight work, releases the advisory lock, closes WebSocket subscriptions and then closes the PostgreSQL pool. That simulator instance cannot be restarted after permanent shutdown. Administrative stop does not set this permanent state.

## Outcomes and delivery persistence

The weighted generator is pure and accepts an injectable random source for deterministic tests. The initial configured outcome weights sum to 100: dot 30, single 32, two 10, three 2, four 12, six 5, wicket 5, wide 2, no-ball 1, bye 0.5 and leg-bye 0.5. These are simulation weights, not factual statistics. Wides and no-balls are illegal attempts; byes and leg-byes are legal in this model. Wickets use supported caught dismissals against a selected striker. No penalty events, DLS, super overs or Test logic are generated.

The simulator calls the existing `ingestDelivery()` for every delivery. That remains the only scorer and source of score snapshots, sequence allocation, innings completion and match results. After four consecutive illegal events, the next generated attempt is restricted to the supported legal outcomes; this bound is persisted in innings state.

Before ingestion, the simulator writes one pending payload with a UUID idempotency key and its next player-selection state. If a request’s outcome is uncertain, restart reads and retries that exact payload. Ingestion returns the original committed delivery for an identical retry, without another score update or WebSocket broadcast. Only after ingestion returns does the simulator save the post-event player state and clear the pending row. If the process stops between those operations, the pending event can be safely retried.

## Demo baseline and match lifecycle

The demo resumes at India 156/4 after 104 legal balls, chasing 201. Its prior four dismissals and prior deliveries remain unknown. The simulator marks its player state `reduced_fidelity`, starts future batter/bowler selection from the synthetic roster, and does not create historical events or player statistics. First-innings extras remain unknown until new ingestion behavior can determine them; the current chase preserves the persisted extras aggregate.

For a newly created match, the service creates a simulated T20 match, a zeroed first innings with known extras set to zero, and initial roster state in one transaction. It alternates batting order across successors while reusing the same two teams and competition. The existing engine ends innings on all-out, legal-ball limit or successful chase. `activateChaseInnings()` creates the second innings and target. The engine determines the result, including a tie or defending-team win.

Completed records and their deliveries remain stored. A transaction locks the singleton control row, inserts the successor with a unique public `external_key` (`sim-t20-000001`, etc.), creates its first innings and player state, and advances the control pointer. A restart therefore resumes an active match or sees the committed successor; repeated startup does not create another one.

`demo` remains accessible after completion. Clients can discover the current managed match by polling `/api/matches/simulator/status`; this phase does not add a match-lifecycle WebSocket event or switch the frontend. Delivery WebSocket messages remain the existing protocol and contain only actual committed deliveries. Innings transitions and match creation do not consume delivery sequences or produce fake ball events.

## Cadence, recovery and limitations

The loop awaits each tick before scheduling the next, so it cannot overlap its own work. The target is one attempt every two seconds during healthy operation; configurable processing delays and database time can make observed cadence slower. Errors are logged by safe error code and retried with exponential delay capped at ten seconds. This is not a hard real-time promise during database failure or downtime.

The worker ownership lock is database-wide while its PostgreSQL session remains connected. If the session is lost, PostgreSQL releases the lock; callers should treat a database outage as a possible worker handoff. Start and step report a conflict when another process currently owns the lock. The simulator has no Redis coordination and is not a multi-region deployment design. It deliberately generates limited-overs events only.

## Manual local migration and integration testing

Do not run these commands against Supabase or `krikbuzz_test`. Use only the dedicated local `krikbuzz_delivery_test` database on port 5433. The integration guard enforces a loopback host, database name and port. Set an empty dotenv path and enter the local connection URL at the prompt so `backend/.env` is not used:

```powershell
Set-Location .\backend
$dotenvTemp = Join-Path $env:TEMP 'krikbuzz-empty-test.env'
[System.IO.File]::WriteAllText($dotenvTemp, '')
$env:DOTENV_CONFIG_PATH = $dotenvTemp
$env:DATABASE_URL = Read-Host 'Local krikbuzz_delivery_test connection string'
$env:KRIKBUZZ_DELIVERY_TEST_DATABASE_URL = $env:DATABASE_URL
npm run migrate:up
npm run test:integration
Remove-Item Env:DATABASE_URL
Remove-Item Env:KRIKBUZZ_DELIVERY_TEST_DATABASE_URL
Remove-Item Env:DOTENV_CONFIG_PATH
Remove-Item $dotenvTemp
```

Migration 006’s down operation is available through `npm run migrate:down`, but rollback removes simulator state tables and should be used only when intentionally reverting this phase. Integration fixtures are uniquely named and cleaned up in `finally` blocks. The suite is database-backed and was not run as part of implementation verification.
