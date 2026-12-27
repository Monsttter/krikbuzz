# Authentication and admin controls

## Architecture and user table

Migration `007_auth_users` adds `users` with a stable UUID primary key, normalized email, display name, scrypt hash, `user`/`admin` role, active flag and timestamps. PostgreSQL enforces case-insensitive email uniqueness and normalized, nonempty values. Public signup can only insert `user`; it rejects extra fields such as `role`. There is no seeded administrator or automatic promotion. The UUID is suitable as a future prediction/chat foreign key.

The migration is additive and reversible. It has not been executed by this implementation task. Do not modify migrations 001–006. Existing match reads and read-only WebSocket subscriptions stay public.

## Password storage

Passwords are hashed with Node.js asynchronous `crypto.scrypt`, `N=32768`, `r=8`, `p=1`, a random 16-byte salt and a 64-byte derived key. Each stored hash is versioned and self-describes those fixed parameters. The approximate scrypt working set is 32 MiB; `maxmem` is 64 MiB. Password work is limited to two concurrent derivations and eight queued operations; requests beyond that receive a temporary 503 response.

Passwords must contain at least 12 Unicode code points and at most 128 code points/1024 UTF-8 bytes. Spaces and Unicode are accepted exactly as supplied. They are not trimmed or normalized. Comparison derives the key and uses `timingSafeEqual`; malformed encoded hashes fail as an invalid password. Unknown-account login uses a dummy hash verification. Plaintext passwords are never stored or logged.

## JWT access tokens

Configure `JWT_SECRET` with at least 32 high-entropy bytes encoded as hexadecimal or unpadded base64url. Generate a value with:

```powershell
node -e "process.stdout.write(require('node:crypto').randomBytes(48).toString('base64url'))"
```

Set `JWT_ISSUER` and `JWT_AUDIENCE` to deployment-specific fixed values. `JWT_ACCESS_TOKEN_TTL_SECONDS` defaults to 86400 (24 hours) and is bounded from 60 seconds to 24 hours. Missing or invalid secret configuration fails authentication closed with a sanitized 503; there is no development fallback secret.

Tokens use `jsonwebtoken` and HS256 only. Claims include `sub` (user UUID), `iss`, `aud`, `iat` and `exp`. Tokens contain no role or password data. Every protected request verifies signature/claims and loads the current active user and role from PostgreSQL, so role changes and account deactivation take effect immediately. This is an access-token-only design: logging out means deleting the client token; a stolen token remains usable until expiry or account deactivation. There are no refresh tokens or server-side revocation records.

## API contracts

`POST /api/auth/signup` accepts exactly:

```json
{"email":"fan@example.com","displayName":"Cricket Fan","password":"example-password-long-enough"}
```

Email is trimmed and lowercased; display name is trimmed and must be 1–80 characters without control characters. Password is preserved exactly. Success returns 201:

```json
{"user":{"id":"<uuid>","email":"fan@example.com","displayName":"Cricket Fan","role":"user","createdAt":"<ISO timestamp>"},"accessToken":"<JWT>","tokenType":"Bearer","expiresIn":86400}
```

Duplicate normalized email returns 409. This distinguishes an already-registered address and has an account-enumeration tradeoff; clients should show a generic account-exists message.

`POST /api/auth/login` accepts exactly `{ "email": "fan@example.com", "password": "..." }`. Success returns the same token and user shape with 200. Unknown, inactive and incorrect-password accounts all return the generic 401 `Invalid email or password`.

`GET /api/auth/me` requires `Authorization: Bearer <token>` and returns `{ "user": { ...safe user fields... } }`. Missing, malformed, invalid, expired or inactive-user tokens return 401. The access token is accepted only in the Authorization header, never in a query parameter.

All public user responses pass through an explicit runtime allowlist containing exactly `id`, `email`, `displayName`, `role` and `createdAt`. Login repository records also contain `passwordHash` and `isActive`, but those internal properties are never spread into response objects. Signup, login and `/me` use the same serialization boundary.

Database failures in authentication return a sanitized 503. Invalid JSON and oversized request bodies return 400 and 413 respectively. The Express JSON body limit is 16 KiB.

## Admin provisioning and simulation controls

There is no public admin signup. An operator provisions a new administrator interactively from the backend directory:

```powershell
npm run admin:create
```

The script asks for email and display name, requires typing `CREATE ADMIN`, then requests and confirms the password without echo. Credentials are not command-line arguments. A normalized email conflict stops with a message; it never promotes or changes an existing user. The script was not run during implementation.

`POST /api/admin/simulate` requires a current active admin token and accepts exactly one of:

```json
{"action":"start"}
```
```json
{"action":"stop"}
```
```json
{"action":"step"}
```

Start returns 202 and reports `running`; if another process owns the database lock it returns 409. Stop waits for in-flight work, prevents subsequent scheduled ticks and releases the advisory lock. It leaves the configured service restartable. A later start reacquires ownership and starts one loop; repeated start does not add another loop. Stop while already stopped is idempotent. Step while stopped temporarily acquires ownership, executes one serialized tick and releases ownership without starting the loop. A lifecycle command submitted while another lifecycle command is running is serialized behind it; an in-flight tick cannot overlap a step. Disabled configuration, another owner or a busy tick returns a conflict. No action writes scores directly, resets sequences, deletes history or bypasses delivery ingestion. The route has no unauthenticated variant. Simulation must also be enabled by server configuration (`SIMULATOR_ENABLED=true`); authenticated requests cannot override that setting.

The process signal handler uses a separate permanent shutdown operation. It waits for any active tick, releases ownership and marks that simulator instance permanently shut down; start and step are then rejected. Administrative stop does not set this permanent flag.

Controls act on the simulator service in this backend process. The PostgreSQL advisory lock prevents a second healthy process from owning the simulator. If the process stops, normal startup resumes only when `SIMULATOR_ENABLED=true`. Existing public `GET /api/matches/simulator/status` remains available.

## Rate limiting and limitations

Signup and login use bounded in-memory buckets keyed by direct socket IP and IP plus normalized email. Login allows 8 requests per account/IP and 60 per IP per 15 minutes. Signup allows 3 per account/IP and 20 per IP per hour. Expired entries are removed, storage is capped at 10,000 keys and 429 includes `Retry-After`. The backend does not trust arbitrary `X-Forwarded-For`; Express proxy trust remains disabled. If deployed behind a proxy, rate limits will see the proxy socket unless a deliberately configured trusted-proxy policy is added. This is appropriate only for the initial single-instance setup, not distributed enforcement.

Roles are currently `user` and `admin`. There is no MFA, email verification, password reset, refresh token, credential revocation list or distributed rate limiter. Future frontend work should keep access tokens in an appropriate client-side mechanism, send them only as bearer headers, and handle expiry/401 without logging tokens.

## Manual local migration and integration testing

Use only the dedicated local `krikbuzz_delivery_test` database on port 5433. The integration guard rejects other database names, hosts and ports. The empty dotenv path ensures the command runner does not load `backend/.env`; enter the local URL at the prompt:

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

The integration script runs the delivery, WebSocket, simulator and auth suites sequentially because they share simulator control tables. It creates and cleans only its own fixtures. Do not run against Supabase or `krikbuzz_test`.

## Safe manual API check

Start the backend with a configured database and generated JWT secret. To avoid writing the password into shell history, prompt for it as a secure string and expose it only in process memory for the request:

```powershell
$securePassword = Read-Host 'Password (12+ characters)' -AsSecureString
$passwordPtr = [IntPtr]::Zero
$passwordPtr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($securePassword)
try {
  $plainPassword = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($passwordPtr)
  $body = @{ email = 'fan@example.com'; displayName = 'Cricket Fan'; password = $plainPassword } | ConvertTo-Json
  $signup = Invoke-RestMethod http://localhost:4000/api/auth/signup -Method Post -ContentType 'application/json' -Body $body
  $headers = @{ Authorization = "Bearer $($signup.accessToken)" }
  Invoke-RestMethod http://localhost:4000/api/auth/me -Headers $headers
} finally {
  if ($passwordPtr -ne [IntPtr]::Zero) { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($passwordPtr) }
  $securePassword.Dispose()
  Remove-Variable plainPassword,body,signup,headers -ErrorAction SilentlyContinue
}
```

For an admin control, sign in as an operator-provisioned admin, then send `POST /api/admin/simulate` with `Authorization: Bearer <accessToken>` and a JSON body such as `{"action":"step"}`. Never put a password or token in a URL or log output.

The auth integration suite includes the administrator lifecycle regression against a unique controlled fixture: start, wait for a committed delivery, stop and confirm the sequence stays still, step exactly once while stopped, restart and observe another delivery, then stop and compare the stored sequence with delivery count. Run it with the guarded local integration command above after migration 007 is applied.

For a manual control check after provisioning an admin and starting the backend with `SIMULATOR_ENABLED=true`:

```powershell
$adminPasswordSecure = Read-Host 'Admin password' -AsSecureString
$adminPasswordPtr = [IntPtr]::Zero
try {
  $adminPasswordPtr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($adminPasswordSecure)
  $adminPassword = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($adminPasswordPtr)
  $loginBody = @{ email = 'admin@example.com'; password = $adminPassword } | ConvertTo-Json
  $adminLogin = Invoke-RestMethod http://localhost:4000/api/auth/login -Method Post -ContentType 'application/json' -Body $loginBody
  $adminHeaders = @{ Authorization = "Bearer $($adminLogin.accessToken)" }
  Invoke-RestMethod http://localhost:4000/api/admin/simulate -Method Post -ContentType 'application/json' -Headers $adminHeaders -Body (@{ action = 'stop' } | ConvertTo-Json)
  Invoke-RestMethod http://localhost:4000/api/admin/simulate -Method Post -ContentType 'application/json' -Headers $adminHeaders -Body (@{ action = 'step' } | ConvertTo-Json)
  Invoke-RestMethod http://localhost:4000/api/admin/simulate -Method Post -ContentType 'application/json' -Headers $adminHeaders -Body (@{ action = 'start' } | ConvertTo-Json)
  Invoke-RestMethod http://localhost:4000/api/matches/simulator/status
  Invoke-RestMethod http://localhost:4000/api/admin/simulate -Method Post -ContentType 'application/json' -Headers $adminHeaders -Body (@{ action = 'stop' } | ConvertTo-Json)
} finally {
  if ($adminPasswordPtr -ne [IntPtr]::Zero) { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($adminPasswordPtr) }
  $adminPasswordSecure.Dispose()
  Remove-Variable adminPassword,loginBody,adminLogin,adminHeaders -ErrorAction SilentlyContinue
}
```
