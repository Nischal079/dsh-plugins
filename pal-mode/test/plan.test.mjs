import test from 'node:test'
import assert from 'node:assert/strict'
import { diffPlans, validatePlan } from '../lib/plan.js'

const limits = { executionTimeoutMs: 120_000, memoryLimitMb: 2048, maxAttempts: 3, revision: 0 }

function valid(overrides = {}) {
  return {
    computation_needed: true,
    question: 'What is the sum?',
    observable: 'sum',
    units: 'dimensionless',
    algorithm: 'loop',
    complexity: 'O(n)',
    limit_case: 'n=0',
    data_provenance: 'task',
    expected_output: '55',
    verification_properties: [{ name: 'sum', kind: 'equals' }],
    ...overrides,
  }
}

test('a complete computation plan is accepted', () => {
  const result = validatePlan(valid(), limits)
  assert.equal(result.ok, true)
  assert.equal(result.plan.question, 'What is the sum?')
  assert.deepEqual(result.plan.verificationProperties, [{ name: 'sum', kind: 'equals' }])
  assert.equal(result.plan.requestedLimits.timeoutMs, 120_000)
})

test('missing required fields are listed', () => {
  const result = validatePlan({ ...valid(), units: '', complexity: undefined }, limits)
  assert.equal(result.ok, false)
  assert.equal(result.failureKind, 'invalid_plan')
  assert.ok(result.checklist.some((item) => item.field === 'units' && item.ok === false))
  assert.ok(result.checklist.some((item) => item.field === 'complexity' && item.ok === false))
})

test('properties must use Host-decodable kinds', () => {
  const result = validatePlan(valid({ verification_properties: [{ name: 'x', kind: 'vibes' }] }), limits)
  assert.equal(result.ok, false)
  assert.match(result.reason, /kind/u)
})

test('requested limits are capped', () => {
  assert.equal(validatePlan(valid({ requested_limits: { timeout_ms: 500 } }), limits).ok, false)
  assert.equal(validatePlan(valid({ requested_limits: { memory_mb: 999_999 } }), limits).ok, false)
  const accepted = validatePlan(valid({ requested_limits: { timeout_ms: 60_000, memory_mb: 1024 } }), limits)
  assert.equal(accepted.ok, true)
  assert.equal(accepted.plan.requestedLimits.timeoutMs, 60_000)
})

test('a revision needs a change note', () => {
  const first = validatePlan(valid(), limits)
  const revision = validatePlan(valid({ question: 'What is the square?' }), {
    ...limits,
    revision: 1,
    previous: first.plan,
  })
  assert.equal(revision.ok, false)
  assert.ok(revision.checklist.some((item) => item.field === 'change_note'))
  const withNote = validatePlan(valid({ question: 'What is the square?', change_note: 'question refined' }), {
    ...limits,
    revision: 1,
    previous: first.plan,
  })
  assert.equal(withNote.ok, true)
  assert.equal(withNote.diff.changed.some((item) => item.field === 'question'), true)
})

test('a no-compute plan needs only question and rationale', () => {
  const result = validatePlan({ computation_needed: false, question: 'Is this a judgement call?', rationale: 'No computation helps.' }, limits)
  assert.equal(result.ok, true)
  assert.equal(result.plan.computationNeeded, false)
  assert.deepEqual(result.plan.verificationProperties, [])
})

test('diffPlans reports changed fields', () => {
  const diff = diffPlans({ question: 'a', units: 'u' }, { question: 'b', units: 'u' })
  assert.equal(diff.count, 1)
  assert.equal(diff.changed[0].field, 'question')
})

test('answer checks are an accepted property kind', () => {
  const result = validatePlan(
    valid({ verification_properties: [{ name: 'final answer', kind: 'answer' }] }),
    limits,
  )
  assert.equal(result.ok, true)
  assert.deepEqual(result.plan.verificationProperties, [{ name: 'final answer', kind: 'answer' }])
})

test('answer_tolerance is validated and preserved', () => {
  const ok = validatePlan(valid({ answer_tolerance: { rtol: 1e-9, atol: 1e-12 } }), limits)
  assert.equal(ok.ok, true)
  assert.deepEqual(ok.plan.answerTolerance, { rtol: 1e-9, atol: 1e-12 })

  const badRtol = validatePlan(valid({ answer_tolerance: { rtol: -1 } }), limits)
  assert.equal(badRtol.ok, false)
  assert.ok(badRtol.checklist.some((item) => item.field === 'answer_tolerance' && item.ok === false))

  const badShape = validatePlan(valid({ answer_tolerance: 1e-6 }), limits)
  assert.equal(badShape.ok, false)
})
