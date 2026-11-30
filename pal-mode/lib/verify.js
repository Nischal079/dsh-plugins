import { compareAnswers, validateChecks } from './checks.js'
import { isPlainObject, preview } from './util.js'

/**
 * @param {unknown} result
 * @returns {unknown}
 */
function answerOf(result) {
  if (!isPlainObject(result)) return undefined
  if (!Object.prototype.hasOwnProperty.call(result, 'answer')) return undefined
  return result.answer
}

/**
 * @param {string} kind
 * @param {string} reason
 * @param {any} [extra]
 */
function unverified(kind, reason, extra = {}) {
  return {
    ok: false,
    status: 'unverified',
    failureKind: kind,
    reason,
    checks: [],
    answerAgreement: 'not-compared',
    answerDiff: null,
    tier: 'none',
    crossModel: null,
    ...extra,
  }
}

/**
 * Decide the tier of one attempt.
 *
 * A positive tier is impossible without: a clean primary run, a clean verifier,
 * a JSON answer from both programs, Host-decoded checks that cover every plan
 * property, every check passing, and answer agreement within tolerance. The
 * verifier's self-reported `status` and any `pass` booleans are ignored.
 *
 * @param {{
 *   primary: any,
 *   verifier: any,
 *   plan: any,
 *   config: any,
 *   crossAudit?: any,
 * }} input
 */
export function evaluateAttempt(input) {
  const { primary, verifier, plan, config } = input
  const crossAudit = input.crossAudit ?? null

  if (!primary?.ok) {
    const code = primary?.error?.code
    if (code === 'timeout') return unverified('timeout', primary.error.message)
    if (code === 'denied') return unverified('sandbox_denied', primary.error.message)
    if (code === 'aborted') return unverified('aborted', primary.error?.message ?? 'the run was cancelled')
    return unverified('execution_failed', primary?.error?.message ?? `the program exited with code ${primary?.exitCode ?? '?'}`)
  }

  if (verifier === null || verifier === undefined) {
    return unverified(
      'verification_required',
      config.requireVerification
        ? 'independent verification was required but did not run'
        : 'the program executed but was not independently verified',
    )
  }

  if (!verifier.ok) {
    const code = verifier.error?.code
    if (code === 'timeout') return unverified('timeout', `the verifier exceeded its time limit: ${verifier.error.message}`)
    if (code === 'denied') return unverified('sandbox_denied', `the verifier was denied: ${verifier.error.message}`)
    if (code === 'sandbox_unavailable' || code === 'runtime_unavailable') {
      return unverified(code, `the verifier could not run: ${verifier.error?.message ?? 'environment unavailable'}`)
    }
    return unverified('verification_failed', verifier.error?.message ?? `the verifier exited with code ${verifier.exitCode}`)
  }

  if (!isPlainObject(verifier.result)) {
    return unverified('contract_malformed_verdict', 'the verifier wrote no readable result JSON')
  }
  const primaryAnswer = answerOf(primary.result)
  const verifierAnswer = answerOf(verifier.result)
  if (primaryAnswer === undefined || verifierAnswer === undefined) {
    return unverified(
      'contract_missing_answer',
      primaryAnswer === undefined
        ? 'the primary program wrote no `answer` in PAL_RESULT'
        : 'the verifier wrote no `answer` in PAL_RESULT',
    )
  }

  const tolerance = {
    rtol: plan?.answerTolerance?.rtol ?? config.answerRtol,
    atol: plan?.answerTolerance?.atol ?? config.answerAtol,
  }
  const checked = validateChecks(verifier.result.checks, {
    plan,
    maxChecks: config.maxChecks,
    answerRtol: tolerance.rtol,
    answerAtol: tolerance.atol,
    primaryAnswer,
    requireAnswerCheck: config.requireAnswerCheck === true,
  })
  if (!checked.ok) {
    return unverified(checked.failureKind, checked.reason)
  }

  const agreement = compareAnswers(primaryAnswer, verifierAnswer, tolerance)
  if (agreement.status !== 'match') {
    return unverified(
      agreement.status === 'missing' ? 'contract_missing_answer' : 'answer_mismatch',
      agreement.status === 'missing' ? agreement.diff.reason : 'the primary and verifier answers disagree outside tolerance',
      { checks: checked.checks, answerAgreement: agreement.status, answerDiff: agreement.diff },
    )
  }

  if (!checked.allPassed) {
    const failed = checked.checks.filter((check) => !check.passed).map((check) => check.name)
    return unverified('check_failed', `Host-decoded checks failed: ${failed.join(', ')}`, {
      checks: checked.checks,
      answerAgreement: 'match',
    })
  }

  if (crossAudit !== null && crossAudit.status === 'disagrees') {
    return unverified('cross_model_disagrees', crossAudit.reason || 'the second-model audit disagrees', {
      checks: checked.checks,
      answerAgreement: 'match',
      crossModel: crossAudit,
    })
  }

  const crossVerified =
    crossAudit !== null &&
    crossAudit.status === 'agrees' &&
    (config.crossVerifierRequireConfidence !== true || crossAudit.confidence === 'high' || crossAudit.confidence === 'medium')
  return {
    ok: true,
    status: crossVerified ? 'cross_verified' : 'protocol_verified',
    failureKind: null,
    reason: '',
    checks: checked.checks,
    answerAgreement: 'match',
    answerDiff: null,
    tier: crossVerified ? 'cross_model' : 'protocol',
    crossModel: crossAudit,
  }
}

/**
 * A compact, model-facing description of why a tier is what it is.
 * @param {any} verdict
 * @returns {string}
 */
export function verdictSummary(verdict) {
  if (verdict.status === 'cross_verified') {
    return 'Cross-verified: Host-decoded checks and tolerance-matched answers agree, and a distinct second-model audit did not disagree. This is not proof of correctness or of the premises.'
  }
  if (verdict.status === 'protocol_verified') {
    return 'Cross-checked: Host-decoded checks and tolerance-matched answers agree. This is not proof of correctness or of the premises.'
  }
  return `Not cross-checked${verdict.reason ? `: ${preview(verdict.reason, 400)}` : '.'}`
}
