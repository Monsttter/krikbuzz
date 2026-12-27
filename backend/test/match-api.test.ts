import assert from 'node:assert/strict'
import test from 'node:test'
import { formatOvers, makeBallPage, makeCommentaryCursor, mapCommentaryDeliveryPosition, parseCommentaryCursor } from '../src/utils/match-mapping'
import { handleApiError } from '../src/middleware/api-error'

test('formats overs from legal-ball integer counts', () => {
  assert.equal(formatOvers(0), '0')
  assert.equal(formatOvers(104), '17.2')
  assert.equal(formatOvers(120), '20')
})

test('paginates ascending ball sequences and advances only to the last returned row', () => {
  const page = makeBallPage(
    [{ sequence: 11 }, { sequence: 12 }, { sequence: 13 }],
    10,
    2,
    13,
  )
  assert.deepEqual(page, {
    balls: [{ sequence: 11 }, { sequence: 12 }],
    nextSince: 12,
    hasMore: true,
    lastSequence: 13,
  })
  assert.throws(() => makeBallPage([{ sequence: 12 }, { sequence: 11 }], 10, 2, 12), /strictly ordered/)
})

test('commentary cursor round-trips timestamp and UUID and rejects malformed data', () => {
  const occurredAt = '2026-12-27T12:00:00.000Z'
  const id = 'f8bf7e95-bf11-4f6c-8ced-dc96f843e4bc'
  const cursor = makeCommentaryCursor(occurredAt, id)
  assert.deepEqual(parseCommentaryCursor(cursor), { occurredAt, id })
  assert.equal(parseCommentaryCursor('not-a-cursor'), null)
})

test('commentary delivery metadata uses stored one-based event positions and omits unavailable positions', () => {
  assert.deepEqual(mapCommentaryDeliveryPosition({ delivery_sequence: '8', innings_number: 2, over_number: 3, delivery_in_over: 5,
    batter_name: 'Batter', bowler_name: null }), { inningsNumber: 2, notation: '3.5', attempt: 5, batter: 'Batter', bowler: null })
  assert.equal(mapCommentaryDeliveryPosition({ delivery_sequence: '9', innings_number: 2, over_number: undefined, delivery_in_over: 6 }), null)
  assert.equal(mapCommentaryDeliveryPosition({ delivery_sequence: null, innings_number: null, over_number: null, delivery_in_over: null }), null)
})

test('unexpected database errors are sanitized before reaching API clients', () => {
  let statusCode = 0
  let body: unknown
  const response = {
    status(code: number) { statusCode = code; return this },
    json(value: unknown) { body = value; return this },
  }
  handleApiError(new Error('password=do-not-return SQL SELECT secret'), {} as never, response as never, (() => undefined) as never)
  assert.equal(statusCode, 500)
  assert.deepEqual(body, { error: 'Internal server error' })
  assert.equal(JSON.stringify(body).includes('password'), false)
})
