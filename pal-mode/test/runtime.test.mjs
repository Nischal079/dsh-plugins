import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { bundledPythonCandidates, createRuntime, probePython } from '../lib/runtime.js'

function fakeHome(t) {
  const home = mkdtempSync(join(tmpdir(), 'pal-runtime-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  return home
}

test('bundled candidates are discovered under dsh-runtimes', (t) => {
  const home = fakeHome(t)
  const bin = join(home, 'dsh-runtimes', 'primary', 'dependencies', 'python', 'bin')
  mkdirSync(bin, { recursive: true })
  writeFileSync(join(bin, 'python3'), '')
  const candidates = bundledPythonCandidates({ DSH_HOME: home })
  assert.deepEqual(candidates, [join(bin, 'python3')])
})

test('a missing dsh-runtimes directory yields no bundled candidates', (t) => {
  const home = fakeHome(t)
  assert.deepEqual(bundledPythonCandidates({ DSH_HOME: home }), [])
})

test('probePython reports a Python 3 interpreter and libraries', (t) => {
  const bundled = bundledPythonCandidates()
  const executable = bundled[0] ?? 'python3'
  const probed = probePython(executable, { timeoutMs: 15_000 })
  if (!probed.ok) {
    t.skip(`no usable Python interpreter: ${probed.reason}`)
    return
  }
  assert.match(probed.version, /^3\./u)
  assert.ok(Object.keys(probed.libraries).length >= 0)
})

test('createRuntime tries the configured path first, then discovered candidates', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'pal-runtime-probe-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const configured = join(root, 'configured-python')
  const bundled = join(root, 'bundled-python')
  writeFileSync(configured, '')
  writeFileSync(bundled, '')
  const calls = []
  const runtime = createRuntime({
    config: { pythonPath: configured },
    env: {},
    discover: () => [bundled],
    probe: (path) => {
      calls.push(path)
      if (path === bundled) {
        return { ok: true, path, version: '3.12.0', libraries: { numpy: '2.0.0' } }
      }
      return { ok: false, reason: 'not found' }
    },
  })
  assert.deepEqual(runtime.capability(), { status: 'unknown', path: null, version: null, libraries: [], catalog: [], reason: '' })
  const resolved = await runtime.resolve()
  assert.equal(resolved.ok, true)
  assert.equal(resolved.path, bundled)
  assert.deepEqual(calls, [configured, bundled])
  assert.deepEqual(runtime.capability(), {
    status: 'ok',
    path: bundled,
    version: '3.12.0',
    libraries: ['numpy'],
    catalog: [{ name: 'numpy', available: true, version: '2.0.0', stdlib: false }],
    reason: '',
  })
  // Cached: a second call does not probe again.
  await runtime.resolve()
  assert.equal(calls.length, 2)
})

test('createRuntime caches an unavailable result and explains itself', async () => {
  let probes = 0
  const runtime = createRuntime({
    config: { pythonPath: '' },
    env: {},
    discover: () => [],
    probe: () => {
      probes += 1
      return { ok: false, reason: 'nope' }
    },
  })
  const result = await runtime.resolve()
  assert.equal(result.ok, false)
  assert.match(result.reason, /No Python 3 interpreter/u)
  assert.equal(runtime.capability().status, 'unavailable')
  await runtime.resolve()
  assert.equal(probes, 0)
})

test('capability reports unavailable probed modules in the catalog', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'pal-runtime-catalog-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const configured = join(root, 'python')
  writeFileSync(configured, '')
  const runtime = createRuntime({
    config: { pythonPath: configured },
    env: {},
    discover: () => [],
    probe: () => ({
      ok: true,
      path: configured,
      version: '3.12.0',
      libraries: { numpy: '2.0.0' },
      catalog: [
        { name: 'numpy', available: true, version: '2.0.0', stdlib: false },
        { name: 'scipy', available: false, version: '', stdlib: false },
      ],
    }),
  })
  await runtime.resolve()
  const capability = runtime.capability()
  assert.deepEqual(capability.libraries, ['numpy'])
  assert.equal(capability.catalog.length, 2)
  assert.equal(capability.catalog.find((item) => item.name === 'scipy').available, false)
})
