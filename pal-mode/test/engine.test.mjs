import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { resolveConfig } from '../lib/config.js'
import { createEngine } from '../lib/engine.js'
import { createRunStore } from '../lib/run-store.js'

function setup(t, overrides = {}) {
  const root = mkdtempSync(join(tmpdir(), 'pal-engine-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const modes = new Map([['s1', 'on']])
  const modeStore = {
    get: (id) => (modes.get(id) === 'on' ? 'on' : 'off'),
    isOn: (id) => modes.get(id) === 'on',
  }
  const config = resolveConfig({ maxAttempts: 3, maxPlanRevisions: 2, ...overrides })
  const runStore = createRunStore({ rootDir: root, retentionRuns: 5, verifiedRunRetention: 5 })
  let clock = 1_000
  const engine = createEngine({ modeStore, runStore, config, now: () => (clock += 10) })
  return { engine, modeStore, modes, runStore, config }
}

function planInput(overrides = {}) {
  return {
    computation_needed: true,
    question: 'sum 1..10',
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

function finish(engine, begin, status = 'protocol_verified') {
  return engine.finishRun('s1', {
    runId: begin.runId,
    attempt: begin.attempt,
    status,
    failureKind: null,
    tier: status === 'cross_verified' ? 'cross_model' : status === 'protocol_verified' ? 'protocol' : 'none',
    task: 'sum 1..10',
    taskId: begin.taskId,
    planRevision: begin.planRevision,
    startedAt: 1,
    finishedAt: 2,
    durationMs: 1,
    primary: { status: 'completed', exitCode: 0 },
    verification: { status },
    artifacts: [],
    limits: begin.limits,
    reason: '',
  })
}

test('a turn creates a task and a plan; the budget starts at zero', (t) => {
  const { engine } = setup(t)
  engine.onTurnStart('s1', 1)
  let snapshot = engine.snapshot('s1')
  assert.equal(snapshot.phase, 'analyzing')
  assert.equal(snapshot.attempt.used, 0)
  assert.ok(snapshot.taskId)
  const planned = engine.recordPlan('s1', planInput())
  assert.equal(planned.ok, true)
  assert.equal(planned.status, 'planned')
  assert.equal(planned.attempt.used, 0)
  snapshot = engine.snapshot('s1')
  assert.equal(snapshot.plan.question, 'sum 1..10')
  assert.equal(snapshot.planRevision, 0)
})

test('a run reserves one attempt and a positive result completes the phase', (t) => {
  const { engine } = setup(t)
  engine.onTurnStart('s1', 1)
  engine.recordPlan('s1', planInput())
  const begin = engine.beginRun('s1', { program: 'print(1)', verificationProgram: 'check', approachHash: 'hash-a' })
  assert.equal(begin.ok, true)
  assert.equal(begin.attempt, 1)
  assert.equal(engine.snapshot('s1').phase, 'executing')
  const summary = finish(engine, begin)
  assert.equal(summary.status, 'protocol_verified')
  assert.equal(summary.pinned, true)
  const snapshot = engine.snapshot('s1')
  assert.equal(snapshot.phase, 'completed')
  assert.equal(snapshot.attempt.used, 1)
  assert.equal(snapshot.runs.length, 1)
})

test('revising the plan does not reset the task budget', (t) => {
  const { engine } = setup(t)
  engine.onTurnStart('s1', 1)
  engine.recordPlan('s1', planInput())
  const first = engine.beginRun('s1', { program: 'a', verificationProgram: 'b', approachHash: 'hash-a' })
  finish(engine, first, 'unverified')
  const revision = engine.recordPlan('s1', planInput({ question: 'sum 1..20', change_note: 'larger input' }))
  assert.equal(revision.ok, true)
  assert.equal(revision.attempt.used, 1)
  const second = engine.beginRun('s1', { program: 'c', verificationProgram: 'd', approachHash: 'hash-b', attemptNote: 'changed' })
  assert.equal(second.ok, true)
  assert.equal(second.attempt, 2)
})

test('plan revisions are capped', (t) => {
  const { engine } = setup(t)
  engine.onTurnStart('s1', 1)
  engine.recordPlan('s1', planInput())
  engine.recordPlan('s1', planInput({ question: 'r1', change_note: 'r1' }))
  engine.recordPlan('s1', planInput({ question: 'r2', change_note: 'r2' }))
  const blocked = engine.recordPlan('s1', planInput({ question: 'r3', change_note: 'r3' }))
  assert.equal(blocked.ok, false)
  assert.equal(blocked.failureKind, 'plan_revision_limit')
})

test('the per-task budget is enforced and a new turn resets it', (t) => {
  const { engine } = setup(t, { maxAttempts: 1 })
  engine.onTurnStart('s1', 1)
  engine.recordPlan('s1', planInput())
  const first = engine.beginRun('s1', { program: 'a', verificationProgram: 'b', approachHash: 'hash-a' })
  finish(engine, first, 'unverified')
  const blocked = engine.beginRun('s1', { program: 'c', verificationProgram: 'd', approachHash: 'hash-b' })
  assert.equal(blocked.ok, false)
  assert.equal(blocked.failureKind, 'budget_exhausted')
  engine.onTurnStart('s1', 2)
  assert.equal(engine.snapshot('s1').attempt.used, 0)
})

test('duplicate approaches and missing retry notes are rejected without consuming a slot', (t) => {
  const { engine } = setup(t)
  engine.onTurnStart('s1', 1)
  engine.recordPlan('s1', planInput())
  const first = engine.beginRun('s1', { program: 'a', verificationProgram: 'b', approachHash: 'hash-a' })
  finish(engine, first, 'unverified')
  const duplicate = engine.beginRun('s1', { program: 'a', verificationProgram: 'b', approachHash: 'hash-a', attemptNote: 'same' })
  assert.equal(duplicate.failureKind, 'duplicate_attempt')
  const noNote = engine.beginRun('s1', { program: 'c', verificationProgram: 'd', approachHash: 'hash-b' })
  assert.equal(noNote.failureKind, 'attempt_note_required')
  const accepted = engine.beginRun('s1', { program: 'c', verificationProgram: 'd', approachHash: 'hash-b', attemptNote: 'changed' })
  assert.equal(accepted.ok, true)
  assert.equal(accepted.attempt, 2)
})

test('a rollback refunds a pre-spawn environment failure', (t) => {
  const { engine } = setup(t)
  engine.onTurnStart('s1', 1)
  engine.recordPlan('s1', planInput())
  const begin = engine.beginRun('s1', { program: 'a', verificationProgram: 'b', approachHash: 'hash-a' })
  engine.rollbackRun('s1', 'sandbox missing')
  const snapshot = engine.snapshot('s1')
  assert.equal(snapshot.attempt.used, 0)
  assert.equal(snapshot.phase, 'unavailable')
})

test('a no-compute plan is recorded without opening execution', (t) => {
  const { engine } = setup(t)
  engine.onTurnStart('s1', 1)
  const result = engine.recordPlan('s1', {
    computation_needed: false,
    question: 'Should this be computed?',
    rationale: 'It is a judgement call.',
  })
  assert.equal(result.ok, true)
  assert.equal(result.status, 'no_compute')
  assert.equal(engine.snapshot('s1').attempt.used, 0)
  const run = engine.beginRun('s1', { program: 'a', verificationProgram: 'b', approachHash: 'h' })
  assert.equal(run.failureKind, 'no_compute')
})

test('cancellation settles the phase and status snapshots carry typed failure', (t) => {
  const { engine, modes } = setup(t)
  engine.onTurnStart('s1', 1)
  engine.recordPlan('s1', planInput())
  const begin = engine.beginRun('s1', { program: 'a', verificationProgram: 'b', approachHash: 'hash-a' })
  engine.cancel('s1', 'cancelled by user')
  assert.equal(engine.snapshot('s1').phase, 'idle')
  modes.set('s1', 'off')
  engine.onModeChanged('s1', 'off')
  assert.equal(engine.snapshot('s1').phase, 'off')
  assert.equal(begin.ok, true)
})
