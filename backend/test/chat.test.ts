import assert from 'node:assert/strict'
import test from 'node:test'
import { ChatRateLimitStore } from '../src/middleware/chat-rate-limit'
import { moderateWithTimeout, UnconfiguredChatModerationProvider } from '../src/services/chat-moderation'
import { parseChatHistoryQuery, parseChatSubmission } from '../src/utils/chat-validation'

const idempotencyKey = '550e8400-e29b-41d4-a716-446655440000'

test('chat submission normalizes plain text, accepts Unicode code points, and rejects invalid bodies', () => {
  assert.deepEqual(parseChatSubmission({ idempotencyKey, text: '  hi\r\nthere  ' }), { idempotencyKey, text: 'hi\nthere' })
  assert.equal([...parseChatSubmission({ idempotencyKey, text: '🏏'.repeat(280) }).text].length, 280)
  assert.throws(() => parseChatSubmission({ idempotencyKey, text: '  ' }), (error: unknown) => Boolean(error && typeof error === 'object' && 'status' in error && error.status === 400))
  assert.throws(() => parseChatSubmission({ idempotencyKey, text: '🏏'.repeat(281) }), /cannot exceed 280/)
  assert.throws(() => parseChatSubmission({ idempotencyKey, text: 'hi', authorId: 'other-user' }), /only idempotencyKey and text/)
  assert.throws(() => parseChatSubmission({ idempotencyKey: 'bad', text: 'hi' }), /idempotencyKey must be a UUID/)
})

test('chat history cursors are bounded, exclusive and mutually exclusive', () => {
  assert.deepEqual(parseChatHistoryQuery({}), { limit: 50, after: null, before: null })
  assert.deepEqual(parseChatHistoryQuery({ limit: '20', after: '8' }), { limit: 20, after: '8', before: null })
  assert.deepEqual(parseChatHistoryQuery({ before: '9223372036854775807' }), { limit: 50, after: null, before: '9223372036854775807' })
  assert.throws(() => parseChatHistoryQuery({ limit: '101' }), /between 1 and 100/)
  assert.throws(() => parseChatHistoryQuery({ after: '1', before: '2' }), /cannot be used together/)
  assert.throws(() => parseChatHistoryQuery({ offset: '1' }), /Unknown query parameter/)
})

test('rolling chat limiter allows five, rejects sixth, and expires an attempt at the exact ten-second boundary', () => {
  const limiter = new ChatRateLimitStore()
  for (let attempt = 0; attempt < 5; attempt += 1) assert.equal(limiter.consume('user-a', 100).allowed, true)
  assert.deepEqual(limiter.consume('user-a', 100), { allowed: false, retryAfterSeconds: 10 })
  assert.equal(limiter.consume('user-a', 10_100).allowed, true)
  assert.equal(limiter.consume('user-b', 100).allowed, true)
})

test('rolling limiter is concurrency-safe and bounds retained user keys', async () => {
  const limiter = new ChatRateLimitStore(1)
  const concurrent = await Promise.all(Array.from({ length: 12 }, async () => limiter.consume('same-user', 1_000)))
  assert.equal(concurrent.filter((decision) => decision.allowed).length, 5)
  assert.equal(limiter.consume('other-user', 1_000).allowed, false)
  assert.equal(limiter.size, 1)
  assert.equal(limiter.consume('other-user', 11_000).allowed, true)
  assert.equal(limiter.size, 1)
})

test('moderation decisions are sanitized, failures and timeouts fail closed', async () => {
  const rejection = await moderateWithTimeout({ moderate: async () => ({ status: 'rejected', category: 'inappropriate' }) }, 'bad')
  assert.deepEqual(rejection, { status: 'rejected', category: 'inappropriate' })
  assert.deepEqual(await moderateWithTimeout(new UnconfiguredChatModerationProvider(), 'text'), { status: 'unavailable' })
  assert.deepEqual(await moderateWithTimeout({ moderate: async () => { throw new Error('private provider detail') } }, 'text'), { status: 'unavailable' })
  assert.deepEqual(await moderateWithTimeout({ moderate: () => new Promise(() => undefined) }, 'text', 5), { status: 'unavailable' })
})
