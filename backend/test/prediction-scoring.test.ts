import assert from 'node:assert/strict'
import test from 'node:test'
import { bucketForRuns, eligibleTargetOver, scorePrediction, type PredictionBucket } from '../src/services/prediction-scoring'

test('prediction bucket boundaries are inclusive and exact', () => {
  assert.equal(bucketForRuns(0), '0-5')
  assert.equal(bucketForRuns(5), '0-5')
  assert.equal(bucketForRuns(6), '6-10')
  assert.equal(bucketForRuns(10), '6-10')
  assert.equal(bucketForRuns(11), '11+')
})

test('all nine scoring matrix combinations award exact, adjacent and incorrect points', () => {
  const buckets: PredictionBucket[] = ['0-5', '6-10', '11+']
  const expected = [[10, 3, 0], [3, 10, 3], [0, 3, 10]]
  for (let predicted = 0; predicted < buckets.length; predicted += 1) {
    for (let actual = 0; actual < buckets.length; actual += 1) {
      assert.equal(scorePrediction(buckets[predicted], buckets[actual]).points, expected[predicted][actual])
      assert.equal(scorePrediction(buckets[predicted], buckets[actual]).result,
        predicted === actual ? 'exact' : Math.abs(predicted - actual) === 1 ? 'adjacent' : 'incorrect')
    }
  }
})

test('run bucket validation rejects negative, fractional and unsafe values', () => {
  for (const value of [-1, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
    assert.throws(() => bucketForRuns(value), RangeError)
  }
})

test('eligible over discovery advances from committed attempts and does not invent aggregate history', () => {
  assert.equal(eligibleTargetOver(0, null), 1)
  assert.equal(eligibleTargetOver(102, null), 18)
  assert.equal(eligibleTargetOver(104, null), 19)
  assert.equal(eligibleTargetOver(104, 18), 19)
  assert.throws(() => eligibleTargetOver(-1, null), RangeError)
})
