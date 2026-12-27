# Delivery engine testing

`npm test` runs database-independent delivery, prediction scoring, cursor, and error-sanitization tests. `npm run test:integration` is a separate suite and skips when `KRIKBUZZ_DELIVERY_TEST_DATABASE_URL` is unset.

The integration suite refuses non-loopback hosts, databases other than `krikbuzz_delivery_test`, ports other than 5433, and a missing/nonempty `DOTENV_CONFIG_PATH`. It expects migrations 001–008 to have been applied manually to that dedicated disposable database. It creates uniquely keyed fixtures, tests delivery transactions, prediction lifecycle/settlement and read replay, and deletes only the fixtures it created. It does not target the seeded `krikbuzz_test` database or the demo match.

Example PowerShell setup and run (from the backend directory):

```powershell
# Create the dedicated database once; createdb prompts for the local role password.
createdb --host 127.0.0.1 --port 5433 --username krikbuzz krikbuzz_delivery_test

$emptyDotenv = Join-Path $env:TEMP 'krikbuzz-delivery-empty.env'
[System.IO.File]::WriteAllText($emptyDotenv, '')
$env:DOTENV_CONFIG_PATH = $emptyDotenv
$env:DATABASE_URL = Read-Host 'Paste the local krikbuzz_delivery_test connection string'
$env:KRIKBUZZ_DELIVERY_TEST_DATABASE_URL = $env:DATABASE_URL
if ($env:DATABASE_URL -notmatch '^postgres(?:ql)?://[^/@]+@(?:localhost|127\.0\.0\.1):5433/krikbuzz_delivery_test(?:\?.*)?$') { throw 'Refusing a non-dedicated local test database URL' }

npm run migrate:up
npm run test:integration

Remove-Item Env:DATABASE_URL
Remove-Item Env:KRIKBUZZ_DELIVERY_TEST_DATABASE_URL
Remove-Item Env:DOTENV_CONFIG_PATH
Remove-Item -LiteralPath $emptyDotenv
```

Do not point this suite at the existing demo database. It intentionally creates and removes isolated fixture records, so the dedicated database name and loopback guard are mandatory.


## Chat tests (Phase 6A)

`npm test` includes database-independent chat validation, rolling-window rate-limit, concurrency, and moderation timeout tests. `npm run test:integration` also includes `test/chat.integration.test.ts` and expects migration 009 to be applied to the dedicated `krikbuzz_delivery_test` database. The chat integration suite is guarded by `KRIKBUZZ_DELIVERY_TEST_DATABASE_URL` plus an empty `DOTENV_CONFIG_PATH` and refuses non-loopback hosts, other database names, or ports. It creates isolated random fixtures and removes only those fixtures; do not point it at `krikbuzz_test` or a remote database.

For an approved local integration run from `backend` in PowerShell, create an empty dotenv file and set an explicit local-only connection string without reading `backend/.env`:

```powershell
$emptyDotenv = Join-Path $env:TEMP 'krikbuzz-chat-empty.env'
[System.IO.File]::WriteAllText($emptyDotenv, '')
$env:DOTENV_CONFIG_PATH = $emptyDotenv
$env:DATABASE_URL = Read-Host 'Paste the local krikbuzz_delivery_test connection string'
$env:KRIKBUZZ_DELIVERY_TEST_DATABASE_URL = $env:DATABASE_URL
if ($env:DATABASE_URL -notmatch '^postgres(?:ql)?://[^/@]+@(?:localhost|127.0.0.1):5433/krikbuzz_delivery_test(?:\?.*)?$') { throw 'Refusing a non-dedicated local test database URL' }
npm run migrate:up
npm run test:integration
Remove-Item Env:DATABASE_URL
Remove-Item Env:KRIKBUZZ_DELIVERY_TEST_DATABASE_URL
Remove-Item Env:DOTENV_CONFIG_PATH
Remove-Item -LiteralPath $emptyDotenv
```