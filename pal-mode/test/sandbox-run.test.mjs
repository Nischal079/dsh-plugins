import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { createRunStore } from '../lib/run-store.js'
import { createRunner } from '../lib/sandbox-run.js'

function makeHandle({ exitCode = 0, signal = null, stdout = '', stderr = '', immediate = true, onTerminate = null } = {}) {
  let resolveDone
  const done = new Promise((resolve) => {
    resolveDone = resolve
  })
  const handle = {
    stdin: null,
    stdout: null,
    stderr: null,
    collected: {
      stdout: { readFrom: () => ({ text: stdout, nextOffset: stdout.length, lossy: false }) },
      stderr: { readFrom: () => ({ text: stderr, nextOffset: stderr.length, lossy: false }) },
    },
    done,
    terminate() {
      if (onTerminate) onTerminate()
      resolveDone({ exitCode: null, signal: 'SIGTERM' })
    },
    waitForExit: async () => true,
  }
  if (immediate) resolveDone({ exitCode, signal })
  return handle
}

function setup(t, { sandbox = true, runtime = true, spawn, timeoutMs = 5_000 } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'pal-sandbox-'))
  const workspace = mkdtempSync(join(tmpdir(), 'pal-workspace-'))
  t.after(() => {
    rmSync(root, { recursive: true, force: true })
    rmSync(workspace, { recursive: true, force: true })
  })
  const runStore = createRunStore({ rootDir: root, retentionRuns: 5 })
  const calls = { confine: 0, spawn: 0 }
  const ctx = {
    get(name) {
      if (name === 'sandbox') {
        if (!sandbox) return undefined
        return {
          async confine(argv, policy) {
            calls.confine += 1
            calls.policy = policy
            return {
              argv: ['/fake/sandbox-exec', ...argv],
              enforcement: 'full',
              denialSignatures: ['denied by sandbox'],
              runnerFailureRules: [{ fatalSignatures: ['runner exploded'] }],
            }
          },
        }
      }
      if (name === 'subprocess') {
        return {
          spawn(spec) {
            calls.spawn += 1
            calls.spec = spec
            if (spawn) return spawn(spec)
            return makeHandle({ stdout: 'hello\n' })
          },
        }
      }
      if (name === 'agents') return { get: () => ({ session: { header: { cwd: workspace } } }) }
      if (name === 'workingDirectory') return { get: () => workspace }
      return undefined
    },
  }
  const runner = createRunner({
    ctx,
    config: { executionTimeoutMs: timeoutMs, memoryLimitMb: 512, maxOutputBytes: 4_096, redactSecrets: true },
    runtime: {
      resolve: async () =>
        runtime ? { ok: true, path: '/fake/python3', version: '3.12.0' } : { ok: false, reason: 'no python' },
    },
    runStore,
    log: { info: () => {}, warn: () => {} },
  })
  return { runner, runStore, calls, workspace, root }
}

test('a missing sandbox fails closed before spawning', async (t) => {
  const { runner, calls } = setup(t, { sandbox: false })
  const result = await runner.execute({ sessionId: 's1', runId: 'run-1', kind: 'primary', code: 'print(1)' })
  assert.equal(result.executed, false)
  assert.equal(result.ok, false)
  assert.equal(result.error.code, 'sandbox_unavailable')
  assert.equal(calls.spawn, 0)
})

test('a missing interpreter fails closed before spawning', async (t) => {
  const { runner, calls } = setup(t, { runtime: false })
  const result = await runner.execute({ sessionId: 's1', runId: 'run-1', kind: 'primary', code: 'print(1)' })
  assert.equal(result.executed, false)
  assert.equal(result.error.code, 'runtime_unavailable')
  assert.equal(calls.spawn, 0)
})

test('a successful run collects output, result, sandbox facts, and a clean environment', async (t) => {
  const { runner, runStore, calls, workspace } = setup(t, {
    spawn(spec) {
      const workDir = dirname(spec.argv[spec.argv.length - 1])
      writeFileSync(join(workDir, 'result.json'), JSON.stringify({ answer: 7 }))
      return makeHandle({ stdout: 'hello\n' })
    },
  })
  const result = await runner.execute({ sessionId: 's1', runId: 'run-1', kind: 'primary', code: 'print(7)' })
  assert.equal(result.ok, true)
  assert.equal(result.executed, true)
  assert.equal(result.exitCode, 0)
  assert.equal(result.stdout, 'hello\n')
  assert.deepEqual(result.result, { answer: 7 })
  assert.equal(result.sandbox.enforcement, 'full')
  assert.equal(result.sandbox.mode, 'workspace-write')
  assert.equal(calls.policy.mode, 'workspace-write')
  assert.equal(calls.policy.sessionId, 's1')
  assert.equal(calls.spec.env.HOME, join(runStore.runDir('s1', 'run-1'), 'primary'))
  assert.equal(calls.spec.cwd, workspace)
  assert.equal(calls.spec.env.PAL_WORKSPACE, workspace)
  assert.equal(calls.spec.env.PAL_RESULT.endsWith('result.json'), true)
  assert.equal(calls.spec.env.PAL_LIMITS.includes('"memoryMb":512'), true)
  assert.equal(calls.spec.env.PATH.includes('/fake'), true)
  assert.equal(Object.keys(calls.spec.env).some((key) => key.includes('TOKEN')), false)
  assert.ok(result.artifacts.some((artifact) => artifact.name === 'primary/program.py'))
  assert.ok(result.artifacts.some((artifact) => artifact.name === 'primary/result.json'))
})

test('a timeout terminates the child and reports timeout', async (t) => {
  let terminated = false
  const { runner } = setup(t, {
    timeoutMs: 25,
    spawn() {
      return makeHandle({ immediate: false, onTerminate: () => (terminated = true) })
    },
  })
  const result = await runner.execute({ sessionId: 's1', runId: 'run-1', kind: 'primary', code: 'while True: pass' })
  assert.equal(terminated, true)
  assert.equal(result.executed, true)
  assert.equal(result.timedOut, true)
  assert.equal(result.ok, false)
  assert.equal(result.error.code, 'timeout')
})

test('a sandbox denial signature is reported as denied', async (t) => {
  const { runner } = setup(t, {
    spawn() {
      return makeHandle({ exitCode: 1, stderr: 'operation denied by sandbox\n' })
    },
  })
  const result = await runner.execute({ sessionId: 's1', runId: 'run-1', kind: 'primary', code: 'open("/etc/x","w")' })
  assert.equal(result.executed, true)
  assert.equal(result.denied, true)
  assert.equal(result.ok, false)
  assert.equal(result.error.code, 'denied')
  assert.equal(result.sandbox.denied, true)
})

test('a runner failure is an environment failure, not a command failure', async (t) => {
  const { runner } = setup(t, {
    spawn() {
      return makeHandle({ exitCode: 127, stderr: 'runner exploded: bad profile\n' })
    },
  })
  const result = await runner.execute({ sessionId: 's1', runId: 'run-1', kind: 'primary', code: 'print(1)' })
  assert.equal(result.executed, false)
  assert.equal(result.error.code, 'sandbox_unavailable')
})

test('disposeAll terminates a process still owned by the plugin', async (t) => {
  let terminated = 0
  const { runner } = setup(t, {
    spawn() {
      return makeHandle({ immediate: false, onTerminate: () => (terminated += 1) })
    },
  })
  const pending = runner.execute({ sessionId: 's1', runId: 'run-1', kind: 'primary', code: 'while True: pass' })
  await new Promise((resolve) => setTimeout(resolve, 20))
  runner.disposeAll()
  const result = await pending
  assert.equal(terminated >= 1, true)
  assert.equal(result.executed, true)
})

test('a secret in structured output is redacted before it is returned', async (t) => {
  const { runner } = setup(t, {
    spawn(spec) {
      const workDir = dirname(spec.argv[spec.argv.length - 1])
      writeFileSync(
        join(workDir, 'result.json'),
        JSON.stringify({ answer: { token: 'sk-abcdefghijklmnopqrstuvwx', value: 7 } }),
      )
      writeFileSync(join(workDir, 'runner-report.json'), JSON.stringify({ note: 'ghp_abcdefghijklmnopqrstuvwxyz0123456789' }))
      return makeHandle({ stdout: 'ok\n' })
    },
  })
  const result = await runner.execute({ sessionId: 's1', runId: 'run-1', kind: 'primary', code: 'print(7)' })
  assert.equal(JSON.stringify(result.result).includes('sk-abcdefghijklmnopqrstuvwx'), false)
  assert.equal(JSON.stringify(result.report).includes('ghp_'), false)
  assert.ok(result.redactions >= 2)
  assert.equal(result.result.answer.value, 7)
})
