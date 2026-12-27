# Phase 5A: predictions and leaderboards

## Requirements and implementation decisions

Confirmed hackathon requirements: predict the total runs in the next over using exactly the ordered buckets `0-5`, `6-10`, and `11+`; accept one prediction per user, match, innings, and over before that over starts; award 10 points for an exact bucket, 3 for an adjacent bucket, and 0 otherwise; retain predictions and show live match and global leaderboards.

Implementation decisions: rounds are materialized when the first user submits, rather than opened by a read request. Public innings and over numbers are one-based. Only live T20 and ODI innings with a configured innings or match over limit are eligible because those are the formats handled by the current delivery scoring engine. Match data kind (`genuine` or `simulated`) is preserved in discovery responses. Frontend-only SAMPLE fixtures are not prediction targets. The application does not create opportunities or historical outcomes for aggregate-only past overs.

The frontend mock's 50 point reward and fan percentages are illustrative and are not used. Pre-match winner polls are out of scope. No time-based cutoff is used.

## Database schema (migration 008)

`prediction_rounds` stores one target over per `(match_id, innings_id, target_over)` and its lifecycle: `open`, `locked`, `settled`, or `voided`. It references both the match and its innings with a composite foreign key. On first delivery, `first_delivery_id` references the exact delivery and match. Settled rounds store `actual_runs` and the actual bucket; voided rounds store a reason and never store an outcome.

`predictions` stores one user bucket per round, enforced by `UNIQUE(round_id, user_id)`. It stores `pending`, `settled`, or `voided`, the settlement classification (`exact`, `adjacent`, `incorrect`), awarded points, and server-generated timestamps. CHECK constraints restrict buckets, points, results, and lifecycle fields. Restrictive foreign keys preserve audit history and require explicit Phase 5A rollback before removing users or match history.

Leaderboard totals are derived from settled prediction rows; there are no duplicated aggregate counters. Indexes cover match/round lookup, locked-round recovery, per-user history, and settled rows by round.

## Eligibility and lifecycle

The current opportunity is the next over only. Before an innings' first delivery it is over 1. During an over it is the following over. At an over boundary it is the imminent next over until that over's first attempt commits. For aggregate-only baselines with no delivery rows, legal-ball count distinguishes an over already in progress from the next over; e.g. a baseline at 17.2 exposes over 19, never an invented over-18 history. No opportunity is returned for an inactive or completed innings, completed/abandoned match, unsupported format, or target beyond the over limit.

Prediction submission locks the match row `FOR UPDATE`, then the innings row, computes eligibility from committed innings and delivery state, creates/locks the round, and inserts the user's prediction in one transaction. Delivery ingestion already locks the match row first and the innings row second. This shared order makes delivery start and prediction submission serialize. If submission commits first it is accepted; if the first delivery commits first, the requested target is stale/locked and submission returns 409. Accepted predictions cannot be edited or replaced.

The first committed delivery attempt for the target over locks its round. Wides and no-balls count as attempts and lock the round even though legal-ball count does not advance. A later over is not made eligible until the current over's first delivery exists, and no distant future target can be submitted.

## Settlement, cancellation, and recovery

Over runs are the sum of persisted `batter_runs + extra_runs` for that exact match, innings, and over. Illegal attempts contribute their runs but not legal-ball count. A normal over settles after six legal deliveries, regardless of extra illegal attempts. A started over settles early if its innings legitimately ends, including all-out or a successful chase, provided the target over's delivery positions are contiguous from its first persisted event and the stored first-delivery reference matches. An unstarted target is voided if its innings ends. An abandoned match voids unresolved rounds. Incomplete or unverifiable histories are voided; aggregate totals are never used to synthesize per-over runs.

Delivery insertion, score/innings changes, round lock/settlement/void, awarded points, and match state commit in the existing delivery transaction. That makes completed settlement atomic with the authoritative cricket event. Settlement updates only pending prediction rows and only locked rounds, so retries do not award twice. At backend startup, `recoverPredictionRounds()` locks match rows and reconciles any eligible locked/open rounds left by prior state, using the same idempotent settlement path. A failed recovery is logged without blocking API availability; it is retried on the next process restart. The prediction service does not add network work to the delivery commit path.

## API contracts

All match identifiers are public `external_key` values such as `demo`; database UUIDs are not returned.

### Current opportunity (guest or signed-in user)

`GET /api/matches/:matchKey/predictions/current`

```json
{
  "matchKey": "demo",
  "dataKind": "simulated",
  "opportunity": {
    "innings": 2,
    "over": 19,
    "buckets": ["0-5", "6-10", "11+"],
    "status": "open",
    "existingPrediction": null,
    "settlement": null
  }
}
```

`opportunity` is `null` when there is no eligible target. A valid Bearer token adds the authenticated user's existing pick; a missing token is allowed. Invalid supplied credentials return 401. Actual results are included only for a settled round.

### Submit a prediction (authenticated)

`POST /api/matches/:matchKey/predictions`

```json
{ "innings": 1, "over": 5, "bucket": "6-10" }
```

Successful response (201):

```json
{ "matchKey": "demo", "prediction": { "innings": 1, "over": 5, "bucket": "6-10", "status": "pending" } }
```

Missing authentication returns 401; malformed body/bucket returns 400; unknown match returns 404; stale, inactive, already locked, or already submitted target returns 409; bounded in-process submission rate limit returns 429. Clients cannot provide user ID, deadline, settlement, result, or points.

### Private user history (authenticated)

`GET /api/predictions/me?limit=25&offset=0`

The response is `{ "predictions": [...], "limit": 25, "offset": 0 }`. Each row contains `matchKey`, `innings`, `over`, `bucket`, prediction `status`, `roundStatus`, nullable settlement `result`, nullable `awardedPoints`, `actualRuns`, `actualBucket`, `createdAt`, and `settledAt`. Actual runs and bucket are null until settled and remain null for voided rows. `limit` is 1–100; `offset` is 0–10000. Unknown query keys or invalid bounds return 400.

### Match leaderboard (guest)

`GET /api/matches/:matchKey/leaderboard?limit=25&offset=0`

### Global leaderboard (guest)

`GET /api/leaderboard?limit=25&offset=0`

Both return `{ "scope": {"type":"match","matchKey":"demo"}, "entries": [...], "limit": 25, "offset": 0 }` (global scope is `{ "type": "global" }`). Entries expose only `rank`, `displayName`, `points`, `settledPredictions`, `exactPredictions`, and `adjacentPredictions`. Ties share competition rank (`1, 1, 3`); within a rank, display ordering is stable by case-insensitive display name then user UUID. Pagination is bounded and deterministic. Unknown match keys return 404.

## Security and limitations

Prediction submission and private history reuse active-user JWT validation. Public reads do not return email, authentication data, or internal match IDs. Queries are parameterized; request bodies use the app's 16 KiB JSON limit; submitted options and page bounds are validated. Submission rate limiting uses the existing bounded in-memory limiter pattern (20 per user and 60 per socket IP per minute); it is single-process and is not distributed enforcement. Phase 5B should keep the bearer token in the existing secure same-origin adapter and document/apply CSRF protections if cookie-authenticated mutation is added.

The current engine only persists T20/ODI deliveries and has no match-abandonment API. If a match is marked abandoned through another authorized lifecycle path, startup recovery voids unresolved rounds. No player statistics, historical over totals, SAMPLE records, fan shares, or pre-match polls are generated.

## Testing

`npm test` covers run bucket boundaries and all nine scoring matrix cells without a database. `npm run test:integration` includes prediction tests and requires migrations 001–008 on the dedicated local `krikbuzz_delivery_test` database at port 5433. The existing integration safety guard refuses other database names or remote hosts and requires `DOTENV_CONFIG_PATH` to point to an empty temporary file; never use `backend/.env`. The integration suite covers concurrent duplicate submissions, delivery lock behavior for wides/no-balls, next-over discovery, scoring/leaderboard ties, successful-chase early settlement, voiding an unstarted target, and idempotent recovery. Manual PostgreSQL verification is still required where the dedicated database is unavailable.

From `backend/` in PowerShell, use the guarded local database only:

```powershell
$emptyDotenv = Join-Path $env:TEMP 'krikbuzz-delivery-empty.env'
[System.IO.File]::WriteAllText($emptyDotenv, '')
$env:DOTENV_CONFIG_PATH = $emptyDotenv
$env:DATABASE_URL = Read-Host 'Paste the local krikbuzz_delivery_test connection string'
$env:KRIKBUZZ_DELIVERY_TEST_DATABASE_URL = $env:DATABASE_URL
if ($env:DATABASE_URL -notmatch '^postgres(?:ql)?://[^/@]+@(?:localhost|127\.0\.0\.1):5433/krikbuzz_delivery_test(?:\?.*)?$') { throw 'Refusing a non-dedicated local test database URL' }

npm run migrate:up
npm test
npm run test:integration

Remove-Item Env:DATABASE_URL
Remove-Item Env:KRIKBUZZ_DELIVERY_TEST_DATABASE_URL
Remove-Item Env:DOTENV_CONFIG_PATH
Remove-Item -LiteralPath $emptyDotenv
```

The migration command applies all pending migrations to the explicitly entered target. Do not enter a remote URL or the `krikbuzz_test` database.
