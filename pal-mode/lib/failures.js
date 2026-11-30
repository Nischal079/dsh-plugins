/**
 * Typed failure taxonomy. The tool result always carries `failureKind`, and the
 * next-step text is specific to the class of failure rather than a generic
 * "fix it and retry".
 */

/** @type {Record<string, { retryable: boolean, next: (context: { attempt: number, maxAttempts: number, detail?: string }) => string }>} */
export const FAILURE_KINDS = {
  verified: {
    retryable: false,
    next: () => 'Report the cross-checked result: the key computation, assumptions, units, and the checks that were performed. Cross-checked is not proof of correctness or of the premises.',
  },
  plan_required: {
    retryable: false,
    next: () => 'Call `pal_plan` with the structured plan before executing code.',
  },
  invalid_plan: {
    retryable: false,
    next: ({ detail }) => `Fix the plan checklist${detail ? ` (${detail})` : ''} and call pal_plan again. No attempt was consumed.`,
  },
  plan_revision_limit: {
    retryable: false,
    next: () => 'The plan revision limit for this task is exhausted. Stop revising and report the current state honestly.',
  },
  no_compute: {
    retryable: false,
    next: () => 'The plan records that computation is not needed. Answer directly from reasoning and any research.',
  },
  program_too_large: {
    retryable: true,
    next: ({ detail }) => `Shorten the program${detail ? ` (${detail})` : ''} below the configured limit. No code was executed and no attempt was consumed.`,
  },
  syntax_error: {
    retryable: true,
    next: ({ detail }) => `Fix the Python syntax error${detail ? ` (${detail})` : ''} before calling pal_run again. Preflight is free and did not consume an attempt.`,
  },
  missing_import: {
    retryable: true,
    next: ({ detail }) => `Import only modules that exist in this runtime${detail ? ` (${detail})` : ''}; use the standard library or a listed library. Preflight is free.`,
  },
  contract_missing_result: {
    retryable: true,
    next: ({ detail }) => `The program must write its result to the path in PAL_RESULT${detail ? ` (${detail})` : ''}. Preflight is free; fix the contract before executing.`,
  },
  identical_programs: {
    retryable: true,
    next: () => 'The verifier is structurally identical to the primary program. Write a genuinely different check. No attempt was consumed.',
  },
  preflight_unavailable: {
    retryable: false,
    next: () => 'Preflight could not run. Report the environment problem; do not claim a result.',
  },
  runtime_unavailable: {
    retryable: false,
    next: () => 'Execution is unavailable because no usable Python interpreter exists. Report the limitation; do not attempt unconfined execution.',
  },
  sandbox_unavailable: {
    retryable: false,
    next: () => 'The process sandbox is unavailable, so PAL refused to run code. Report the limitation; do not attempt unconfined execution.',
  },
  spawn_failed: {
    retryable: false,
    next: () => 'The confined process could not start. Report the environment failure; do not retry unconfined.',
  },
  timeout: {
    retryable: true,
    next: ({ attempt, maxAttempts }) =>
      `The program exceeded its time limit. This is not evidence the answer is wrong: it may be infeasible at this input or complexity. Reduce the problem, improve the algorithm, or raise the plan's requested limit if the cap allows. Attempts used: ${attempt}/${maxAttempts}.`,
  },
  sandbox_denied: {
    retryable: true,
    next: () => 'The sandbox denied a file operation. Read/write only inside the run or scratch directory; do not attempt to bypass the sandbox.',
  },
  execution_failed: {
    retryable: true,
    next: ({ attempt, maxAttempts, detail }) =>
      `The program raised an error${detail ? ` (${detail})` : ''}. Fix the specific failure; a retry of the same program will be rejected as a duplicate. Attempts used: ${attempt}/${maxAttempts}.`,
  },
  contract_missing_answer: {
    retryable: true,
    next: () => 'Both programs must write a JSON `answer` to PAL_RESULT. A checks-only verdict cannot be cross-checked. Add the answer.',
  },
  contract_malformed_verdict: {
    retryable: true,
    next: () => 'The verifier result must be a JSON object with an `answer` and a `checks` array. Fix the verifier contract.',
  },
  check_malformed: {
    retryable: true,
    next: ({ detail }) => `A verifier check is malformed${detail ? ` (${detail})` : ''}. Use only Host-decoded kinds: equals, within, conservation, sign, relation, answer, with the required values and tolerances.`,
  },
  answer_unbound: {
    retryable: true,
    next: () => 'The verifier did not anchor any check to the primary answer. Add `{"name": ..., "kind": "answer", "expected": ...}` computed independently; do not read PAL_PRIMARY to build it.',
  },
  property_uncovered: {
    retryable: true,
    next: ({ detail }) => `The verifier does not implement the plan's declared properties${detail ? ` (${detail})` : ''}. Add a Host-decoded check for every property.`,
  },
  check_failed: {
    retryable: true,
    next: ({ attempt, maxAttempts }) =>
      `A Host-decoded check failed. Read the actual/expected values, fix the computation or the check, and change the approach. Attempts used: ${attempt}/${maxAttempts}.`,
  },
  answer_mismatch: {
    retryable: true,
    next: ({ attempt, maxAttempts }) =>
      `The primary and verifier answers disagree outside tolerance. This is a semantic mismatch: compare the methods and fix the disagreement. Attempts used: ${attempt}/${maxAttempts}.`,
  },
  verification_required: {
    retryable: true,
    next: () => 'A separate verifier is required for a positive tier. Supply one that writes an answer and Host-decoded checks.',
  },
  verification_failed: {
    retryable: true,
    next: ({ attempt, maxAttempts }) =>
      `Verification did not pass. Read the exact failure and change the approach. Attempts used: ${attempt}/${maxAttempts}.`,
  },
  unverified: {
    retryable: true,
    next: () => 'The result is not cross-checked. Do not present it as checked. Explain what is missing or unverified.',
  },
  budget_exhausted: {
    retryable: false,
    next: () => 'The task attempt budget is exhausted. Stop retrying and report the result as unverified with the exact failure.',
  },
  duplicate_attempt: {
    retryable: true,
    next: () => 'This approach (AST-canonical program and verifier) was already attempted. Change the algorithm or the verification, not whitespace or variable names.',
  },
  attempt_note_required: {
    retryable: true,
    next: () => 'A retry must include `attempt_note` describing what changed. No attempt was consumed.',
  },
  cross_model_disagrees: {
    retryable: true,
    next: () => 'The second-model audit disagrees, so the result is not cross-verified. Re-examine the premises, units, sign conventions, and interpretation; do not just re-run the same programs.',
  },
  cross_model_failed: {
    retryable: true,
    next: () => 'The second-model audit failed or was unavailable. The result remains protocol-checked only; report that limitation.',
  },
  aborted: {
    retryable: true,
    next: () => 'The run was cancelled. Report the interruption rather than a result.',
  },
  busy: {
    retryable: true,
    next: () => 'Another PAL run is in progress in this session. Wait for it to settle.',
  },
  disabled: {
    retryable: false,
    next: () => 'PAL Mode is off. Answer without PAL execution.',
  },
  no_session: {
    retryable: false,
    next: () => 'PAL requires an agent session.',
  },
  unsupported_language: {
    retryable: false,
    next: () => 'Only Python is available.',
  },
  internal_error: {
    retryable: true,
    next: () => 'PAL hit an internal error. Report it; do not present an unverified result as checked.',
  },
}

/**
 * @param {string} kind
 * @param {{ attempt?: number, maxAttempts?: number, detail?: string }} [context]
 * @returns {string}
 */
export function nextStep(kind, context = {}) {
  const entry = FAILURE_KINDS[kind]
  if (entry === undefined) {
    return 'Report the actual tool outcome; do not present an unverified result as checked.'
  }
  return entry.next({
    attempt: Number.isInteger(context.attempt) ? context.attempt : 0,
    maxAttempts: Number.isInteger(context.maxAttempts) ? context.maxAttempts : 0,
    detail: context.detail,
  })
}

/** @param {string} kind @returns {boolean} */
export function isRetryable(kind) {
  return FAILURE_KINDS[kind]?.retryable === true
}
