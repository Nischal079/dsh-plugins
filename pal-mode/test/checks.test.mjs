import test from 'node:test'
import assert from 'node:assert/strict'
import { compareAnswers, deepClose, validateChecks } from '../lib/checks.js'

const defaults = { answerRtol: 1e-9, answerAtol: 1e-12, maxChecks: 32 }
const plan = { verificationProperties: [{ name: 'sum', kind: 'equals' }] }

test('numeric comparison uses tolerance', () => {
  assert.equal(deepClose(1.0, 1.0 + 1e-10, { rtol: 1e-9, atol: 0 }).match, true)
  assert.equal(deepClose(1.0, 1.1, { rtol: 1e-9, atol: 0 }).match, false)
  assert.equal(deepClose(0, 1e-13, { rtol: 0, atol: 1e-12 }).match, true)
})

test('nested answers compare recursively with tolerance', () => {
  const result = deepClose({ a: [1, 2.0000000001], b: 'x' }, { a: [1, 2], b: 'x' }, { rtol: 1e-9, atol: 0 })
  assert.equal(result.match, true)
  assert.equal(deepClose({ a: [1, 2] }, { a: [1, 3] }, { rtol: 0, atol: 0 }).match, false)
})

test('equals check is Host-evaluated from observations', () => {
  const result = validateChecks(
    [{ name: 'sum', kind: 'equals', actual: 55, expected: 55 }],
    { ...defaults, plan },
  )
  assert.equal(result.ok, true)
  assert.equal(result.allPassed, true)
  assert.equal(result.checks[0].kind, 'equals')
})

test('self-attested pass booleans are rejected', () => {
  const result = validateChecks([{ name: 'sum', pass: true }], { ...defaults, plan })
  assert.equal(result.ok, false)
  assert.equal(result.failureKind, 'check_malformed')
  assert.match(result.reason, /self-attested/u)
})

test('all check kinds are decoded', () => {
  const checks = [
    { name: 'sum', kind: 'equals', actual: 55, expected: 55 },
    { name: 'bound', kind: 'within', value: 1.3e-9, low: 0, high: 1e-6 },
    { name: 'conservation', kind: 'conservation', values: [1, 2, 3], total: 6 },
    { name: 'sign', kind: 'sign', value: -0.087, expected: 'negative' },
    { name: 'relation', kind: 'relation', actual: 0.2, expected: 0.3, operator: 'lte' },
  ]
  const result = validateChecks(checks, { ...defaults, plan: { verificationProperties: [] } })
  assert.equal(result.ok, true)
  assert.equal(result.checks.length, 5)
  assert.equal(result.allPassed, true)
})

test('a failed check is returned as a failed observation', () => {
  const result = validateChecks(
    [{ name: 'sum', kind: 'equals', actual: 54, expected: 55 }],
    { ...defaults, plan },
  )
  assert.equal(result.ok, true)
  assert.equal(result.allPassed, false)
  assert.equal(result.checks[0].passed, false)
})

test('malformed checks fail closed', () => {
  const bad = [
    [],
    [{ name: 'x', kind: 'unknown' }],
    [{ name: 'x', kind: 'within', value: 1, low: 2, high: 1 }],
    [{ name: 'x', kind: 'equals' }],
    [{ name: 'x', kind: 'sign', value: 1, expected: 'sideways' }],
    [{ name: 'x', kind: 'relation', actual: 1, expected: 2, operator: 'eq' }],
  ]
  for (const checks of bad) assert.equal(validateChecks(checks, { ...defaults, plan }).ok, false)
})

test('plan property coverage is required', () => {
  const result = validateChecks(
    [{ name: 'other', kind: 'equals', actual: 1, expected: 1 }],
    { ...defaults, plan },
  )
  assert.equal(result.ok, false)
  assert.equal(result.failureKind, 'property_uncovered')
})

test('answers must both be present and agree', () => {
  assert.equal(compareAnswers(55, 55, { rtol: 0, atol: 0 }).status, 'match')
  assert.equal(compareAnswers(55, 56, { rtol: 0, atol: 0 }).status, 'mismatch')
  assert.equal(compareAnswers(undefined, 55, { rtol: 0, atol: 0 }).status, 'missing')
  assert.equal(compareAnswers(55, undefined, { rtol: 0, atol: 0 }).status, 'missing')
})

test('an answer check binds to the primary answer', () => {
  const ok = validateChecks(
    [{ name: 'final answer', kind: 'answer', expected: 55 }],
    { ...defaults, plan: { verificationProperties: [{ name: 'final answer', kind: 'answer' }] }, primaryAnswer: 55 },
  )
  assert.equal(ok.ok, true)
  assert.equal(ok.allPassed, true)
  assert.equal(ok.checks[0].actual, 55)

  const wrong = validateChecks(
    [{ name: 'final answer', kind: 'answer', expected: 54 }],
    { ...defaults, plan: { verificationProperties: [{ name: 'final answer', kind: 'answer' }] }, primaryAnswer: 55 },
  )
  assert.equal(wrong.ok, true)
  assert.equal(wrong.allPassed, false)
})

test('an answer check can address a nested answer path', () => {
  const nested = validateChecks(
    [{ name: 'final answer', kind: 'answer', expected: 2, path: '$.items[1].value' }],
    {
      ...defaults,
      plan: { verificationProperties: [{ name: 'final answer', kind: 'answer' }] },
      primaryAnswer: { items: [{ value: 1 }, { value: 2 }] },
    },
  )
  assert.equal(nested.ok, true)
  assert.equal(nested.allPassed, true)

  const badPath = validateChecks(
    [{ name: 'final answer', kind: 'answer', expected: 2, path: '$.missing' }],
    { ...defaults, plan: { verificationProperties: [] }, primaryAnswer: { items: [] } },
  )
  assert.equal(badPath.ok, false)
  assert.equal(badPath.failureKind, 'check_malformed')
})

test('requireAnswerCheck rejects a verifier that never anchors the answer', () => {
  const result = validateChecks(
    [{ name: 'sum', kind: 'equals', actual: 55, expected: 55 }],
    { ...defaults, plan: { verificationProperties: [{ name: 'sum', kind: 'equals' }] }, requireAnswerCheck: true },
  )
  assert.equal(result.ok, false)
  assert.equal(result.failureKind, 'answer_unbound')
})
