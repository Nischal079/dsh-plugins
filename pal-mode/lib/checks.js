import { isPlainObject, preview } from './util.js'

export const CHECK_KINDS = Object.freeze(['equals', 'within', 'conservation', 'sign', 'relation', 'answer'])
export const SIGN_EXPECTATIONS = Object.freeze(['positive', 'negative', 'zero'])
export const RELATION_OPERATORS = Object.freeze(['lt', 'lte', 'gt', 'gte'])

/** @param {unknown} value @returns {value is number} */
function isFiniteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value)
}

/** @param {unknown} value @param {number} fallback */
function toleranceOf(value, fallback) {
  return isFiniteNumber(value) && value >= 0 && value <= 1e6 ? value : fallback
}

/**
 * Compare two JSON values with numeric tolerance. Arrays and objects are
 * compared recursively; strings, booleans, and null are exact.
 *
 * @param {unknown} actual
 * @param {unknown} expected
 * @param {{ rtol?: number, atol?: number }} [tolerance]
 * @param {string} [path]
 * @returns {{ match: boolean, path: string, reason: string, actual?: unknown, expected?: unknown }}
 */
export function deepClose(actual, expected, tolerance = {}, path = '$') {
  const rtol = toleranceOf(tolerance.rtol, 0)
  const atol = toleranceOf(tolerance.atol, 0)

  if (isFiniteNumber(actual) && isFiniteNumber(expected)) {
    const delta = Math.abs(actual - expected)
    const scale = Math.max(Math.abs(actual), Math.abs(expected))
    if (delta <= atol + rtol * scale) return { match: true, path, reason: '' }
    return {
      match: false,
      path,
      reason: `numbers differ outside tolerance (actual ${actual}, expected ${expected}, rtol ${rtol}, atol ${atol})`,
      actual,
      expected,
    }
  }

  if (Array.isArray(actual) && Array.isArray(expected)) {
    if (actual.length !== expected.length) {
      return { match: false, path, reason: `array lengths differ (${actual.length} vs ${expected.length})`, actual: actual.length, expected: expected.length }
    }
    for (let index = 0; index < actual.length; index += 1) {
      const result = deepClose(actual[index], expected[index], tolerance, `${path}[${index}]`)
      if (!result.match) return result
    }
    return { match: true, path, reason: '' }
  }

  if (isPlainObject(actual) && isPlainObject(expected)) {
    const actualKeys = Object.keys(actual).sort()
    const expectedKeys = Object.keys(expected).sort()
    if (actualKeys.length !== expectedKeys.length || actualKeys.some((key, index) => key !== expectedKeys[index])) {
      return { match: false, path, reason: 'object keys differ', actual: actualKeys, expected: expectedKeys }
    }
    for (const key of actualKeys) {
      const result = deepClose(actual[key], expected[key], tolerance, `${path}.${key}`)
      if (!result.match) return result
    }
    return { match: true, path, reason: '' }
  }

  if (actual === expected) return { match: true, path, reason: '' }

  return {
    match: false,
    path,
    reason: `values differ (${preview(actual, 120)} vs ${preview(expected, 120)})`,
    actual,
    expected,
  }
}

/**
 * Resolve a dotted or JSON-pointer path inside the primary answer.
 * An absent path means the whole answer.
 *
 * @param {unknown} answer
 * @param {unknown} path
 * @returns {{ ok: true, value: unknown } | { ok: false, reason: string }}
 */
export function resolveAnswerPath(answer, path) {
  if (path === undefined || path === null || path === '') return { ok: true, value: answer }
  if (typeof path !== 'string') return { ok: false, reason: 'the answer check path must be a string' }
  let raw = path.trim()
  if (raw.startsWith('$')) raw = raw.slice(1)
  let segments
  if (raw.startsWith('/')) {
    segments = raw
      .slice(1)
      .split('/')
      .filter((segment) => segment !== '')
      .map((segment) => segment.replace(/~1/gu, '/').replace(/~0/gu, '~'))
  } else {
    // Accept `a.b`, `$.a.b`, and `a[0].b` forms.
    segments = raw
      .replace(/\[(\d+)\]/gu, '.$1')
      .split('.')
      .filter((segment) => segment !== '')
  }
  let current = answer
  for (const segment of segments) {
    if (Array.isArray(current)) {
      const index = Number(segment)
      if (!Number.isInteger(index) || index < 0 || index >= current.length) {
        return { ok: false, reason: `the answer has no array index ${segment}` }
      }
      current = current[index]
      continue
    }
    if (!isPlainObject(current) || !Object.prototype.hasOwnProperty.call(current, segment)) {
      return { ok: false, reason: `the answer has no property ${segment}` }
    }
    current = current[segment]
  }
  return { ok: true, value: current }
}

/**
 * @param {unknown} check
 * @param {{ answerRtol: number, answerAtol: number, index: number, primaryAnswer?: unknown }} defaults
 * @returns {{ ok: true, check: any } | { ok: false, reason: string }}
 */
export function evaluateCheck(check, defaults) {
  if (!isPlainObject(check)) return { ok: false, reason: `check ${defaults.index + 1} is not an object` }
  if (Object.prototype.hasOwnProperty.call(check, 'pass')) {
    return {
      ok: false,
      reason: `check ${defaults.index + 1} reports a self-attested "pass"; submit observations and let the Host evaluate them`,
    }
  }
  if (typeof check.name !== 'string' || check.name.trim() === '') {
    return { ok: false, reason: `check ${defaults.index + 1} has no name` }
  }
  const name = check.name.trim().slice(0, 300)
  const kind = check.kind
  if (!CHECK_KINDS.includes(kind)) {
    return { ok: false, reason: `check "${name}" has unsupported kind ${preview(kind, 80) || '(missing)'}` }
  }
  const rtol = toleranceOf(check.rtol, defaults.answerRtol)
  const atol = toleranceOf(check.atol, defaults.answerAtol)
  const tolerance = { rtol, atol }
  const base = { name, kind, rtol, atol }

  if (kind === 'equals') {
    if (!Object.prototype.hasOwnProperty.call(check, 'actual') || !Object.prototype.hasOwnProperty.call(check, 'expected')) {
      return { ok: false, reason: `equals check "${name}" needs actual and expected` }
    }
    const compared = deepClose(check.actual, check.expected, tolerance)
    return {
      ok: true,
      check: {
        ...base,
        passed: compared.match,
        actual: compared.actual ?? check.actual,
        expected: compared.expected ?? check.expected,
        detail: compared.match ? 'values agree' : `${compared.path}: ${compared.reason}`,
      },
    }
  }

  if (kind === 'within') {
    if (!isFiniteNumber(check.value) || !isFiniteNumber(check.low) || !isFiniteNumber(check.high)) {
      return { ok: false, reason: `within check "${name}" needs finite value, low, and high` }
    }
    if (check.low > check.high) return { ok: false, reason: `within check "${name}" has low > high` }
    const passed = check.value >= check.low && check.value <= check.high
    return {
      ok: true,
      check: {
        ...base,
        passed,
        actual: check.value,
        expected: `[${check.low}, ${check.high}]`,
        detail: passed ? 'inside the declared bounds' : `outside [${check.low}, ${check.high}]`,
      },
    }
  }

  if (kind === 'conservation') {
    if (!Array.isArray(check.values) || check.values.length === 0 || !check.values.every(isFiniteNumber)) {
      return { ok: false, reason: `conservation check "${name}" needs a non-empty finite values array` }
    }
    if (!isFiniteNumber(check.total)) return { ok: false, reason: `conservation check "${name}" needs a finite total` }
    const sum = check.values.reduce((total, value) => total + value, 0)
    const compared = deepClose(sum, check.total, tolerance)
    return {
      ok: true,
      check: {
        ...base,
        passed: compared.match,
        actual: sum,
        expected: check.total,
        detail: compared.match ? 'sum equals total' : `sum ${sum} differs from total ${check.total}`,
      },
    }
  }

  if (kind === 'sign') {
    if (!isFiniteNumber(check.value)) return { ok: false, reason: `sign check "${name}" needs a finite value` }
    if (!SIGN_EXPECTATIONS.includes(check.expected)) {
      return { ok: false, reason: `sign check "${name}" needs expected positive, negative, or zero` }
    }
    let passed = false
    if (check.expected === 'positive') passed = check.value > atol
    else if (check.expected === 'negative') passed = check.value < -atol
    else passed = Math.abs(check.value) <= atol
    return {
      ok: true,
      check: {
        ...base,
        passed,
        actual: check.value,
        expected: check.expected,
        detail: passed ? `sign is ${check.expected}` : `expected ${check.expected}, got ${check.value}`,
      },
    }
  }

  if (kind === 'answer') {
    if (!Object.prototype.hasOwnProperty.call(check, 'expected')) {
      return { ok: false, reason: `answer check "${name}" needs an expected value` }
    }
    if (defaults.primaryAnswer === undefined) {
      return { ok: false, reason: `answer check "${name}" cannot bind: the primary program reported no answer` }
    }
    const bound = resolveAnswerPath(defaults.primaryAnswer, check.path)
    if (!bound.ok) return { ok: false, reason: `answer check "${name}": ${bound.reason}` }
    const compared = deepClose(bound.value, check.expected, tolerance)
    return {
      ok: true,
      check: {
        ...base,
        passed: compared.match,
        actual: compared.actual ?? bound.value,
        expected: compared.expected ?? check.expected,
        path: typeof check.path === 'string' ? check.path.slice(0, 200) : '',
        detail: compared.match ? 'the reported answer matches the expected value' : `${compared.path}: ${compared.reason}`,
      },
    }
  }

  if (!isFiniteNumber(check.actual) || !isFiniteNumber(check.expected)) {
    return { ok: false, reason: `relation check "${name}" needs finite actual and expected` }
  }
  if (!RELATION_OPERATORS.includes(check.operator)) {
    return { ok: false, reason: `relation check "${name}" needs operator lt, lte, gt, or gte` }
  }
  const passed =
    check.operator === 'lt'
      ? check.actual < check.expected
      : check.operator === 'lte'
        ? check.actual <= check.expected
        : check.operator === 'gt'
          ? check.actual > check.expected
          : check.actual >= check.expected
  return {
    ok: true,
    check: {
      ...base,
      passed,
      actual: check.actual,
      expected: `${check.operator} ${check.expected}`,
      detail: passed ? `relation ${check.operator} holds` : `relation ${check.operator} fails`,
    },
  }
}

/**
 * @param {unknown} checks
 * @param {{ plan?: any, maxChecks: number, answerRtol: number, answerAtol: number, primaryAnswer?: unknown, requireAnswerCheck?: boolean }} options
 * @returns {{ ok: true, checks: any[], allPassed: boolean } | { ok: false, failureKind: string, reason: string }}
 */
export function validateChecks(checks, options) {
  if (!Array.isArray(checks) || checks.length === 0) {
    return { ok: false, failureKind: 'check_malformed', reason: 'the verifier reported no checks' }
  }
  if (checks.length > options.maxChecks) {
    return {
      ok: false,
      failureKind: 'check_malformed',
      reason: `the verifier reported ${checks.length} checks; the limit is ${options.maxChecks}`,
    }
  }
  const names = new Set()
  const evaluated = []
  for (const [index, check] of checks.entries()) {
    const result = evaluateCheck(check, {
      answerRtol: options.answerRtol,
      answerAtol: options.answerAtol,
      primaryAnswer: options.primaryAnswer,
      index,
    })
    if (!result.ok) return { ok: false, failureKind: 'check_malformed', reason: result.reason }
    if (names.has(result.check.name)) {
      return { ok: false, failureKind: 'check_malformed', reason: `check name "${result.check.name}" is duplicated` }
    }
    names.add(result.check.name)
    evaluated.push(result.check)
  }

  const properties = Array.isArray(options.plan?.verificationProperties) ? options.plan.verificationProperties : []
  if (properties.length > 0) {
    const missing = properties
      .filter((property) => !evaluated.some((check) => check.name === property.name && check.kind === property.kind))
      .map((property) => `${property.name} (${property.kind})`)
    if (missing.length > 0) {
      return {
        ok: false,
        failureKind: 'property_uncovered',
        reason: `the verifier does not cover: ${missing.join(', ')}`,
      }
    }
  }

  if (options.requireAnswerCheck === true && !evaluated.some((check) => check.kind === 'answer')) {
    return {
      ok: false,
      failureKind: 'answer_unbound',
      reason: 'the verifier did not anchor any check to the primary answer; add at least one check of kind "answer"',
    }
  }

  return { ok: true, checks: evaluated, allPassed: evaluated.every((check) => check.passed) }
}

/**
 * @param {unknown} primaryAnswer
 * @param {unknown} verifierAnswer
 * @param {{ rtol: number, atol: number }} tolerance
 * @returns {{ status: 'match' | 'mismatch' | 'missing', diff: any }}
 */
export function compareAnswers(primaryAnswer, verifierAnswer, tolerance) {
  if (primaryAnswer === undefined || verifierAnswer === undefined) {
    return {
      status: 'missing',
      diff: {
        reason: primaryAnswer === undefined ? 'the primary program wrote no `answer`' : 'the verifier wrote no `answer`',
      },
    }
  }
  const compared = deepClose(primaryAnswer, verifierAnswer, tolerance)
  if (compared.match) return { status: 'match', diff: null }
  return {
    status: 'mismatch',
    diff: {
      path: compared.path,
      reason: compared.reason,
      primary: preview(primaryAnswer, 600),
      verifier: preview(verifierAnswer, 600),
    },
  }
}
