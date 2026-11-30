import test from 'node:test'
import assert from 'node:assert/strict'
import { evaluateAttempt } from '../lib/verify.js'

const config = {
  maxChecks: 32,
  answerRtol: 1e-9,
  answerAtol: 1e-12,
  requireVerification: true,
}
const plan = { verificationProperties: [{ name: 'recomputed', kind: 'equals' }] }

const okPrimary = (result) => ({ ok: true, executed: true, exitCode: 0, timedOut: false, denied: false, error: null, result })
const okVerifier = (result) => ({ ok: true, executed: true, exitCode: 0, timedOut: false, denied: false, error: null, result })
const verdict = (answer = 55) => ({
  answer,
  checks: [{ name: 'recomputed', kind: 'equals', actual: answer, expected: 55 }],
})

test('clean runs with host checks and agreeing answers are protocol verified', () => {
  const result = evaluateAttempt({ primary: okPrimary({ answer: 55 }), verifier: okVerifier(verdict(55)), plan, config })
  assert.equal(result.ok, true)
  assert.equal(result.status, 'protocol_verified')
  assert.equal(result.tier, 'protocol')
  assert.equal(result.answerAgreement, 'match')
  assert.equal(result.checks[0].passed, true)
})

test('a successful primary alone is never positive', () => {
  const result = evaluateAttempt({ primary: okPrimary({ answer: 55 }), verifier: null, plan, config })
  assert.equal(result.ok, false)
  assert.equal(result.status, 'unverified')
  assert.equal(result.failureKind, 'verification_required')
})

test('missing answers are a contract failure', () => {
  const result = evaluateAttempt({
    primary: okPrimary({}),
    verifier: okVerifier({ checks: [{ name: 'recomputed', kind: 'equals', actual: 55, expected: 55 }] }),
    plan,
    config,
  })
  assert.equal(result.status, 'unverified')
  assert.equal(result.failureKind, 'contract_missing_answer')
})

test('a verifier cannot self-attest a pass', () => {
  const result = evaluateAttempt({
    primary: okPrimary({ answer: 55 }),
    verifier: okVerifier({ answer: 55, checks: [{ name: 'recomputed', pass: true }] }),
    plan,
    config,
  })
  assert.equal(result.status, 'unverified')
  assert.equal(result.failureKind, 'check_malformed')
})

test('a failed host check is unverified even when both answers agree', () => {
  const result = evaluateAttempt({
    primary: okPrimary({ answer: 55 }),
    verifier: okVerifier({ answer: 55, checks: [{ name: 'recomputed', kind: 'equals', actual: 54, expected: 55 }] }),
    plan,
    config,
  })
  assert.equal(result.status, 'unverified')
  assert.equal(result.failureKind, 'check_failed')
  assert.equal(result.checks[0].passed, false)
})

test('answers outside tolerance are a semantic mismatch', () => {
  const result = evaluateAttempt({
    primary: okPrimary({ answer: 55 }),
    verifier: okVerifier(verdict(56)),
    plan,
    config,
  })
  assert.equal(result.status, 'unverified')
  assert.equal(result.failureKind, 'answer_mismatch')
  assert.equal(result.answerAgreement, 'mismatch')
})

test('answers inside tolerance pass', () => {
  const result = evaluateAttempt({
    primary: okPrimary({ answer: 1 }),
    verifier: okVerifier({ answer: 1 + 1e-10, checks: [{ name: 'recomputed', kind: 'equals', actual: 1, expected: 1 }] }),
    plan,
    config,
  })
  assert.equal(result.status, 'protocol_verified')
})

test('primary and verifier operational failures map to typed failures', () => {
  const timeout = evaluateAttempt({
    primary: { ok: false, executed: true, exitCode: null, timedOut: true, denied: false, error: { code: 'timeout', message: 'slow' }, result: null },
    verifier: okVerifier(verdict()),
    plan,
    config,
  })
  assert.equal(timeout.failureKind, 'timeout')

  const denied = evaluateAttempt({
    primary: { ok: false, executed: true, exitCode: 1, timedOut: false, denied: true, error: { code: 'denied', message: 'denied' }, result: null },
    verifier: okVerifier(verdict()),
    plan,
    config,
  })
  assert.equal(denied.failureKind, 'sandbox_denied')

  const verifierCrash = evaluateAttempt({
    primary: okPrimary({ answer: 55 }),
    verifier: { ok: false, executed: true, exitCode: 1, timedOut: false, denied: false, error: { code: 'execution_failed', message: 'boom' }, result: null },
    plan,
    config,
  })
  assert.equal(verifierCrash.status, 'unverified')
  assert.equal(verifierCrash.failureKind, 'verification_failed')
})

test('a cross-model agreement upgrades, disagreement downgrades, failure does not upgrade', () => {
  const agrees = evaluateAttempt({
    primary: okPrimary({ answer: 55 }),
    verifier: okVerifier(verdict(55)),
    plan,
    config: { ...config, crossVerifierRequireConfidence: true },
    crossAudit: { status: 'agrees', confidence: 'high', model: { provider: 'p', model: 'm' }, concerns: [] },
  })
  assert.equal(agrees.status, 'cross_verified')
  assert.equal(agrees.tier, 'cross_model')

  const disagrees = evaluateAttempt({
    primary: okPrimary({ answer: 55 }),
    verifier: okVerifier(verdict(55)),
    plan,
    config,
    crossAudit: { status: 'disagrees', reason: 'wrong sign', concerns: ['sign'] },
  })
  assert.equal(disagrees.status, 'unverified')
  assert.equal(disagrees.failureKind, 'cross_model_disagrees')

  const failed = evaluateAttempt({
    primary: okPrimary({ answer: 55 }),
    verifier: okVerifier(verdict(55)),
    plan,
    config,
    crossAudit: { status: 'failed', reason: 'timeout' },
  })
  assert.equal(failed.status, 'protocol_verified')
  assert.equal(failed.crossModel.status, 'failed')
})

const answerPlan = {
  verificationProperties: [
    { name: 'recomputed', kind: 'equals' },
    { name: 'final answer', kind: 'answer' },
  ],
}
const answerVerdict = (answer = 55, expected = 55) => ({
  answer,
  checks: [
    { name: 'recomputed', kind: 'equals', actual: answer, expected },
    { name: 'final answer', kind: 'answer', expected },
  ],
})

test('a plan tolerance overrides the config default', () => {
  const tolerant = evaluateAttempt({
    primary: okPrimary({ answer: 1 }),
    verifier: okVerifier({ answer: 1.0000001, checks: [{ name: 'final answer', kind: 'answer', expected: 1 }] }),
    plan: { verificationProperties: [{ name: 'final answer', kind: 'answer' }], answerTolerance: { rtol: 1e-3 } },
    config: { ...config, requireAnswerCheck: true },
  })
  assert.equal(tolerant.status, 'protocol_verified')

  const strict = evaluateAttempt({
    primary: okPrimary({ answer: 1 }),
    verifier: okVerifier({ answer: 1.0001, checks: [{ name: 'final answer', kind: 'answer', expected: 1 }] }),
    plan: { verificationProperties: [{ name: 'final answer', kind: 'answer' }], answerTolerance: { rtol: 1e-9 } },
    config: { ...config, requireAnswerCheck: true },
  })
  assert.equal(strict.status, 'unverified')
  assert.equal(strict.failureKind, 'answer_mismatch')
})

test('the answer check is anchored to the primary answer, not the verifier claim', () => {
  const wrongExpected = evaluateAttempt({
    primary: okPrimary({ answer: 55 }),
    verifier: okVerifier({
      answer: 55,
      checks: [{ name: 'final answer', kind: 'answer', expected: 54 }],
    }),
    plan: { verificationProperties: [{ name: 'final answer', kind: 'answer' }] },
    config: { ...config, requireAnswerCheck: true },
  })
  assert.equal(wrongExpected.status, 'unverified')
  assert.equal(wrongExpected.failureKind, 'check_failed')
})

test('requireAnswerCheck rejects checks that never touch the answer', () => {
  const unbound = evaluateAttempt({
    primary: okPrimary({ answer: 55 }),
    verifier: okVerifier({ answer: 55, checks: [{ name: 'recomputed', kind: 'equals', actual: 55, expected: 55 }] }),
    plan: { verificationProperties: [{ name: 'recomputed', kind: 'equals' }] },
    config: { ...config, requireAnswerCheck: true },
  })
  assert.equal(unbound.status, 'unverified')
  assert.equal(unbound.failureKind, 'answer_unbound')
})

test('low-confidence agreement cannot upgrade the tier', () => {
  const low = evaluateAttempt({
    primary: okPrimary({ answer: 55 }),
    verifier: okVerifier(answerVerdict(55)),
    plan: answerPlan,
    config: { ...config, requireAnswerCheck: true, crossVerifierRequireConfidence: true },
    crossAudit: { status: 'agrees', confidence: 'low', concerns: [] },
  })
  assert.equal(low.status, 'protocol_verified')

  const high = evaluateAttempt({
    primary: okPrimary({ answer: 55 }),
    verifier: okVerifier(answerVerdict(55)),
    plan: answerPlan,
    config: { ...config, requireAnswerCheck: true, crossVerifierRequireConfidence: true },
    crossAudit: { status: 'agrees', confidence: 'high', concerns: [] },
  })
  assert.equal(high.status, 'cross_verified')
})
