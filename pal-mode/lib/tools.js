import { nextStep } from './failures.js'
import { runPreflight } from './preflight.js'
import { evaluateAttempt } from './verify.js'
import { hashText, isPlainObject, truncate } from './util.js'

const RENDER_LIMIT = 3_500

/** @param {unknown} exec */
function sessionOf(exec) {
  const id = exec?.agent?.id
  return typeof id === 'string' ? id : id === undefined || id === null ? '' : String(id)
}

/** @param {unknown} value @param {number} max */
function text(value, max) {
  return typeof value === 'string' ? truncate(value, max) : ''
}

/** @param {any} plan */
function taskOf(plan) {
  return typeof plan?.question === 'string' && plan.question !== '' ? plan.question : typeof plan?.task === 'string' ? plan.task : ''
}

/** @param {any} plan */
function limitsOf(plan, config) {
  return {
    timeoutMs: plan?.requestedLimits?.timeoutMs ?? config.executionTimeoutMs,
    memoryMb: plan?.requestedLimits?.memoryMb ?? config.memoryLimitMb,
    source: plan?.requestedLimits ? 'plan' : 'config',
  }
}

/** @param {any} primary */
function primaryView(primary) {
  if (!primary) return { status: 'not_run' }
  return {
    status: primary.ok ? 'completed' : primary.executed === false ? 'not_run' : 'failed',
    exitCode: primary.exitCode ?? null,
    signal: primary.signal ?? null,
    timedOut: primary.timedOut === true,
    denied: primary.denied === true,
    durationMs: primary.durationMs ?? null,
    stdoutHead: primary.stdoutHead ?? '',
    stdoutTail: primary.stdoutTail ?? '',
    stdoutDigest: primary.stdoutDigest ?? null,
    stderrHead: primary.stderrHead ?? '',
    stderrTail: primary.stderrTail ?? '',
    stderrDigest: primary.stderrDigest ?? null,
    stdoutTruncated: primary.stdoutTruncated === true,
    stderrTruncated: primary.stderrTruncated === true,
    redactions: primary.redactions ?? 0,
    sandbox: primary.sandbox ?? null,
    result: primary.result ?? null,
    report: primary.report ?? null,
    error: primary.error ?? null,
    scratch: primary.scratch ?? null,
  }
}

/** @param {any} verdict @param {any} verifier */
function verificationView(verdict, verifier) {
  if (!verdict) {
    return {
      status: 'not_run',
      tier: 'none',
      checks: [],
      answerAgreement: 'not-compared',
      answerDiff: null,
      crossModel: { status: 'not-run', reason: '' },
      reason: '',
      exitCode: null,
    }
  }
  return {
    status: verdict.status,
    tier: verdict.tier ?? 'none',
    checks: Array.isArray(verdict.checks) ? verdict.checks : [],
    answerAgreement: verdict.answerAgreement ?? 'not-compared',
    answerDiff: verdict.answerDiff ?? null,
    crossModel: verdict.crossModel ?? { status: 'not-run', reason: '' },
    reason: verdict.reason ?? '',
    exitCode: verifier?.exitCode ?? null,
    timedOut: verifier?.timedOut === true,
    denied: verifier?.denied === true,
    stdoutHead: verifier?.stdoutHead ?? '',
    stdoutTail: verifier?.stdoutTail ?? '',
    stdoutDigest: verifier?.stdoutDigest ?? null,
    stderrHead: verifier?.stderrHead ?? '',
    stderrTail: verifier?.stderrTail ?? '',
    stderrDigest: verifier?.stderrDigest ?? null,
    stdout: verifier?.stdout ?? '',
    stderr: verifier?.stderr ?? '',
    result: verifier?.result ?? null,
    error: verifier?.error ?? null,
  }
}

/**
 * Every early return uses this shape: primary/verification are objects, never
 * null, so the tool-output schema cannot reject a failure path.
 * @param {{
 *   status: string, failureKind: string, reason: string,
 *   attempt: number, maxAttempts: number, planRevision: number, taskId: string,
 *   task: string, limits: any, primary?: any, verification?: any, next?: string,
 * }} input
 */
function failureValue(input) {
  return {
    ok: false,
    status: input.status,
    failureKind: input.failureKind,
    reason: input.reason,
    attempt: input.attempt,
    maxAttempts: input.maxAttempts,
    planRevision: input.planRevision,
    taskId: input.taskId,
    task: input.task,
    primary: input.primary ?? { status: 'not_run' },
    verification: input.verification ?? verificationView(null, null),
    limits: input.limits ?? { timeoutMs: null, memoryMb: null, source: 'unset' },
    artifacts: [],
    pinned: false,
    next: input.next ?? nextStep(input.failureKind, { attempt: input.attempt, maxAttempts: input.maxAttempts, detail: input.reason }),
  }
}

/**
 * @param {any} built
 */
function outcomeValue(built) {
  return {
    ok: built.status === 'protocol_verified' || built.status === 'cross_verified',
    status: built.status,
    failureKind: built.failureKind ?? '',
    reason: built.reason ?? '',
    attempt: built.attempt,
    maxAttempts: built.maxAttempts,
    planRevision: built.planRevision,
    taskId: built.taskId,
    task: built.task,
    primary: primaryView(built.primary),
    verification: verificationView(built.verdict, built.verifier),
    limits: built.limits,
    artifacts: built.artifacts ?? [],
    pinned: built.status === 'protocol_verified' || built.status === 'cross_verified',
    next: nextStep(built.failureKind ?? (built.status === 'cross_verified' || built.status === 'protocol_verified' ? 'verified' : built.status), {
      attempt: built.attempt,
      maxAttempts: built.maxAttempts,
      detail: built.reason,
    }),
    startedAt: built.startedAt,
    finishedAt: built.finishedAt,
    durationMs: built.primary?.durationMs ?? null,
    preflight: built.preflight ?? null,
  }
}

/**
 * @param {any} value
 */
function renderText(value) {
  if (!isPlainObject(value)) return 'PAL: unreadable result.'
  const lines = []
  const status = String(value.status ?? 'unknown')
  const headline =
    status === 'cross_verified'
      ? 'CROSS-VERIFIED'
      : status === 'protocol_verified'
        ? 'CROSS-CHECKED'
        : 'NOT CROSS-CHECKED'
  lines.push(`PAL RUN — attempt ${value.attempt ?? '?'}/${value.maxAttempts ?? '?'} — revision ${value.planRevision ?? 0}`)
  lines.push(`PAL STATUS: ${headline}`)
  lines.push(`Status: ${status}${value.failureKind ? ` (${value.failureKind})` : ''}`)
  if (typeof value.task === 'string' && value.task !== '') lines.push(`Task: ${value.task}`)
  if (typeof value.reason === 'string' && value.reason !== '') lines.push(`Reason: ${value.reason}`)
  const primary = isPlainObject(value.primary) ? value.primary : null
  if (primary && primary.status !== 'not_run') {
    lines.push('')
    lines.push('Execution')
    lines.push(
      `outcome: ${primary.exitCode === null || primary.exitCode === undefined ? 'no exit code' : `exit ${primary.exitCode}`}${
        primary.timedOut ? ' · timed out' : ''
      }${primary.denied ? ' · sandbox denied' : ''}${typeof primary.durationMs === 'number' ? ` · ${primary.durationMs} ms` : ''}`,
    )
    if (primary.sandbox) lines.push(`sandbox: ${primary.sandbox.mode ?? '?'} · ${primary.sandbox.enforcement ?? '?'}`)
    if (primary.stdoutHead && primary.stdoutHead.trim() !== '') {
      lines.push('stdout (head):')
      lines.push(primary.stdoutHead.trim())
    }
    if (primary.stdoutTail && primary.stdoutTail.trim() !== '') {
      lines.push('stdout (tail):')
      lines.push(primary.stdoutTail.trim())
    }
    if (primary.stdoutDigest) lines.push(`stdout digest: ${primary.stdoutDigest}`)
    if (primary.stderrHead && primary.stderrHead.trim() !== '') {
      lines.push('stderr (head):')
      lines.push(primary.stderrHead.trim())
    }
    if (primary.stderrTail && primary.stderrTail.trim() !== '') {
      lines.push('stderr (tail):')
      lines.push(primary.stderrTail.trim())
    }
    if (primary.redactions) lines.push(`redactions: ${primary.redactions}`)
  }
  const verification = isPlainObject(value.verification) ? value.verification : null
  if (verification && verification.status !== 'not_run') {
    lines.push('')
    lines.push('Cross-check')
    lines.push(`status: ${verification.status}`)
    lines.push(`answer agreement: ${verification.answerAgreement}`)
    if (verification.reason) lines.push(`reason: ${verification.reason}`)
    if (Array.isArray(verification.checks) && verification.checks.length > 0) {
      for (const check of verification.checks.slice(0, 12)) {
        if (!isPlainObject(check)) continue
        lines.push(`${check.passed ? '✓' : '✗'} ${check.name} — actual ${truncate(JSON.stringify(check.actual), 160)} / expected ${truncate(JSON.stringify(check.expected), 160)}${check.detail ? ` (${check.detail})` : ''}`)
      }
    }
    if (verification.answerDiff) lines.push(`answer diff: ${truncate(JSON.stringify(verification.answerDiff), 400)}`)
    const cross = verification.crossModel
    if (isPlainObject(cross) && cross.status && cross.status !== 'not-run') {
      lines.push(`second-model audit: ${cross.status}${cross.model ? ` (${cross.model.provider}/${cross.model.model})` : ''}`)
      for (const concern of (cross.concerns ?? []).slice(0, 4)) lines.push(`- concern: ${concern}`)
      for (const item of (cross.misinterpretations ?? []).slice(0, 4)) lines.push(`- possible misinterpretation: ${item}`)
    }
  }
  if (Array.isArray(value.artifacts) && value.artifacts.length > 0) {
    lines.push('')
    lines.push(`Artifacts: ${value.artifacts.slice(0, 8).map((item) => (isPlainObject(item) ? item.name : String(item))).join(', ')}`)
  }
  if (value.limits) lines.push(`Limits: ${value.limits.timeoutMs} ms, ${value.limits.memoryMb} MB (${value.limits.source})`)
  if (value.pinned) lines.push('Pinned: yes (positive-tier artifacts are retained)')
  if (typeof value.next === 'string' && value.next !== '') {
    lines.push('')
    lines.push(`Next: ${value.next}`)
  }
  return truncate(lines.join('\n'), RENDER_LIMIT)
}

/** @param {any} value */
function renderPlan(value) {
  if (!isPlainObject(value)) return 'PAL plan: unreadable result.'
  if (value.ok !== true) {
    const lines = [`PAL PLAN — rejected (${value.status ?? 'unknown'})`, `Reason: ${value.reason ?? ''}`]
    for (const item of value.checklist ?? []) if (item && item.ok === false) lines.push(`- ${item.field}: ${item.message}`)
    if (value.next) lines.push('', `Next: ${value.next}`)
    return truncate(lines.join('\n'), RENDER_LIMIT)
  }
  if (value.status === 'no_compute') {
    return truncate(
      [
        'PAL PLAN — no computation needed',
        `Question: ${value.plan?.question ?? ''}`,
        `Rationale: ${value.plan?.rationale ?? ''}`,
        '',
        'Answer directly from reasoning and research; do not call pal_run.',
      ].join('\n'),
      RENDER_LIMIT,
    )
  }
  const plan = isPlainObject(value.plan) ? value.plan : {}
  const lines = [
    `PAL PLAN — recorded (revision ${value.planRevision ?? 0}; attempts ${value.attempt?.used ?? 0}/${value.attempt?.max ?? '?'})`,
    `Question: ${plan.question ?? ''}`,
    `Observable: ${plan.observable ?? ''}`,
    `Units: ${plan.units ?? ''}`,
    `Algorithm: ${plan.algorithm ?? ''}`,
    `Complexity: ${plan.complexity ?? ''}`,
    `Limit case: ${plan.limitCase ?? ''}`,
    `Data provenance: ${plan.dataProvenance ?? ''}`,
    `Expected output: ${plan.expectedOutput ?? ''}`,
    `Properties: ${(plan.verificationProperties ?? []).map((item) => `${item.name} [${item.kind}]`).join('; ') || '—'}`,
  ]
  if (plan.requestedLimits) lines.push(`Requested limits: ${plan.requestedLimits.timeoutMs} ms, ${plan.requestedLimits.memoryMb} MB`)
  if (Array.isArray(value.diff?.changed) && value.diff.changed.length > 0) {
    lines.push(`Plan changes: ${value.diff.changed.map((item) => item.field).join(', ')}`)
  }
  if (value.next) lines.push('', `Next: ${value.next}`)
  return truncate(lines.join('\n'), RENDER_LIMIT)
}

/**
 * @param {any} input
 */
function buildOutcome(input) {
  const positive = input.status === 'protocol_verified' || input.status === 'cross_verified'
  const value = outcomeValue(input)
  const summary = {
    runId: input.runId,
    attempt: input.attempt,
    maxAttempts: input.maxAttempts,
    status: input.status,
    failureKind: input.failureKind ?? null,
    tier: input.verdict?.tier ?? 'none',
    task: input.task,
    taskId: input.taskId,
    planRevision: input.planRevision,
    startedAt: input.startedAt,
    finishedAt: input.finishedAt,
    durationMs: input.primary?.durationMs ?? null,
    primary: {
      status: input.primary?.ok ? 'completed' : input.primary?.executed === false ? 'not_run' : 'failed',
      exitCode: input.primary?.exitCode ?? null,
      timedOut: input.primary?.timedOut === true,
      denied: input.primary?.denied === true,
      durationMs: input.primary?.durationMs ?? null,
      sandbox: input.primary?.sandbox ?? null,
      redactions: input.primary?.redactions ?? 0,
    },
    verification: input.verdict
      ? {
          status: input.verdict.status,
          tier: input.verdict.tier,
          checksPassed: (input.verdict.checks ?? []).filter((check) => check.passed).length,
          checksTotal: (input.verdict.checks ?? []).length,
          answerAgreement: input.verdict.answerAgreement,
          reason: input.verdict.reason,
          crossModel: input.verdict.crossModel ?? null,
        }
      : null,
    artifacts: value.artifacts,
    limits: input.limits,
    reason: input.reason,
    pinned: positive,
    crossModel: input.verdict?.crossModel ?? null,
  }
  const detail = {
    runId: input.runId,
    attempt: input.attempt,
    maxAttempts: input.maxAttempts,
    status: input.status,
    failureKind: input.failureKind ?? null,
    tier: input.verdict?.tier ?? 'none',
    task: input.task,
    taskId: input.taskId,
    planRevision: input.planRevision,
    plan: input.plan,
    program: text(input.program, 200_000),
    verificationProgram: text(input.verificationProgram, 200_000),
    primary: input.primary
      ? {
          exitCode: input.primary.exitCode ?? null,
          signal: input.primary.signal ?? null,
          timedOut: input.primary.timedOut === true,
          denied: input.primary.denied === true,
          durationMs: input.primary.durationMs ?? null,
          sandbox: input.primary.sandbox ?? null,
          stdout: text(input.primary.stdout, 32_000),
          stderr: text(input.primary.stderr, 32_000),
          result: input.primary.result ?? null,
          report: input.primary.report ?? null,
          error: input.primary.error ?? null,
          redactions: input.primary.redactions ?? 0,
        }
      : null,
    verification: input.verdict
      ? {
          ...input.verdict,
          stdout: text(input.verifier?.stdout, 32_000),
          stderr: text(input.verifier?.stderr, 32_000),
          result: input.verifier?.result ?? null,
          error: input.verifier?.error ?? null,
        }
      : null,
    preflight: input.preflight ?? null,
    artifacts: value.artifacts,
    limits: input.limits,
    startedAt: input.startedAt,
    finishedAt: input.finishedAt,
  }
  return { value, summary, detail }
}

/**
 * @param {{
 *   config: any,
 *   engine: any,
 *   runner: any,
 *   runStore: any,
 *   runtime: any,
 *   crossVerifier: any,
 *   log?: { warn: (message: string) => void },
 * }} options
 */
export function createTools(options) {
  const { config, engine, runner, runStore, runtime, crossVerifier, log } = options
  const doPreflight = typeof options.preflight === 'function' ? options.preflight : runPreflight
  return [planTool(), runTool()]

  function planTool() {
    return {
      name: 'pal_plan',
      description:
        'Record the structured plan for a computational task. Call before pal_run. A plan revision keeps the same attempt budget; only a new user turn starts a new task.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        required: ['question'],
        properties: {
          computation_needed: {
            type: 'boolean',
            description: 'Set false when the task is a judgement/explanation and computation would not help; then supply rationale and answer directly.',
          },
          question: { type: 'string', description: 'The exact question or result to establish. At most 2000 characters.' },
          observable: { type: 'string', description: 'The observable quantity the programs compute. Required for computation.' },
          units: { type: 'string', description: 'Units or "dimensionless". Required.' },
          algorithm: { type: 'string', description: 'Algorithm/method and why execution is appropriate. Required.' },
          complexity: { type: 'string', description: 'Expected time/space complexity and the largest planned input. Required.' },
          limit_case: { type: 'string', description: 'The boundary/limit case the verification will exercise. Required.' },
          data_provenance: { type: 'string', description: 'Where inputs came from: task, workspace:<path>, external:none, … Required.' },
          expected_output: { type: 'string', description: 'The exact answer or artifact. Required.' },
          verification_properties: {
            type: 'array',
            description: 'Host-decodable properties: [{name, kind}], kind equals|within|conservation|sign|relation|answer. Include at least one kind:"answer" property. At least one property overall.',
            items: { type: 'object' },
          },
          requested_limits: {
            type: 'object',
            description: 'Optional {timeout_ms, memory_mb} within the configured caps; shown before execution.',
          },
          answer_tolerance: {
            type: 'object',
            description:
              'Optional {rtol, atol} for answer agreement, overriding the configured default (rtol 1e-6, atol 1e-9). Use only when the domain needs a specific precision.',
          },
          constraints: { type: 'array', items: { type: 'string' }, description: 'Inputs, units, and rules. At most 20.' },
          change_note: { type: 'string', description: 'Required on a plan revision: what changed and why.' },
          rationale: { type: 'string', description: 'Required when computation_needed is false.' },
        },
      },
      output: {
        schema: {
          type: 'object',
          properties: {
            ok: { type: 'boolean' },
            status: { type: 'string' },
            failureKind: { type: 'string' },
            plan: { type: 'object' },
            attempt: { type: 'object' },
            planRevision: { type: 'number' },
            checklist: { type: 'array' },
            diff: { type: 'object' },
            next: { type: 'string' },
          },
          required: ['ok', 'status'],
        },
        render(args, value) {
          return [{ type: 'text', text: renderPlan(value) }]
        },
      },
      presentCall() {
        return { card: 'generic', title: 'PAL plan', kind: 'other' }
      },
      isConcurrencySafe() {
        return false
      },
      async execute(args, exec) {
        const sessionId = sessionOf(exec)
        if (sessionId === '') return { ok: false, status: 'no_session', failureKind: 'no_session', reason: 'PAL requires an agent session.' }
        if (!engine.isOn(sessionId)) return { ok: false, status: 'disabled', failureKind: 'disabled', reason: 'PAL Mode is off.' }
        const recorded = engine.recordPlan(sessionId, isPlainObject(args) ? args : {})
        if (!recorded.ok) {
          return {
            ok: false,
            status: recorded.status,
            failureKind: recorded.failureKind,
            reason: recorded.reason,
            attempt: recorded.attempt,
            maxAttempts: config.maxAttempts,
            checklist: recorded.checklist,
            next: recorded.next,
          }
        }
        return {
          ok: true,
          status: recorded.status,
          failureKind: '',
          plan: recorded.plan,
          attempt: recorded.attempt,
          maxAttempts: config.maxAttempts,
          planRevision: recorded.planRevision,
          checklist: recorded.checklist,
          diff: recorded.diff ?? { changed: [], count: 0 },
          next: recorded.next,
        }
      },
    }
  }

  function runTool() {
    return {
      name: 'pal_run',
      description:
        'Run a Python program in a confined sandbox plus a separate verifier, and return a Host-decoded cross-check verdict. Requires pal_plan. A clean exit alone is never a positive tier; answers and Host-decodable checks are mandatory.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        required: ['program', 'verification_program'],
        properties: {
          program: {
            type: 'string',
            description:
              'Python program. Write {"answer": <json>} to the path in PAL_RESULT. Writes are limited to the run/scratch directories; network and process creation are blocked. At most 200000 characters.',
          },
          verification_program: {
            type: 'string',
            description:
              'Independent verifier in a fresh process. Write {"answer": <json>, "checks": [...]} to PAL_RESULT. Checks must use Host-decoded kinds equals|within|conservation|sign|relation with actual/expected observations and no pass booleans. Cover every plan property. Read primary facts from PAL_PRIMARY.',
          },
          language: { type: 'string', enum: ['python'], description: 'Only Python is available.' },
          attempt_note: {
            type: 'string',
            description: 'Required on a retry: what changed in the approach. At most 1000 characters.',
          },
        },
      },
      output: {
        schema: {
          type: 'object',
          properties: {
            ok: { type: 'boolean' },
            status: { type: 'string' },
            failureKind: { type: 'string' },
            attempt: { type: 'number' },
            maxAttempts: { type: 'number' },
            primary: { type: 'object' },
            verification: { type: 'object' },
            limits: { type: 'object' },
            artifacts: { type: 'array' },
            pinned: { type: 'boolean' },
            next: { type: 'string' },
          },
          required: ['ok', 'status'],
        },
        render(args, value) {
          return [{ type: 'text', text: renderText(value) }]
        },
      },
      presentCall() {
        return { card: 'generic', title: 'PAL check', kind: 'execute' }
      },
      isConcurrencySafe() {
        return false
      },
      async execute(args, exec) {
        const sessionId = sessionOf(exec)
        const basics = () => {
          const snapshot = engine.snapshot(sessionId)
          return {
            attempt: snapshot.attempt.used,
            maxAttempts: config.maxAttempts,
            planRevision: snapshot.planRevision,
            taskId: snapshot.taskId ?? '',
            task: taskOf(snapshot.plan),
            limits: snapshot.limits,
          }
        }
        if (sessionId === '') {
          return failureValue({ status: 'no_session', failureKind: 'no_session', reason: 'PAL requires an agent session.', attempt: 0, maxAttempts: config.maxAttempts, planRevision: 0, taskId: '', task: '', limits: null })
        }
        if (!engine.isOn(sessionId)) {
          return failureValue({ status: 'disabled', failureKind: 'disabled', reason: 'PAL Mode is off.', attempt: 0, maxAttempts: config.maxAttempts, planRevision: 0, taskId: '', task: '', limits: null })
        }
        const input = isPlainObject(args) ? args : {}
        const program = typeof input.program === 'string' ? input.program : ''
        const verificationProgram = typeof input.verification_program === 'string' ? input.verification_program : ''
        const language = typeof input.language === 'string' ? input.language : 'python'
        if (language !== 'python') {
          const base = basics()
          return failureValue({ status: 'unsupported_language', failureKind: 'unsupported_language', reason: 'Only Python is available.', ...base })
        }
        const capability = await runtime.resolve()
        if (!capability.ok) {
          const base = basics()
          return failureValue({
            status: 'runtime_unavailable',
            failureKind: 'runtime_unavailable',
            reason: capability.reason || 'No Python 3 interpreter is available.',
            ...base,
          })
        }

        const preflight = doPreflight({
          program,
          verificationProgram,
          pythonPath: capability.path,
          maxProgramChars: config.maxProgramChars,
          requireVerification: config.requireVerification,
        })
        const preflightBase = basics()
        if (!preflight.ok) {
          return failureValue({
            status: 'preflight_failed',
            failureKind: preflight.failureKind,
            reason: preflight.reason,
            ...preflightBase,
            next: nextStep(preflight.failureKind, { attempt: preflightBase.attempt, maxAttempts: config.maxAttempts, detail: preflight.reason }),
          })
        }

        const approachHash = hashText(`${preflight.digests.program}\n---\n${preflight.digests.verifier}`)
        const begin = engine.beginRun(sessionId, {
          program,
          verificationProgram,
          attemptNote: input.attempt_note,
          approachHash,
        })
        if (!begin.ok) {
          return failureValue({
            status: begin.status,
            failureKind: begin.failureKind ?? begin.status,
            reason: begin.reason,
            attempt: begin.attempt?.used ?? preflightBase.attempt,
            maxAttempts: config.maxAttempts,
            planRevision: preflightBase.planRevision,
            taskId: preflightBase.taskId,
            task: preflightBase.task,
            limits: preflightBase.limits,
            next: begin.next,
          })
        }

        const snapshot = engine.snapshot(sessionId)
        const plan = snapshot.plan
        const limits = begin.limits ?? limitsOf(plan, config)
        const task = taskOf(plan)
        const startedAt = Date.now()
        let scratchDir = null
        try {
          scratchDir = runStore.ensureScratch(sessionId, begin.taskId)
        } catch (error) {
          log?.warn(`could not create PAL scratch directory: ${error instanceof Error ? error.message : String(error)}`)
        }

        /** @type {any} */
        let primary
        try {
          primary = await runner.execute({
            sessionId,
            runId: begin.runId,
            kind: 'primary',
            code: program,
            timeoutMs: limits.timeoutMs,
            memoryMb: limits.memoryMb,
            scratchDir,
            signal: exec.signal,
          })
        } catch (error) {
          const reason = error instanceof Error ? error.message : String(error)
          engine.rollbackRun(sessionId, `PAL could not start the primary program: ${reason}`)
          return failureValue({ status: 'internal_error', failureKind: 'internal_error', reason, ...preflightBase, attempt: begin.attempt, maxAttempts: config.maxAttempts, planRevision: begin.planRevision, taskId: begin.taskId, task })
        }

        if (!primary.executed) {
          const status = primary.error?.code ?? 'sandbox_unavailable'
          const failureKind = status === 'process_failed' ? 'spawn_failed' : status
          const reason = primary.error?.message ?? 'The program did not start.'
          engine.rollbackRun(sessionId, reason)
          return failureValue({ status, failureKind, reason, ...preflightBase, attempt: begin.attempt, maxAttempts: config.maxAttempts, planRevision: begin.planRevision, taskId: begin.taskId, task })
        }

        /** @type {any} */
        let verifier = null
        /** @type {any} */
        let verdict
        let status
        let failureKind = null
        let reason = ''

        try {
          if (!primary.ok) {
            failureKind =
              primary.error?.code === 'timeout'
                ? 'timeout'
                : primary.error?.code === 'denied'
                  ? 'sandbox_denied'
                  : primary.error?.code === 'aborted'
                    ? 'aborted'
                    : 'execution_failed'
            status = failureKind === 'sandbox_denied' ? 'sandbox_denied' : failureKind
            reason = primary.error?.message ?? `The program exited with code ${primary.exitCode}.`
            verdict = { status: 'unverified', failureKind, reason, checks: [], answerAgreement: 'not-compared', answerDiff: null, tier: 'none', crossModel: { status: 'not-run', reason: '' } }
          } else {
            engine.beginVerification(sessionId)
            if (verificationProgram.trim() !== '') {
              verifier = await runner.execute({
                sessionId,
                runId: begin.runId,
                kind: 'verify',
                code: verificationProgram,
                primaryFacts: {
                  exitCode: primary.exitCode,
                  result: primary.result,
                  stdout: truncate(primary.stdout, 8_000),
                  stderr: truncate(primary.stderr, 8_000),
                },
                timeoutMs: limits.timeoutMs,
                memoryMb: limits.memoryMb,
                scratchDir,
                signal: exec.signal,
              })
            }
            verdict = evaluateAttempt({ primary, verifier, plan, config })
            status = verdict.status
            failureKind = verdict.failureKind
            reason = verdict.reason
            if (
              failureKind === 'sandbox_unavailable' ||
              failureKind === 'runtime_unavailable' ||
              failureKind === 'preflight_unavailable'
            ) {
              status = failureKind
            }

            if (status === 'protocol_verified' && crossVerifier?.enabled) {
              engine.beginCrossVerification(sessionId)
              const cross = await crossVerifier.audit({
                sessionId,
                plan,
                program,
                verificationProgram,
                primary,
                verifier,
                checks: verdict.checks,
                answer: primary.result?.answer,
                signal: exec.signal,
              })
              const confident =
                config.crossVerifierRequireConfidence !== true ||
                cross.confidence === 'high' ||
                cross.confidence === 'medium'
              if (cross.status === 'agrees' && confident) {
                verdict = { ...verdict, status: 'cross_verified', tier: 'cross_model', crossModel: cross }
                status = 'cross_verified'
                failureKind = null
                reason = ''
              } else if (cross.status === 'agrees') {
                // An auditor that agrees without enough confidence cannot
                // upgrade the tier; it must not silently count as a pass.
                verdict = {
                  ...verdict,
                  crossModel: { ...cross, status: 'inconclusive', reason: 'the audit agreed with low confidence' },
                }
              } else if (cross.status === 'disagrees') {
                verdict = {
                  ...verdict,
                  ok: false,
                  status: 'unverified',
                  failureKind: 'cross_model_disagrees',
                  reason: cross.reason || 'the second-model audit disagrees',
                  tier: 'none',
                  crossModel: cross,
                }
                status = verdict.status
                failureKind = verdict.failureKind
                reason = verdict.reason
              } else {
                verdict = { ...verdict, crossModel: cross }
              }
            } else {
              verdict = { ...verdict, crossModel: { status: 'disabled', reason: crossVerifier?.enabled ? '' : 'cross-model audit is disabled' } }
            }
          }
        } catch (error) {
          failureKind = 'internal_error'
          status = 'unverified'
          reason = `PAL hit an internal error while running the attempt: ${error instanceof Error ? error.message : String(error)}`
          verdict = { status: 'unverified', failureKind, reason, checks: [], answerAgreement: 'not-compared', answerDiff: null, tier: 'none', crossModel: { status: 'failed', reason } }
        }

        const finishedAt = Date.now()
        const built = buildOutcome({
          runId: begin.runId,
          attempt: begin.attempt,
          maxAttempts: config.maxAttempts,
          planRevision: begin.planRevision,
          taskId: begin.taskId,
          task,
          plan,
          program,
          verificationProgram,
          startedAt,
          finishedAt,
          primary,
          verifier,
          verdict,
          status,
          failureKind,
          reason,
          limits,
          preflight,
        })
        try {
          engine.finishRun(sessionId, { ...built.summary, detail: built.detail })
        } catch (error) {
          log?.warn(`could not settle PAL run: ${error instanceof Error ? error.message : String(error)}`)
        }
        return built.value
      },
    }
  }
}
