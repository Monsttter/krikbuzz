# Project history and verification evidence

This file preserves useful information from the former `PHASE_*.md` snapshots. Counts below belong to the phase record that reported them; they are not all current results. Dates, raw artifacts and individual operator identities were not present in the source notes and are intentionally not invented.

## Phase 4B — frontend/backend integration

- The frontend moved to a same-origin Next.js HTTP adapter with direct browser WebSocket subscriptions. Backend errors remain visible; backend pages do not fall back to frontend fixtures.
- Match consumers share one reference-counted socket per match and sequence replay. Score views use authoritative post-delivery snapshots; stale REST responses do not overwrite newer accepted events.
- Authentication uses the server-side Next adapter and HttpOnly cookie. The browser does not receive the backend bearer token.
- Phase notes list manual browser checks for match navigation, live updates, responsive pages, authentication, and fixture isolation. They explicitly state that browser reload behavior was not reproduced in a local Krikbuzz browser session; the checklist was not evidence of a completed browser acceptance run.
- Older Phase 4B notes called predictions, chat and Ask unavailable. Those statements are superseded by the current implementations documented in this repository.

## Phase 5B — prediction and leaderboard frontend integration

- The history 404 correction was an Express mount mismatch: the router needed `/predictions/me` under the existing `/api` mount. A later integration test added HTTP coverage for guest 401, authenticated empty history, pagination and private-field exclusion.
- The client binds a submission to the displayed `(matchKey, innings, over)` and only treats the validated backend 201 response as accepted. History cache keys include the signed-in user; transient failures have bounded retries, while permanent client errors do not.
- The phase note reported frontend unit tests **29/29**, frontend TypeScript check and production build passed, backend build passed and backend unit tests **44/44**. The database-backed HTTP integration case was added but was not run in that correction.
- Those counts are historical. The current hygiene run in this workspace reported frontend **46/46** and backend **85/85** unit tests. Its Next.js production build could not fetch Google Fonts in the restricted environment. Database integration and provider requests were not rerun in this hygiene pass.

## Phase 6B.2/6C — moderation and Fan Zone

- Moderation is fail-closed; approved chat is persisted and published after commit. Chat history subscribes before its initial latest-page read, buffers a bounded set of live frames, merges by message ID/room sequence and performs HTTP `after` reconciliation after history load and successful replay. Older history uses `before`; no healthy-socket chat polling is required.
- The original moderation smoke set had 15 cases. A multilingual correction added 10 separate balanced evaluation cases without changing the original set. The first operator run reported 14/15, with a Hinglish abuse false negative; a later project report gives moderation **25/25**.
- The original Phase 6C note predates Phase 7 and says commentary and Ask were not implemented. That claim is superseded. Current commentary and Ask boundaries are documented in [AI](AI.md) and [Architecture](../ARCHITECTURE.md).

## Phase 7 — commentary and Ask

- The implementation uses post-commit delivery facts and an allowlisted AI-selected style. Server-owned templates render cricket outcomes/scores; deterministic fallback is used when selection is invalid or unavailable. This is AI-assisted templating, not unrestricted AI-authored commentary.
- Commentary history uses persisted records and reconnect reconciliation. Ask uses bounded match facts, server-computed calculations and conservative output validation; neither provides a guarantee of semantic correctness.
- Initial Phase 7 documentation said its real provider product smoke and database-backed integration suite were not run in that implementation. Later operator reports in the project conversation reported real Ollama commentary smoke **16/16**, Ask smoke **11/11**, analytical grounding **2/2**, and moderation **25/25**. These were operator-reported; this documentation pass did not rerun provider calls.

## Later reported verification

The operator reported a later Phase 8A.4 run with backend unit tests **85/85**, backend integration tests **44/44**, frontend tests **42/42**, frontend production build passed, Ollama commentary **16/16**, Ask **11/11**, analytical grounding **2/2** and moderation **25/25**. The current frontend suite includes additional offline/reconnect tests and reports **46/46**. Current hygiene verification did not run database integration or real AI requests.

For reproducible current checks, use the root README command sections. For local integration testing, use [Delivery testing](DELIVERY_TESTING.md) and its dedicated database guard. Historical counts do not replace a fresh run against the submission checkout.
