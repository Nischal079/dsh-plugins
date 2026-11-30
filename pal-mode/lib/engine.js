import { nextStep } from './failures.js'
import { validatePlan } from './plan.js'
import { hashText, normalizeProgram } from './util.js'

/** Every phase the UI can display. */
export const PHASES = Object.freeze([
  'off',
  'idle',
  'analyzing',
  'planned',
  'executing',
  'verifying',
  'cross_verifying',
  'debugging',
  'completed',
  'verification_failed',
  'unavailable',
])

const POSITIVE_STATUSES = new Set(['protocol_verified', 'cross_verified'])
const ENVIRONMENT_STATUSES = new Set(['sandbox_unavailable', 'runtime_unavailable', 'preflight_unavailable'])
const FAILED_STATUSES = new Set([
  'unverified',
  'verification_failed',
  'execution_failed',
  'timeout',
  'sandbox_denied',
  'contract_failed',
  'check_failed',
  'answer_mismatch',
  'budget_exhausted',
  'cross_model_disagrees',
])

/**
 * Per-session PAL task state machine.
 *
 * The budget is per turn/task. A plan revision preserves attempts and hashes;
 * only a new turn creates a new task. Positive statuses are `protocol_verified`
 * and `cross_verified`; everything else is unverified or an operational failure.
 *
 * @param {{
 *   modeStore: { isOn: (sessionId: string) => boolean, get: (sessionId: string) => string },
 *   runStore: any,
 *   config: any,
 *   log?: { warn: (message: string) => void },
 *   now?: () => number,
 * }} options
 */
export function createEngine(options) {
  const { modeStore, runStore, config } = options
  const log = options.log
  const now = typeof options.now === 'function' ? options.now : Date.now
  /** @type {Map<string, any>} */
  const states = new Map()

  /** @param {string} sessionId */
  function loadState(sessionId) {
    const key = String(sessionId)
    if (states.has(key)) return states.get(key)
    const task = runStore.getTask(key)
    const runs = runStore.listRuns(key)
    const on = modeStore.isOn(key)
    const state = {
      phase: on ? (task?.plan ? 'planned' : 'idle') : 'off',
      detail: on ? 'PAL is on. Waiting for a task.' : '',
      updatedAt: now(),
      busy: false,
      turn: task?.turn ?? runStore.getTurn(key),
      task,
      runs,
    }
    states.set(key, state)
    return state
  }

  /** @param {string} sessionId @param {string} phase @param {string} detail */
  function setPhase(sessionId, phase, detail) {
    const state = loadState(sessionId)
    const next = PHASES.includes(phase) ? phase : 'idle'
    if (state.phase === next && state.detail === detail) return
    state.phase = next
    state.detail = detail
    state.updatedAt = now()
  }

  /** @param {string} sessionId */
  function saveTask(sessionId) {
    const state = loadState(sessionId)
    try {
      runStore.setTask(sessionId, state.task)
    } catch (error) {
      log?.warn(`could not persist PAL task: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  /** @param {string} sessionId @param {number | null} turn */
  function ensureTask(sessionId, turn) {
    const state = loadState(sessionId)
    if (state.task !== null && state.task !== undefined) {
      if (turn === null || turn === undefined || state.task.turn === turn) return state.task
    }
    const nextTurn = Number.isInteger(turn) ? turn : state.turn ?? 0
    const task = {
      turn: nextTurn,
      taskId: `task-${hashText(`${sessionId}:${nextTurn}:${now()}`).slice(0, 12)}`,
      attemptsUsed: 0,
      hashes: [],
      plan: null,
      revisions: 0,
      planCalls: 0,
      lastStatus: null,
      lastFailureKind: null,
    }
    state.task = task
    state.turn = nextTurn
    runStore.setTurn(sessionId, nextTurn)
    saveTask(sessionId)
    return task
  }

  /** @param {any} plan */
  function publicPlan(plan) {
    if (!plan) return null
    return {
      computationNeeded: plan.computationNeeded !== false,
      question: plan.question ?? '',
      observable: plan.observable ?? '',
      units: plan.units ?? '',
      algorithm: plan.algorithm ?? '',
      complexity: plan.complexity ?? '',
      limitCase: plan.limitCase ?? '',
      dataProvenance: plan.dataProvenance ?? '',
      expectedOutput: plan.expectedOutput ?? '',
      verificationProperties: Array.isArray(plan.verificationProperties) ? plan.verificationProperties.map((item) => ({ ...item })) : [],
      requestedLimits: plan.requestedLimits ? { ...plan.requestedLimits } : null,
      answerTolerance: plan.answerTolerance ? { ...plan.answerTolerance } : null,
      constraints: Array.isArray(plan.constraints) ? [...plan.constraints] : [],
      changeNote: plan.changeNote ?? '',
      rationale: plan.rationale ?? '',
      revision: Number.isInteger(plan.revision) ? plan.revision : 0,
      legacy: plan.legacy === true,
    }
  }

  /** @param {any} plan */
  function limitsOf(plan) {
    return {
      timeoutMs: plan?.requestedLimits?.timeoutMs ?? config.executionTimeoutMs,
      memoryMb: plan?.requestedLimits?.memoryMb ?? config.memoryLimitMb,
      source: plan?.requestedLimits ? 'plan' : 'config',
    }
  }

  return {
    /** @param {string} sessionId */
    stateOf(sessionId) {
      return loadState(sessionId)
    },
    /** @param {string} sessionId */
    isOn(sessionId) {
      return modeStore.isOn(sessionId)
    },
    /** @param {string} sessionId @param {string} phase @param {string} [detail] */
    setPhase(sessionId, phase, detail = '') {
      setPhase(sessionId, phase, detail)
    },

    /** @param {string} sessionId @param {'on' | 'off'} mode */
    onModeChanged(sessionId, mode) {
      const state = loadState(sessionId)
      state.busy = false
      state.phase = mode === 'off' ? 'off' : 'idle'
      state.detail = mode === 'off' ? '' : 'PAL is on. Waiting for a task.'
      state.updatedAt = now()
    },

    /** @param {string} sessionId @param {number} turn */
    onTurnStart(sessionId, turn) {
      const state = loadState(sessionId)
      const nextTurn = Number.isInteger(turn) ? turn : state.turn
      if (state.task === null || state.task === undefined || state.task.turn !== nextTurn) {
        state.task = null
        ensureTask(sessionId, nextTurn)
      }
      state.turn = nextTurn
      state.busy = false
      state.runs = runStore.listRuns(sessionId)
      if (modeStore.isOn(sessionId)) {
        state.phase = 'analyzing'
        state.detail = 'Analyzing the task and deciding whether computation helps.'
      } else {
        state.phase = 'off'
        state.detail = ''
      }
      state.updatedAt = now()
    },

    /** @param {string} sessionId */
    onTurnEnd(sessionId) {
      const state = loadState(sessionId)
      state.busy = false
      if (!modeStore.isOn(sessionId)) {
        state.phase = 'off'
        state.detail = ''
        state.updatedAt = now()
        return
      }
      if (['debugging', 'planned', 'executing', 'verifying', 'cross_verifying'].includes(state.phase)) {
        state.phase = 'verification_failed'
        state.detail = 'The turn ended without a cross-checked result.'
      } else if (state.phase === 'analyzing') {
        state.phase = 'idle'
        state.detail = 'No PAL run was needed for this turn.'
      }
      state.updatedAt = now()
    },

    /**
     * Record or revise the structured plan. Revisions preserve the per-task
     * attempt budget.
     * @param {string} sessionId
     * @param {any} rawPlan
     */
    recordPlan(sessionId, rawPlan) {
      const state = loadState(sessionId)
      const task = ensureTask(sessionId, state.turn)
      const previous = task.plan
      const revision = previous ? task.revisions + 1 : 0
      if (previous && revision > config.maxPlanRevisions) {
        const failureKind = 'plan_revision_limit'
        state.lastFailureKind = failureKind
        setPhase(sessionId, 'verification_failed', 'Plan revision limit reached.')
        return {
          ok: false,
          status: failureKind,
          failureKind,
          reason: `the plan revision limit (${config.maxPlanRevisions}) is exhausted for this task`,
          attempt: { used: task.attemptsUsed, max: config.maxAttempts },
          next: nextStep(failureKind, { attempt: task.attemptsUsed, maxAttempts: config.maxAttempts }),
          checklist: [],
        }
      }
      const validated = validatePlan(rawPlan, {
        previous,
        maxAttempts: config.maxAttempts,
        executionTimeoutMs: config.executionTimeoutMs,
        memoryLimitMb: config.memoryLimitMb,
        revision,
      })
      if (!validated.ok) {
        state.lastFailureKind = validated.failureKind ?? 'invalid_plan'
        setPhase(sessionId, previous ? 'planned' : 'idle', 'Plan rejected; fix the checklist.')
        return {
          ok: false,
          status: validated.failureKind ?? 'invalid_plan',
          failureKind: validated.failureKind ?? 'invalid_plan',
          reason: validated.reason ?? 'invalid plan',
          attempt: { used: task.attemptsUsed, max: config.maxAttempts },
          checklist: validated.checklist,
          next: nextStep(validated.failureKind ?? 'invalid_plan', {
            attempt: task.attemptsUsed,
            maxAttempts: config.maxAttempts,
            detail: validated.reason,
          }),
        }
      }

      task.plan = validated.plan
      task.revisions = revision
      task.planCalls += 1
      task.lastFailureKind = null
      saveTask(sessionId)
      if (validated.plan.computationNeeded === false) {
        state.task = task
        setPhase(sessionId, 'idle', 'The plan records that computation is not needed.')
        return {
          ok: true,
          status: 'no_compute',
          plan: publicPlan(task.plan),
          attempt: { used: task.attemptsUsed, max: config.maxAttempts },
          planRevision: revision,
          checklist: validated.checklist,
          diff: validated.diff,
          next: nextStep('no_compute'),
        }
      }
      state.task = task
      setPhase(sessionId, 'planned', 'Plan recorded; write the programs.')
      return {
        ok: true,
        status: 'planned',
        plan: publicPlan(task.plan),
        attempt: { used: task.attemptsUsed, max: config.maxAttempts },
        planRevision: revision,
        checklist: validated.checklist,
        diff: validated.diff,
        next: 'Write the Python program and its independent verifier, then call pal_run.',
      }
    },

    /**
     * Reserve one attempt. Preflight has already run and supplied an
     * AST-canonical approach hash.
     * @param {string} sessionId
     * @param {{ program: string, verificationProgram: string, attemptNote?: string, approachHash?: string }} input
     */
    beginRun(sessionId, input) {
      const state = loadState(sessionId)
      const task = state.task
      if (task === null || task === undefined || task.plan === null) {
        return {
          ok: false,
          status: 'plan_required',
          failureKind: 'plan_required',
          reason: 'Call `pal_plan` for this task before executing code.',
          attempt: { used: 0, max: config.maxAttempts },
          next: nextStep('plan_required'),
        }
      }
      if (task.plan.legacy === true) {
        return {
          ok: false,
          status: 'plan_required',
          failureKind: 'plan_required',
          reason: 'This plan was written under the old v1 rules. Call `pal_plan` again so the properties are Host-decodable.',
          attempt: { used: task.attemptsUsed, max: config.maxAttempts },
          next: nextStep('plan_required'),
        }
      }
      if (task.plan.computationNeeded === false) {
        return {
          ok: false,
          status: 'no_compute',
          failureKind: 'no_compute',
          reason: 'The plan records that computation is not needed.',
          attempt: { used: task.attemptsUsed, max: config.maxAttempts },
          next: nextStep('no_compute'),
        }
      }
      if (state.busy) {
        return {
          ok: false,
          status: 'busy',
          failureKind: 'busy',
          reason: 'Another PAL run is already in progress in this session.',
          attempt: { used: task.attemptsUsed, max: config.maxAttempts },
          next: nextStep('busy'),
        }
      }
      if (task.attemptsUsed >= config.maxAttempts) {
        return {
          ok: false,
          status: 'budget_exhausted',
          failureKind: 'budget_exhausted',
          reason: `The ${config.maxAttempts}-attempt budget for this task is exhausted.`,
          attempt: { used: task.attemptsUsed, max: config.maxAttempts },
          next: nextStep('budget_exhausted'),
        }
      }
      if (config.requireVerification && String(input.verificationProgram ?? '').trim() === '') {
        return {
          ok: false,
          status: 'verification_required',
          failureKind: 'verification_required',
          reason: 'A separate verifier is required for a cross-checked tier.',
          attempt: { used: task.attemptsUsed, max: config.maxAttempts },
          next: nextStep('verification_required'),
        }
      }
      if (task.attemptsUsed > 0) {
        const note = String(input.attemptNote ?? '').trim()
        if (note === '') {
          return {
            ok: false,
            status: 'attempt_note_required',
            failureKind: 'attempt_note_required',
            reason: 'A retry must include `attempt_note` describing what changed.',
            attempt: { used: task.attemptsUsed, max: config.maxAttempts },
            next: nextStep('attempt_note_required'),
          }
        }
        if (note.length > 1_000) {
          return {
            ok: false,
            status: 'attempt_note_required',
            failureKind: 'attempt_note_required',
            reason: '`attempt_note` must be at most 1000 characters.',
            attempt: { used: task.attemptsUsed, max: config.maxAttempts },
            next: nextStep('attempt_note_required'),
          }
        }
      }
      const approachHash =
        typeof input.approachHash === 'string' && input.approachHash !== ''
          ? input.approachHash
          : hashText(`${normalizeProgram(input.program)}\n---\n${normalizeProgram(input.verificationProgram)}`)
      if (task.hashes.includes(approachHash)) {
        return {
          ok: false,
          status: 'duplicate_attempt',
          failureKind: 'duplicate_attempt',
          reason: 'This approach was already attempted for this task. Change the algorithm or the verification.',
          attempt: { used: task.attemptsUsed, max: config.maxAttempts },
          next: nextStep('duplicate_attempt'),
        }
      }

      task.attemptsUsed += 1
      task.hashes = [...task.hashes, approachHash].slice(-50)
      task.lastFailureKind = null
      state.task = task
      state.busy = true
      saveTask(sessionId)
      setPhase(sessionId, 'executing', 'Running the primary program in the confined runtime.')
      const attempt = task.attemptsUsed
      const runId = `${now().toString(36)}-a${attempt}-${approachHash.slice(0, 8)}`
      return {
        ok: true,
        runId,
        attempt,
        maxAttempts: config.maxAttempts,
        taskId: task.taskId,
        planRevision: task.revisions,
        limits: limitsOf(task.plan),
      }
    },

    /** @param {string} sessionId */
    beginVerification(sessionId) {
      setPhase(sessionId, 'verifying', 'Running the independent verifier in a fresh process.')
    },

    /** @param {string} sessionId */
    beginCrossVerification(sessionId) {
      setPhase(sessionId, 'cross_verifying', 'Host checks passed; a distinct model is auditing the premises.')
    },

    /** @param {string} sessionId @param {string} reason */
    rollbackRun(sessionId, reason) {
      const state = loadState(sessionId)
      const task = state.task
      if (task && task.attemptsUsed > 0) {
        task.attemptsUsed -= 1
        task.hashes = task.hashes.slice(0, -1)
        saveTask(sessionId)
      }
      state.busy = false
      setPhase(sessionId, 'unavailable', reason)
    },

    /** @param {string} sessionId @param {string} reason */
    cancel(sessionId, reason = 'The run was cancelled.') {
      const state = loadState(sessionId)
      state.busy = false
      state.lastFailureKind = 'aborted'
      setPhase(sessionId, modeStore.isOn(sessionId) ? 'idle' : 'off', reason)
      state.updatedAt = now()
    },

    /**
     * Persist a finished attempt and settle the phase.
     * @param {string} sessionId
     * @param {any} report
     */
    finishRun(sessionId, report) {
      const state = loadState(sessionId)
      const task = state.task
      const positive = POSITIVE_STATUSES.has(report.status)
      const pinned = positive && config.pinVerifiedRuns !== false
      const summary = {
        runId: report.runId,
        attempt: report.attempt,
        maxAttempts: config.maxAttempts,
        status: report.status,
        failureKind: report.failureKind ?? null,
        tier: report.tier ?? (positive ? 'protocol' : 'none'),
        task: report.task ?? '',
        taskId: report.taskId ?? task?.taskId ?? '',
        planRevision: report.planRevision ?? task?.revisions ?? 0,
        startedAt: report.startedAt,
        finishedAt: report.finishedAt,
        durationMs: report.durationMs ?? null,
        primary: report.primary ?? null,
        verification: report.verification ?? null,
        artifacts: Array.isArray(report.artifacts) ? report.artifacts : [],
        limits: report.limits ?? null,
        reason: report.reason ?? '',
        pinned,
      }
      state.runs = [summary, ...state.runs.filter((item) => item.runId !== summary.runId)].slice(0, 200)
      state.busy = false
      state.updatedAt = now()
      if (task) {
        task.lastStatus = report.status
        task.lastFailureKind = report.failureKind ?? null
        saveTask(sessionId)
      }

      if (!modeStore.isOn(sessionId)) {
        setPhase(sessionId, 'off', '')
      } else if (positive) {
        setPhase(sessionId, 'completed', report.status === 'cross_verified' ? 'Cross-verified by a distinct model audit.' : 'Cross-checked by Host-decoded checks.')
      } else if (ENVIRONMENT_STATUSES.has(report.status)) {
        setPhase(sessionId, 'unavailable', report.reason || 'The execution environment is unavailable.')
      } else if (report.status === 'aborted') {
        setPhase(sessionId, 'idle', 'The run was cancelled.')
      } else if (FAILED_STATUSES.has(report.status) || report.failureKind) {
        const left = (task?.attemptsUsed ?? 0) < config.maxAttempts
        if (left) {
          setPhase(sessionId, 'debugging', 'The attempt failed; read the typed failure and change the approach.')
        } else {
          setPhase(sessionId, 'verification_failed', 'Attempt budget exhausted without a cross-checked result.')
        }
      } else {
        setPhase(sessionId, 'idle', 'Run finished.')
      }

      try {
        runStore.addRun(sessionId, summary, report.detail ?? null)
      } catch (error) {
        log?.warn(`could not persist PAL run: ${error instanceof Error ? error.message : String(error)}`)
      }
      return summary
    },

    /** @param {string} sessionId */
    snapshot(sessionId) {
      const state = loadState(sessionId)
      const on = modeStore.isOn(sessionId)
      const plan = state.task?.plan ?? null
      return {
        sessionId: String(sessionId),
        mode: on ? 'on' : 'off',
        phase: on ? (state.phase === 'off' ? 'idle' : state.phase) : 'off',
        detail: on ? state.detail : '',
        busy: state.busy,
        updatedAt: state.updatedAt,
        taskId: state.task?.taskId ?? null,
        planRevision: state.task?.revisions ?? 0,
        planCalls: state.task?.planCalls ?? 0,
        plan: publicPlan(plan),
        attempt: { used: state.task?.attemptsUsed ?? 0, max: config.maxAttempts },
        limits: limitsOf(plan),
        lastFailureKind: state.task?.lastFailureKind ?? null,
        runs: state.runs.map((run) => ({ ...run })),
      }
    },

    /** @param {string} sessionId @param {string} runId */
    getRunDetail(sessionId, runId) {
      return runStore.getRun(sessionId, runId)
    },

    /** @param {string} sessionId */
    forget(sessionId) {
      states.delete(String(sessionId))
    },

    dispose() {
      states.clear()
    },
  }
}
