import { CHECK_KINDS } from './checks.js'
import { preview } from './util.js'

const FIELD_LIMITS = Object.freeze({
  question: 2_000,
  observable: 1_000,
  units: 200,
  algorithm: 4_000,
  complexity: 500,
  limitCase: 1_000,
  dataProvenance: 1_000,
  expectedOutput: 2_000,
  rationale: 2_000,
  changeNote: 1_000,
})

/**
 * @param {unknown} value
 * @param {string} field
 * @returns {{ ok: true, value: string } | { ok: false, message: string }}
 */
function requiredText(value, field) {
  if (typeof value !== 'string' || value.trim() === '') {
    return { ok: false, message: `${field} is required` }
  }
  const text = value.trim()
  if (text.length > FIELD_LIMITS[field]) {
    return { ok: false, message: `${field} is ${text.length} characters; the limit is ${FIELD_LIMITS[field]}` }
  }
  return { ok: true, value: text }
}

/**
 * @param {unknown} value
 * @param {string} field
 * @returns {{ ok: true, value: string } | { ok: false, message: string }}
 */
function optionalText(value, field) {
  if (value === undefined || value === null || value === '') return { ok: true, value: '' }
  if (typeof value !== 'string') return { ok: false, message: `${field} must be a string` }
  const text = value.trim()
  if (text.length > FIELD_LIMITS[field]) {
    return { ok: false, message: `${field} is ${text.length} characters; the limit is ${FIELD_LIMITS[field]}` }
  }
  return { ok: true, value: text }
}

/**
 * Validate a structured plan. A computation plan requires the complete
 * checklist; a no-compute decision requires only a question and a rationale.
 *
 * @param {unknown} raw
 * @param {{
 *   previous?: any,
 *   maxAttempts: number,
 *   executionTimeoutMs: number,
 *   memoryLimitMb: number,
 *   revision: number,
 * }} context
 * @returns {{
 *   ok: boolean,
 *   failureKind?: string,
 *   reason?: string,
 *   checklist: { field: string, ok: boolean, message: string }[],
 *   plan?: any,
 *   diff?: any,
 * }}
 */
export function validatePlan(raw, context) {
  const input = raw !== null && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}
  const computationNeeded = input.computation_needed === undefined ? true : input.computation_needed
  /** @type {{ field: string, ok: boolean, message: string }[]} */
  const checklist = []
  const fail = (field, message) => checklist.push({ field, ok: false, message })
  const pass = (field) => checklist.push({ field, ok: true, message: '' })

  if (typeof computationNeeded !== 'boolean') {
    return {
      ok: false,
      failureKind: 'invalid_plan',
      reason: 'computation_needed must be a boolean',
      checklist: [{ field: 'computation_needed', ok: false, message: 'must be a boolean' }],
    }
  }

  const question = requiredText(input.question, 'question')
  if (!question.ok) fail('question', question.message)
  else pass('question')

  if (computationNeeded === false) {
    const rationale = requiredText(input.rationale, 'rationale')
    if (!rationale.ok) fail('rationale', rationale.message)
    else pass('rationale')
    const changeNote = optionalText(input.change_note, 'changeNote')
    if (!changeNote.ok) {
      fail('change_note', changeNote.message)
    } else if (context.previous && changeNote.value === '') {
      fail('change_note', 'a plan revision needs change_note describing what changed')
    } else {
      pass('change_note')
    }
    if (checklist.some((item) => !item.ok)) {
      return {
        ok: false,
        failureKind: 'invalid_plan',
        reason: checklist.filter((item) => !item.ok).map((item) => item.message).join('; '),
        checklist,
      }
    }
    const plan = {
      computationNeeded: false,
      question: question.value,
      rationale: rationale.value,
      verificationProperties: [],
      requestedLimits: null,
      answerTolerance: null,
      constraints: [],
      changeNote: changeNote.value,
      revision: context.revision,
    }
    return {
      ok: true,
      checklist,
      plan,
      diff: diffPlans(context.previous, plan),
    }
  }

  const observable = requiredText(input.observable, 'observable')
  if (!observable.ok) fail('observable', observable.message)
  else pass('observable')

  const units = requiredText(input.units, 'units')
  if (!units.ok) fail('units', units.message)
  else pass('units')

  const algorithm = requiredText(input.algorithm, 'algorithm')
  if (!algorithm.ok) fail('algorithm', algorithm.message)
  else pass('algorithm')

  const complexity = requiredText(input.complexity, 'complexity')
  if (!complexity.ok) fail('complexity', complexity.message)
  else pass('complexity')

  const limitCase = requiredText(input.limit_case, 'limitCase')
  if (!limitCase.ok) fail('limit_case', limitCase.message)
  else pass('limit_case')

  const dataProvenance = requiredText(input.data_provenance, 'dataProvenance')
  if (!dataProvenance.ok) fail('data_provenance', dataProvenance.message)
  else pass('data_provenance')

  const expectedOutput = requiredText(input.expected_output, 'expectedOutput')
  if (!expectedOutput.ok) fail('expected_output', expectedOutput.message)
  else pass('expected_output')

  const properties = []
  if (!Array.isArray(input.verification_properties) || input.verification_properties.length === 0) {
    fail('verification_properties', 'declare at least one Host-decodable verification property')
  } else if (input.verification_properties.length > 8) {
    fail('verification_properties', 'at most 8 verification properties')
  } else {
    const names = new Set()
    for (const [index, property] of input.verification_properties.entries()) {
      if (property === null || typeof property !== 'object' || Array.isArray(property)) {
        fail('verification_properties', `property ${index + 1} is not an object`)
        continue
      }
      const name = typeof property.name === 'string' ? property.name.trim() : ''
      if (name === '' || name.length > 200) {
        fail('verification_properties', `property ${index + 1} needs a name of 1..200 characters`)
        continue
      }
      if (!CHECK_KINDS.includes(property.kind)) {
        fail('verification_properties', `property "${name}" needs kind ${CHECK_KINDS.join('|')}`)
        continue
      }
      if (names.has(name)) {
        fail('verification_properties', `property name "${name}" is duplicated`)
        continue
      }
      names.add(name)
      properties.push({ name, kind: property.kind })
    }
    if (properties.length === input.verification_properties.length) pass('verification_properties')
  }

  let requestedLimits = null
  if (input.requested_limits !== undefined && input.requested_limits !== null) {
    const limits = input.requested_limits
    if (typeof limits !== 'object' || Array.isArray(limits)) {
      fail('requested_limits', 'requested_limits must be an object')
    } else {
      let ok = true
      const timeout = limits.timeout_ms
      const memory = limits.memory_mb
      if (timeout !== undefined) {
        if (!Number.isInteger(timeout) || timeout < 1_000 || timeout > context.executionTimeoutMs) {
          fail('requested_limits', `timeout_ms must be an integer from 1000 to ${context.executionTimeoutMs}`)
          ok = false
        }
      }
      if (memory !== undefined) {
        if (!Number.isInteger(memory) || memory < 128 || memory > context.memoryLimitMb) {
          fail('requested_limits', `memory_mb must be an integer from 128 to ${context.memoryLimitMb}`)
          ok = false
        }
      }
      if (ok) {
        requestedLimits = {
          timeoutMs: timeout ?? context.executionTimeoutMs,
          memoryMb: memory ?? context.memoryLimitMb,
          source: 'plan',
        }
        pass('requested_limits')
      }
    }
  } else {
    requestedLimits = {
      timeoutMs: context.executionTimeoutMs,
      memoryMb: context.memoryLimitMb,
      source: 'config',
    }
    pass('requested_limits')
  }

  let answerTolerance = null
  if (input.answer_tolerance !== undefined && input.answer_tolerance !== null) {
    const tolerance = input.answer_tolerance
    if (typeof tolerance !== 'object' || Array.isArray(tolerance)) {
      fail('answer_tolerance', 'answer_tolerance must be an object with optional rtol and atol')
    } else {
      const rtol = tolerance.rtol
      const atol = tolerance.atol
      let ok = true
      if (rtol !== undefined && (typeof rtol !== 'number' || !Number.isFinite(rtol) || rtol < 0 || rtol > 1e6)) {
        fail('answer_tolerance', 'answer_tolerance.rtol must be a finite number from 0 to 1e6')
        ok = false
      }
      if (atol !== undefined && (typeof atol !== 'number' || !Number.isFinite(atol) || atol < 0 || atol > 1e6)) {
        fail('answer_tolerance', 'answer_tolerance.atol must be a finite number from 0 to 1e6')
        ok = false
      }
      if (ok) {
        answerTolerance = {
          rtol: rtol === undefined ? null : rtol,
          atol: atol === undefined ? null : atol,
        }
        pass('answer_tolerance')
      }
    }
  } else {
    pass('answer_tolerance')
  }

  const constraints = Array.isArray(input.constraints)
    ? input.constraints
        .filter((item) => typeof item === 'string' && item.trim() !== '')
        .slice(0, 20)
        .map((item) => item.trim().slice(0, 500))
    : []
  pass('constraints')

  const changeNote = optionalText(input.change_note, 'changeNote')
  if (!changeNote.ok) {
    fail('change_note', changeNote.message)
  } else if (context.previous && changeNote.value === '') {
    fail('change_note', 'a plan revision needs change_note describing what changed')
  } else {
    pass('change_note')
  }

  if (checklist.some((item) => !item.ok)) {
    return {
      ok: false,
      failureKind: 'invalid_plan',
      reason: checklist.filter((item) => !item.ok).map((item) => item.message).join('; '),
      checklist,
    }
  }

  const plan = {
    computationNeeded: true,
    question: question.value,
    observable: observable.value,
    units: units.value,
    algorithm: algorithm.value,
    complexity: complexity.value,
    limitCase: limitCase.value,
    dataProvenance: dataProvenance.value,
    expectedOutput: expectedOutput.value,
    verificationProperties: properties,
    requestedLimits,
    answerTolerance,
    constraints,
    changeNote: changeNote.value,
    revision: context.revision,
  }

  return {
    ok: true,
    checklist,
    plan,
    diff: diffPlans(context.previous, plan),
  }
}

/**
 * A concise field-level diff for a plan revision.
 * @param {any} previous
 * @param {any} next
 * @returns {any}
 */
export function diffPlans(previous, next) {
  if (!previous || !next) return null
  const keys = [
    'computationNeeded',
    'question',
    'observable',
    'units',
    'algorithm',
    'complexity',
    'limitCase',
    'dataProvenance',
    'expectedOutput',
    'verificationProperties',
    'requestedLimits',
    'answerTolerance',
  ]
  const changed = []
  for (const key of keys) {
    const before = JSON.stringify(previous[key] ?? null)
    const after = JSON.stringify(next[key] ?? null)
    if (before !== after) {
      changed.push({
        field: key,
        before: preview(previous[key], 200),
        after: preview(next[key], 200),
      })
    }
  }
  return { changed, count: changed.length }
}

/**
 * @param {any} plan
 * @returns {string[]}
 */
export function planPropertyNames(plan) {
  return Array.isArray(plan?.verificationProperties) ? plan.verificationProperties.map((property) => property.name) : []
}
