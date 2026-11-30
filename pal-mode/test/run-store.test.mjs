import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createRunStore, safeSegment } from '../lib/run-store.js'

function makeStore(t, options = {}) {
  const root = mkdtempSync(join(tmpdir(), 'pal-run-store-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const store = createRunStore({ rootDir: root, retentionRuns: 2, verifiedRunRetention: 5, ...options })
  return { root, store }
}

test('safeSegment keeps normal ids and hashes unsafe ones', () => {
  assert.equal(safeSegment('session-1234'), 'session-1234')
  assert.notEqual(safeSegment('../escape'), '../escape')
  assert.match(safeSegment('../../etc/passwd'), /^s-[0-9a-f]+$/u)
})

test('a task round-trips through disk', (t) => {
  const { root, store } = makeStore(t)
  const task = {
    turn: 2,
    taskId: 'task-1',
    attemptsUsed: 1,
    hashes: ['a'],
    revisions: 1,
    planCalls: 2,
    plan: {
      computationNeeded: true,
      question: 'q',
      observable: 'o',
      units: 'u',
      algorithm: 'a',
      complexity: 'c',
      limitCase: 'l',
      dataProvenance: 'd',
      expectedOutput: 'e',
      verificationProperties: [{ name: 'p', kind: 'equals' }],
      requestedLimits: { timeoutMs: 1000, memoryMb: 256, source: 'plan' },
      constraints: [],
      changeNote: '',
      rationale: '',
      revision: 1,
    },
  }
  store.setTask('s1', task)
  const reopened = createRunStore({ rootDir: root, retentionRuns: 2, verifiedRunRetention: 5 })
  const loaded = reopened.getTask('s1')
  assert.equal(loaded.attemptsUsed, 1)
  assert.equal(loaded.plan.question, 'q')
  assert.deepEqual(loaded.plan.verificationProperties, [{ name: 'p', kind: 'equals' }])
  assert.equal(existsSync(join(root, 'sessions', 's1.json')), true)
})

test('legacy v1 plans migrate without crashing', (t) => {
  const { root } = makeStore(t)
  mkdirSync(join(root, 'sessions'), { recursive: true })
  writeFileSync(
    join(root, 'sessions', 's1.json'),
    JSON.stringify({
      version: 1,
      turn: 1,
      plan: { task: 'old', approach: 'old approach', expectedOutput: 'x', attemptsUsed: 2, hashes: ['h'] },
      runs: [],
    }),
  )
  const store = createRunStore({ rootDir: root })
  const task = store.getTask('s1')
  assert.equal(task.attemptsUsed, 2)
  assert.equal(task.plan.legacy, true)
  assert.equal(task.plan.question, 'old')
  assert.equal(task.plan.algorithm, 'old approach')
})

test('unpinned runs use retention, pinned positive runs survive and are capped separately', (t) => {
  const { store } = makeStore(t, { retentionRuns: 1, verifiedRunRetention: 1 })
  store.addRun('s1', { runId: 'r1', status: 'verified', pinned: true, tier: 'protocol' })
  store.addRun('s1', { runId: 'r2', status: 'unverified', pinned: false, tier: 'none' })
  store.addRun('s1', { runId: 'r3', status: 'unverified', pinned: false, tier: 'none' })
  assert.deepEqual(store.listRuns('s1').map((run) => run.runId).sort(), ['r1', 'r3'])
  store.addRun('s1', { runId: 'r4', status: 'cross_verified', pinned: true, tier: 'cross' })
  const ids = store.listRuns('s1').map((run) => run.runId)
  assert.equal(ids.includes('r4'), true)
  assert.equal(ids.length, 2)
})

test('run detail and scratch paths resolve', (t) => {
  const { store } = makeStore(t)
  const runId = 'run-1-a1-aaaa'
  store.writeArtifacts('s1', runId, { 'program.py': 'print(1)' })
  store.addRun('s1', { runId, status: 'protocol_verified', pinned: true }, { program: 'print(1)' })
  assert.equal(store.getRun('s1', runId).program, 'print(1)')
  assert.equal(existsSync(store.runDir('s1', runId)), true)
  const scratch = store.ensureScratch('s1', 'task-1')
  assert.equal(existsSync(scratch), true)
})

test('unknown and malformed run ids return null', (t) => {
  const { store } = makeStore(t)
  store.addRun('s1', { runId: 'run-1-a1-aaaa', status: 'protocol_verified' })
  assert.equal(store.getRun('s1', 'nope'), null)
  assert.equal(store.getRun('s1', '../bad'), null)
})
