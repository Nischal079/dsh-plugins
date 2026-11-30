import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { bundledPythonCandidates } from '../lib/runtime.js'

const PYTHON = bundledPythonCandidates()[0] ?? 'python3'

function hasPython() {
  const result = spawnSync(PYTHON, ['-I', '-c', 'import sys; print(sys.version_info[0])'], { encoding: 'utf8' })
  return result.status === 0 && String(result.stdout).trim() === '3'
}

/**
 * Run lib/runner.py directly (no OS sandbox) to exercise the guard and result
 * protocol. The process sandbox is covered by the installed-plugin check.
 */
function runProgram(t, code, { workspace = '', limits = {}, scratch = '' } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'pal-runner-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const runDir = join(root, 'run')
  mkdirSync(join(runDir, 'tmp'), { recursive: true })
  copyFileSync(new URL('../lib/runner.py', import.meta.url), join(runDir, 'runner.py'))
  const programPath = join(runDir, 'program.py')
  const resultPath = join(runDir, 'result.json')
  const reportPath = join(runDir, 'runner-report.json')
  writeFileSync(programPath, code, 'utf8')
  const env = {
    PATH: '/usr/bin:/bin:/usr/sbin:/sbin:/usr/local/bin:/opt/homebrew/bin',
    HOME: runDir,
    TMPDIR: join(runDir, 'tmp'),
    LANG: 'en_US.UTF-8',
    LC_ALL: 'en_US.UTF-8',
    PYTHONUNBUFFERED: '1',
    PAL_RESULT: resultPath,
    PAL_REPORT: reportPath,
    PAL_RUN_DIR: runDir,
    PAL_WORKSPACE: workspace || runDir,
    ...(scratch ? { PAL_SCRATCH: scratch } : {}),
    PAL_PRIMARY: '',
    PAL_LIMITS: JSON.stringify({ memoryMb: 2048, cpuSeconds: 30, maxOutputBytes: 262_144, ...limits }),
  }
  const result = spawnSync(PYTHON, ['-I', '-B', join(runDir, 'runner.py'), programPath], {
    cwd: runDir,
    env,
    encoding: 'utf8',
    timeout: 45_000,
    maxBuffer: 2 * 1024 * 1024,
  })
  const readJson = (path) => {
    try {
      return JSON.parse(readFileSync(path, 'utf8'))
    } catch {
      return null
    }
  }
  return {
    status: result.status,
    stdout: String(result.stdout ?? ''),
    stderr: String(result.stderr ?? ''),
    runDir,
    result: readJson(resultPath),
    report: readJson(reportPath),
  }
}

const skip = hasPython() ? false : 'no Python 3 interpreter available'

test('a program runs, prints, and writes a result file', { skip }, (t) => {
  const run = runProgram(
    t,
    [
      'import json, os',
      'answer = sum(range(11))',
      'with open(os.environ["PAL_RESULT"], "w", encoding="utf-8") as handle:',
      '    json.dump({"answer": answer}, handle)',
      'print("sum", answer)',
    ].join('\n'),
  )
  assert.equal(run.status, 0)
  assert.match(run.stdout, /sum 55/u)
  assert.equal(run.result.answer, 55)
  assert.equal(run.report.ok, true)
  assert.equal(run.report.exitCode, 0)
})

test('network access is denied', { skip }, (t) => {
  const run = runProgram(t, 'import socket\nsocket.socket()\n')
  assert.notEqual(run.status, 0)
  assert.match(run.stderr, /network access is blocked/u)
  assert.equal(run.report.ok, false)
  assert.equal(run.report.error.type, 'PermissionError')
})

test('process creation is denied', { skip }, (t) => {
  const run = runProgram(t, 'import subprocess\nsubprocess.run(["echo", "x"], check=True)\n')
  assert.notEqual(run.status, 0)
  assert.match(run.stderr, /process creation is blocked/u)
})

test('ctypes native calls are denied', { skip }, (t) => {
  const run = runProgram(t, 'import ctypes\nctypes.CDLL(None)\n')
  assert.notEqual(run.status, 0)
  assert.match(run.stderr, /ctypes/u)
})

test('reads outside the workspace are denied', { skip }, (t) => {
  // A path under the user's home is outside the run directory, the workspace,
  // and the system read roots, so the audit hook must refuse it before any
  // filesystem read is attempted.
  const outside = join(homedir(), `.pal-guard-secret-${process.pid}-${Date.now()}.txt`)
  const run = runProgram(t, `open(${JSON.stringify(outside)}, "r", encoding="utf-8").read()\n`)
  assert.notEqual(run.status, 0)
  assert.match(run.stderr, /reads outside/u)
})

test('credential-like files are denied even inside the workspace', { skip }, (t) => {
  const root = mkdtempSync(join(tmpdir(), 'pal-runner-sensitive-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  writeFileSync(join(root, '.env'), 'TOKEN=secret\n')
  const run = runProgram(t, `print(open(${JSON.stringify(join(root, '.env'))}).read())\n`, { workspace: root })
  assert.notEqual(run.status, 0)
  assert.match(run.stderr, /reads outside|blocked/u)
})

test('task scratch writes are allowed', { skip }, (t) => {
  const scratch = mkdtempSync(join(tmpdir(), 'pal-runner-scratch-'))
  t.after(() => rmSync(scratch, { recursive: true, force: true }))
  const run = runProgram(
    t,
    [
      'import os',
      'path = os.path.join(os.environ["PAL_SCRATCH"], "result.txt")',
      'open(path, "w").write("ok")',
      'print(open(path).read())',
    ].join('\n'),
    { scratch },
  )
  assert.equal(run.status, 0)
  assert.match(run.stdout, /ok/u)
})

test('writes outside the run directory are denied', { skip }, (t) => {
  const outside = join(tmpdir(), `pal-write-${process.pid}-${Date.now()}.txt`)
  t.after(() => rmSync(outside, { force: true }))
  const run = runProgram(t, `open(${JSON.stringify(outside)}, "w", encoding="utf-8").write("x")\n`)
  assert.notEqual(run.status, 0)
  assert.match(run.stderr, /writes are limited/u)
})

test('numpy imports and runs under the guard', { skip }, (t) => {
  const run = runProgram(t, 'import numpy as np\nprint(int(np.arange(4).sum()))\n')
  if (run.status !== 0 && /No module named 'numpy'/u.test(run.stderr)) {
    t.skip('this interpreter has no numpy')
    return
  }
  assert.equal(run.status, 0, run.stderr)
  assert.match(run.stdout, /6/u)
})

test('pandas imports and runs under the guard', { skip }, (t) => {
  const run = runProgram(
    t,
    'import pandas as pd\nframe = pd.DataFrame({"x": [1, 2, 3]})\nprint(int(frame["x"].sum()))\n',
  )
  if (run.status !== 0 && /No module named 'pandas'/u.test(run.stderr)) {
    t.skip('this interpreter has no pandas')
    return
  }
  assert.equal(run.status, 0, run.stderr)
  assert.match(run.stdout, /6/u)
})

test('SystemExit and exceptions are recorded', { skip }, (t) => {
  const exitZero = runProgram(t, 'raise SystemExit(0)\n')
  assert.equal(exitZero.status, 0)
  assert.equal(exitZero.report.ok, true)

  const exitTwo = runProgram(t, 'raise SystemExit(2)\n')
  assert.equal(exitTwo.status, 2)
  assert.equal(exitTwo.report.ok, false)

  const crash = runProgram(t, 'raise ValueError("bad input")\n')
  assert.equal(crash.status, 1)
  assert.match(crash.stderr, /ValueError: bad input/u)
  assert.equal(crash.report.ok, false)
  assert.equal(crash.report.error.type, 'ValueError')
})
