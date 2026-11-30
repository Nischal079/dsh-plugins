import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { runPreflight } from '../lib/preflight.js'
import { bundledPythonCandidates } from '../lib/runtime.js'

const PYTHON = bundledPythonCandidates()[0] ?? 'python3'
const available = spawnSync(PYTHON, ['-I', '-c', 'import sys'], { encoding: 'utf8' }).status === 0
const skip = available ? false : 'no Python 3 for preflight'

function preflight(program, verifier, overrides = {}) {
  return runPreflight({
    program,
    verificationProgram: verifier,
    pythonPath: PYTHON,
    maxProgramChars: 200_000,
    requireVerification: true,
    ...overrides,
  })
}

const validProgram = `import json, os\nprint("ok")\nopen(os.environ["PAL_RESULT"], "w").write(json.dumps({"answer": 1}))\n`
const validVerifier = `import json, os\nanswer = 1\nopen(os.environ["PAL_RESULT"], "w").write(json.dumps({"answer": answer, "checks": []}))\n`

test('a valid pair passes and returns structural digests', { skip }, () => {
  const result = preflight(validProgram, validVerifier)
  assert.equal(result.ok, true)
  assert.match(result.digests.program, /^[0-9a-f]{64}$/u)
  assert.match(result.digests.verifier, /^[0-9a-f]{64}$/u)
  assert.notEqual(result.digests.program, result.digests.verifier)
  assert.equal(result.contract.programMentionsResult, true)
})

test('syntax errors are free preflight failures', { skip }, () => {
  const result = preflight('def broken(:\n  pass\n', validVerifier)
  assert.equal(result.ok, false)
  assert.equal(result.failureKind, 'syntax_error')
  assert.match(result.reason, /line/u)
})

test('missing imports are detected per call', { skip }, () => {
  const result = preflight('import definitely_missing_pal_module\n', validVerifier)
  assert.equal(result.ok, false)
  assert.equal(result.failureKind, 'missing_import')
  assert.match(result.reason, /definitely_missing_pal_module/u)
})

test('both programs must mention PAL_RESULT', { skip }, () => {
  const result = preflight('print("no result")\n', validVerifier)
  assert.equal(result.ok, false)
  assert.equal(result.failureKind, 'contract_missing_result')
})

test('structurally identical programs are rejected', { skip }, () => {
  const result = preflight(validProgram, validProgram.replace('answer', 'answer'))
  assert.equal(result.ok, false)
  assert.equal(result.failureKind, 'identical_programs')
})

test('oversized programs are rejected before spawning', { skip }, () => {
  const result = preflight(validProgram.repeat(10), validVerifier, { maxProgramChars: 100 })
  assert.equal(result.ok, false)
  assert.equal(result.failureKind, 'program_too_large')
})

test('a missing verifier is required when configured', { skip }, () => {
  const result = preflight(validProgram, '')
  assert.equal(result.ok, false)
  assert.equal(result.failureKind, 'verification_required')
})
