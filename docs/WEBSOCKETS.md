# Match WebSocket API

The backend accepts read-only match subscriptions at `ws://localhost:4000/ws?matchId=demo&since=0`. `matchId` is the public match `external_key`; `since` is the last sequence the client has successfully processed and defaults to `0`. The endpoint accepts exactly these two query parameters. A missing match returns HTTP 404 during upgrade, a malformed request returns 400, a disallowed browser Origin returns 403, and a cursor ahead of the persisted match sequence returns 409. Origin checks constrain browser origins; they do not authenticate a client.

## Server messages

`subscribed` starts the stream and identifies its replay boundary:

```json
{"type":"subscribed","matchId":"demo","since":0,"replayThrough":12}
```

Each `ball` carries the persisted delivery and its own historical score snapshot. The event sequence is `seq`; cricket overs are formatted from legal balls, not decimal arithmetic. A missing historical snapshot stays `null`.

```json
{"type":"ball","matchId":"demo","seq":13,"ball":{"inningsNumber":2,"overNumber":3,"deliveryInOver":2,"batterRuns":4,"extraRuns":0,"extraType":null,"isLegalDelivery":true,"batter":null,"bowler":null,"wicketType":null,"dismissedPlayer":null,"occurredAt":"2026-12-27T12:00:00.000Z"},"score":{"runs":160,"wickets":4,"legalBalls":105,"extras":{"wides":6,"noBalls":1,"byes":0,"legByes":3},"overs":"17.3"}}
```

`replay_complete` means the server delivered through the announced fixed boundary, after which it has caught up any newer committed rows it observed:

```json
{"type":"replay_complete","matchId":"demo","throughSequence":12,"lastSentSequence":12}
```

Errors use `{"type":"error","code":"...","message":"..."}`. Unsupported client commands close with policy code 1008. Slow consumers close with 1013. Clients should reconnect using the greatest contiguous `seq` they have processed, not the greatest event they merely received.

## Ordering and delivery behavior

PostgreSQL deliveries remain authoritative. A subscription is registered with its match room before replay begins. It captures a replay boundary, pages persisted rows in ascending sequence order, emits `replay_complete`, and then drains newer rows. Notifications only wake the dispatcher; they do not carry the broadcast payload. The serialized dirty-flag drain catches notifications received while a query or replay is active and suppresses already-sent sequences. Missing sequence rows fail the subscription instead of silently skipping history.

The ingestion service publishes a process-local notification only after successful PostgreSQL commit. Duplicate idempotent requests and rollbacks publish nothing. Notification failures are isolated from the committed write. A periodic reconciliation query (default 5 seconds) recovers missed in-process notifications; this adds bounded polling/database work and is not a production latency guarantee. This implementation is single-instance: it does not coordinate rooms across multiple backend processes.

Ping/pong heartbeat defaults to 30 seconds. Defaults also cap total connections (500), per-match connections (100), replay pages (100), inbound message bytes (1 KiB), and buffered outbound bytes (256 KiB). These can be configured with `WS_ALLOWED_ORIGINS`, `WS_HEARTBEAT_INTERVAL_MS`, `WS_MAX_CONNECTIONS`, `WS_MAX_ROOM_CONNECTIONS`, `WS_REPLAY_PAGE_SIZE`, `WS_MAX_PAYLOAD_BYTES`, `WS_MAX_BUFFERED_BYTES`, and `WS_RECONCILE_INTERVAL_MS`. Set `WS_RECONCILE_INTERVAL_MS=0` to disable reconciliation.

## Manual local integration tests (PowerShell)

Run only against the already-migrated dedicated local `krikbuzz_delivery_test` database on port 5433. The test guard rejects other database names, non-loopback hosts, and other ports. Create an empty temporary dotenv file so the runner does not load `backend/.env`; provide the local connection string at the prompt rather than placing it in a command history:

```powershell
Set-Location .\backend
$dotenvTemp = Join-Path $env:TEMP 'krikbuzz-empty-test.env'
[System.IO.File]::WriteAllText($dotenvTemp, '')
$env:DOTENV_CONFIG_PATH = $dotenvTemp
$env:DATABASE_URL = Read-Host 'Local krikbuzz_delivery_test connection string'
$env:KRIKBUZZ_DELIVERY_TEST_DATABASE_URL = $env:DATABASE_URL
npm run test:integration
Remove-Item Env:DATABASE_URL
Remove-Item Env:KRIKBUZZ_DELIVERY_TEST_DATABASE_URL
Remove-Item Env:DOTENV_CONFIG_PATH
Remove-Item $dotenvTemp
```

The integration suite creates unique fixtures and deletes them in `finally` cleanup. It reports a local commit-to-client latency observation; it does not establish production-scale performance. Do not point the test variables at Supabase or `krikbuzz_test`.
