import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { resolveConfig } from '../lib/config.js'
import { createEngine } from '../lib/engine.js'
import { createRunStore } from '../lib/run-store.js'
import { createTools } from '../lib/tools.js'
import { hashText } from '../lib/util.js'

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
    verification_properties: [{ name: 'sum', kind: 'equals' }, { name: 'final answer', kind: 'answer' }],
    ...overrides,
  }
}

function executed(overrides = {}) {
  return {
    ok: true,
    executed: true,
    exitCode: 0,
    signal: null,
    timedOut: false,
    denied: false,
    durationMs: 12,
    stdout: '55\n',
    stderr: '',
    stdoutHead: '55\n',
    stdoutTail: '',
    stdoutDigest: 'sha256:stdout',
    stderrHead: '',
    stderrTail: '',
    stderrDigest: 'sha256:stderr',
    stdoutTruncated: false,
    stderrTruncated: false,
    redactions: 0,
    sandbox: { mode: 'workspace-write', enforcement: 'full', denied: false },
    result: { answer: 55 },
    report: { ok: true, exitCode: 0 },
    artifacts: [{ name: 'primary/program.py', bytes: 20 }],
    scratch: { mode: 'task', dir: '/tmp/scratch' },
    error: null,
    ...overrides,
  }
}

function verifierResult(overrides = {}) {
  return executed({
    stdout: 'verified\n',
    result: {
      answer: 55,
      checks: [
        { name: 'sum', kind: 'equals', actual: 55, expected: 55 },
        { name: 'final answer', kind: 'answer', expected: 55 },
      ],
      ...overrides,
    },
  })
}

function setup(t, { maxAttempts = 3, cross = false, crossConfidence = 'high' } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'pal-tools-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const modeStore = { isOn: () => true, get: () => 'on' }
  const config = resolveConfig({ maxAttempts, maxPlanRevisions: 3 })
  const runStore = createRunStore({ rootDir: root, retentionRuns: 10, verifiedRunRetention: 10 })
  const engine = createEngine({ modeStore, runStore, config, now: () => 1_000 })
  engine.onTurnStart('s1', 1)
  const calls = []
  const script = []
  const runner = {
    async execute(request) {
      calls.push(request)
      if (script.length === 0) throw new Error('unexpected runner call')
      return script.shift()
    },
    disposeAll() {},
  }
  const preflight = (input) => ({
    ok: true,
    failureKind: null,
    reason: '',
    issues: [],
    digests: {
      program: hashText(`p:${input.program}`),
      verifier: hashText(`v:${input.verificationProgram}`),
    },
    imports: { program: [], verifier: [] },
    contract: {},
    warnings: [],
  })
  const crossVerifier = {
    enabled: cross,
    mode: cross ? 'explicit' : 'off',
    status: () => ({ mode: cross ? 'explicit' : 'off', configured: cross, available: cross, route: null, reason: '' }),
    async audit() {
      return cross
        ? {
            status: 'agrees',
            confidence: crossConfidence,
            model: { provider: 'p', model: 'm' },
            concerns: [],
            misinterpretations: [],
            suggestedChecks: [],
          }
        : { status: 'disabled', reason: 'disabled' }
    },
  }
  const runtime = {
    resolve: async () => ({ ok: true, path: '/fake/python', version: '3.12.0' }),
    capability: () => ({ status: 'ok', path: '/fake/python', version: '3.12.0', libraries: [], reason: '' }),
  }
  const definitions = createTools({ config, engine, runner, runStore, runtime, crossVerifier, preflight, log: { warn: () => {} } })
  const byName = Object.fromEntries(definitions.map((definition) => [definition.name, definition]))
  const exec = { agent: { id: 's1' }, signal: new AbortController().signal }
  return {
    engine,
    runStore,
    config,
    calls,
    script,
    planTool: byName.pal_plan,
    runTool: byName.pal_run,
    exec,
    plan: async (overrides) => byName.pal_plan.execute(planInput(overrides), exec),
    run: async (args = { program: 'print(55)', verification_program: 'print("ok")' }) =>
      byName.pal_run.execute(args, exec),
  }
}

test('execution requires a plan', async (t) => {
  const { run, calls } = setup(t)
  const result = await run()
  assert.equal(result.status, 'plan_required')
  assert.equal(result.primary.status, 'not_run')
  assert.equal(result.verification.status, 'not_run')
  assert.equal(typeof result.limits, 'object')
  assert.equal(result.limits !== null, true)
  assert.equal(calls.length, 0)
})

test('a clean protocol attempt is cross-checked and persisted', async (t) => {
  const { plan, run, script, calls, engine, runStore, runTool } = setup(t)
  assert.equal((await plan()).status, 'planned')
  script.push(executed(), verifierResult())
  const result = await run()
  assert.equal(result.ok, true)
  assert.equal(result.status, 'protocol_verified')
  assert.equal(result.failureKind, '')
  assert.equal(result.attempt, 1)
  assert.equal(result.verification.checks[0].passed, true)
  assert.equal(result.verification.answerAgreement, 'match')
  assert.equal(result.pinned, true)
  assert.equal(calls.length, 2)
  assert.equal(calls[0].kind, 'primary')
  assert.equal(calls[1].kind, 'verify')
  assert.equal(Number.isInteger(calls[0].timeoutMs), true)
  assert.equal(typeof calls[0].scratchDir, 'string')
  assert.equal(engine.snapshot('s1').phase, 'completed')
  assert.equal(runStore.listRuns('s1').length, 1)
  const rendered = runTool.output.render({}, result)[0].text
  assert.match(rendered, /PAL STATUS: CROSS-CHECKED/u)
  assert.match(rendered, /✓ sum/u)
})

test('a verifier cannot self-attest a pass', async (t) => {
  const { plan, run, script } = setup(t)
  await plan()
  script.push(executed(), executed({ result: { answer: 55, checks: [{ name: 'sum', pass: true }] } }))
  const result = await run()
  assert.equal(result.status, 'unverified')
  assert.equal(result.failureKind, 'check_malformed')
  assert.equal(result.primary.status, 'completed')
})

test('missing answers are a contract failure, not a pass', async (t) => {
  const { plan, run, script } = setup(t)
  await plan()
  script.push(executed({ result: {} }), executed({ result: { checks: [{ name: 'sum', kind: 'equals', actual: 55, expected: 55 }] } }))
  const result = await run()
  assert.equal(result.status, 'unverified')
  assert.equal(result.failureKind, 'contract_missing_answer')
})

test('answer mismatch is typed', async (t) => {
  const { plan, run, script } = setup(t)
  await plan()
  script.push(executed(), verifierResult({ answer: 56 }))
  const result = await run()
  assert.equal(result.status, 'unverified')
  assert.equal(result.failureKind, 'answer_mismatch')
  assert.equal(result.verification.answerAgreement, 'mismatch')
})

test('a failed check is typed and displays actual/expected', async (t) => {
  const { plan, run, script, runTool } = setup(t)
  await plan()
  script.push(
    executed(),
    verifierResult({
      checks: [
        { name: 'sum', kind: 'equals', actual: 54, expected: 55 },
        { name: 'final answer', kind: 'answer', expected: 55 },
      ],
    }),
  )
  const result = await run()
  assert.equal(result.failureKind, 'check_failed')
  assert.equal(result.verification.checks[0].passed, false)
  assert.match(runTool.output.render({}, result)[0].text, /✗ sum/u)
})

test('a preflight failure is free and leaves the budget untouched', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'pal-tools-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const modeStore = { isOn: () => true, get: () => 'on' }
  const config = resolveConfig({ maxAttempts: 3 })
  const runStore = createRunStore({ rootDir: root })
  const engine = createEngine({ modeStore, runStore, config, now: () => 1 })
  engine.onTurnStart('s1', 1)
  engine.recordPlan('s1', planInput())
  const tools = createTools({
    config,
    engine,
    runner: { async execute() { throw new Error('must not run') } },
    runStore,
    runtime: { resolve: async () => ({ ok: true, path: '/fake/python' }) },
    crossVerifier: { enabled: false },
    preflight: () => ({ ok: false, failureKind: 'syntax_error', reason: 'bad syntax', issues: [] }),
    log: { warn: () => {} },
  })
  const run = tools.find((tool) => tool.name === 'pal_run')
  const result = await run.execute({ program: 'x', verification_program: 'y' }, { agent: { id: 's1' } })
  assert.equal(result.status, 'preflight_failed')
  assert.equal(result.failureKind, 'syntax_error')
  assert.equal(engine.snapshot('s1').attempt.used, 0)
})

test('the per-task budget blocks a further attempt', async (t) => {
  const { plan, run, script } = setup(t, { maxAttempts: 1 })
  await plan()
  script.push(executed(), verifierResult({ answer: 56 }))
  assert.equal((await run()).status, 'unverified')
  const blocked = await run({ program: 'print(56)', verification_program: 'print("other")' })
  assert.equal(blocked.status, 'budget_exhausted')
  assert.equal(blocked.failureKind, 'budget_exhausted')
})

test('a plan revision preserves attempts and requires a change note', async (t) => {
  const { plan, run, script, engine } = setup(t)
  await plan()
  script.push(executed(), verifierResult({ answer: 56 }))
  await run()
  const missingNote = await plan({ question: 'sum 1..20' })
  assert.equal(missingNote.ok, false)
  const revised = await plan({ question: 'sum 1..20', change_note: 'larger input' })
  assert.equal(revised.ok, true)
  assert.equal(revised.attempt.used, 1)
  script.push(executed(), verifierResult())
  const second = await run({ program: 'print(1)', verification_program: 'print(2)', attempt_note: 'changed method' })
  assert.equal(second.attempt, 2)
  assert.equal(engine.snapshot('s1').attempt.used, 2)
})

test('a retry needs an attempt note', async (t) => {
  const { plan, run, script } = setup(t)
  await plan()
  script.push(executed(), verifierResult({ answer: 56 }))
  await run()
  const withoutNote = await run({ program: 'print(2)', verification_program: 'print(3)' })
  assert.equal(withoutNote.failureKind, 'attempt_note_required')
  script.push(executed(), verifierResult())
  const withNote = await run({ program: 'print(2)', verification_program: 'print(3)', attempt_note: 'changed method' })
  assert.equal(withNote.ok, true)
})

test('cross-model agreement upgrades the tier', async (t) => {
  const agree = setup(t, { cross: true })
  await agree.plan()
  agree.script.push(executed(), verifierResult())
  const verified = await agree.run()
  assert.equal(verified.status, 'cross_verified')
  assert.equal(verified.verification.tier, 'cross_model')

  const disagree = setup(t, { cross: true })
  await disagree.plan()
  disagree.script.push(executed(), verifierResult())
  const result = await disagree.run()
  // The fake cross verifier always agrees; the disagreement path is covered in
  // verify.test.mjs and cross-verify.test.mjs.
  assert.equal(result.status, 'cross_verified')
})

test('a no-compute plan records the decision and blocks execution', async (t) => {
  const { planTool, run, exec } = setup(t)
  const planned = await planTool.execute({ computation_needed: false, question: 'judgement?', rationale: 'no computation helps' }, exec)
  assert.equal(planned.status, 'no_compute')
  const blocked = await run()
  assert.equal(blocked.failureKind, 'no_compute')
})

test('a low-confidence audit cannot upgrade the tier', async (t) => {
  const { plan, run, script } = setup(t, { cross: true, crossConfidence: 'low' })
  await plan()
  script.push(executed(), verifierResult())
  const result = await run()
  assert.equal(result.status, 'protocol_verified')
  assert.equal(result.verification.crossModel.status, 'inconclusive')
})
