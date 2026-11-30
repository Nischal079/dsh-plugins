import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHandlers } from '../lib/http.js'
import { createModeStore } from '../lib/mode-store.js'

function makeRequest({ method = 'GET', url = '/', headers = {}, body = null } = {}) {
  const request = new EventEmitter()
  request.method = method
  request.url = url
  request.headers = headers
  request.destroy = () => {}
  queueMicrotask(() => {
    if (body !== null) request.emit('data', Buffer.from(typeof body === 'string' ? body : JSON.stringify(body)))
    request.emit('end')
  })
  return request
}

function makeResponse() {
  return {
    statusCode: 0,
    headers: {},
    headersSent: false,
    body: '',
    setHeader(key, value) {
      this.headers[key.toLowerCase()] = value
    },
    writeHead(code, headers = {}) {
      this.statusCode = code
      for (const [key, value] of Object.entries(headers)) this.headers[key.toLowerCase()] = value
      this.headersSent = true
    },
    end(chunk) {
      if (chunk !== undefined) this.body += chunk
      this.headersSent = true
    },
  }
}

function setup(t) {
  const root = mkdtempSync(join(tmpdir(), 'pal-http-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const modeStore = createModeStore({ file: join(root, 'modes.json') })
  const calls = []
  const cancelled = []
  const engine = {
    onModeChanged: (sessionId, mode) => calls.push({ sessionId, mode }),
    snapshot: (sessionId) => ({
      sessionId,
      mode: modeStore.get(sessionId),
      phase: modeStore.isOn(sessionId) ? 'idle' : 'off',
      detail: '',
      busy: false,
      updatedAt: 1,
      plan: null,
      attempt: { used: 0, max: 3 },
      runs: [],
    }),
  }
  const runStore = {
    getRun: (sessionId, runId) => (runId === 'run-1' ? { runId, sessionId, program: 'print(1)' } : null),
  }
  const runtime = {
    peek: () => ({ ok: true }),
    resolve: async () => ({ ok: true }),
    capability: () => ({ status: 'ok', path: '/python3', version: '3.12.0', libraries: ['numpy'], reason: '' }),
  }
  const handlers = createHandlers({
    engine,
    modeStore,
    runStore,
    runtime,
    runner: { cancelSession: (sessionId) => cancelled.push(sessionId) },
    log: { warn: () => {} },
  })
  return { handlers, modeStore, calls, runStore, cancelled }
}

async function invoke(handler, request) {
  const response = makeResponse()
  await handler(request, response)
  return { status: response.statusCode, headers: response.headers, json: response.body ? JSON.parse(response.body) : null }
}

test('GET mode requires a session id and defaults to off', async (t) => {
  const { handlers } = setup(t)
  const missing = await invoke(handlers.mode, makeRequest({ url: '/api/pal-mode/mode' }))
  assert.equal(missing.status, 400)

  const ok = await invoke(handlers.mode, makeRequest({ url: '/api/pal-mode/mode?sessionId=s1' }))
  assert.equal(ok.status, 200)
  assert.equal(ok.json.mode, 'off')
  assert.deepEqual(ok.json.modes, ['off', 'on'])
})

test('POST mode rejects a non-JSON content type', async (t) => {
  const { handlers } = setup(t)
  const response = await invoke(
    handlers.mode,
    makeRequest({
      method: 'POST',
      url: '/api/pal-mode/mode',
      headers: { 'content-type': 'text/plain' },
      body: { sessionId: 's1', mode: 'on' },
    }),
  )
  assert.equal(response.status, 415)
})

test('POST mode rejects a cross-site origin', async (t) => {
  const { handlers } = setup(t)
  const response = await invoke(
    handlers.mode,
    makeRequest({
      method: 'POST',
      url: '/api/pal-mode/mode',
      headers: { 'content-type': 'application/json', origin: 'https://evil.example' },
      body: { sessionId: 's1', mode: 'on' },
    }),
  )
  assert.equal(response.status, 403)
})

test('POST mode toggles and calls the engine exactly once', async (t) => {
  const { handlers, modeStore, calls } = setup(t)
  const response = await invoke(
    handlers.mode,
    makeRequest({
      method: 'POST',
      url: '/api/pal-mode/mode',
      headers: { 'content-type': 'application/json', origin: 'http://127.0.0.1:53797' },
      body: { sessionId: 's1', mode: 'on' },
    }),
  )
  assert.equal(response.status, 200)
  assert.equal(response.json.mode, 'on')
  assert.equal(modeStore.get('s1'), 'on')
  assert.deepEqual(calls, [{ sessionId: 's1', mode: 'on' }])
  assert.equal(response.headers['access-control-allow-origin'], 'http://127.0.0.1:53797')
})

test('POST mode off cancels an in-flight run before changing the mode', async (t) => {
  const { handlers, cancelled } = setup(t)
  const response = await invoke(
    handlers.mode,
    makeRequest({
      method: 'POST',
      url: '/api/pal-mode/mode',
      headers: { 'content-type': 'application/json' },
      body: { sessionId: 's1', mode: 'off' },
    }),
  )
  assert.equal(response.status, 200)
  assert.deepEqual(cancelled, ['s1'])
})

test('POST mode rejects unknown values and missing session ids', async (t) => {
  const { handlers } = setup(t)
  const badMode = await invoke(
    handlers.mode,
    makeRequest({
      method: 'POST',
      url: '/api/pal-mode/mode',
      headers: { 'content-type': 'application/json' },
      body: { sessionId: 's1', mode: 'maybe' },
    }),
  )
  assert.equal(badMode.status, 400)

  const badSession = await invoke(
    handlers.mode,
    makeRequest({
      method: 'POST',
      url: '/api/pal-mode/mode',
      headers: { 'content-type': 'application/json' },
      body: { sessionId: '', mode: 'on' },
    }),
  )
  assert.equal(badSession.status, 400)
})

test('status returns the snapshot plus capability facts', async (t) => {
  const { handlers, modeStore } = setup(t)
  modeStore.set('s1', 'on')
  const response = await invoke(handlers.status, makeRequest({ url: '/api/pal-mode/status?sessionId=s1' }))
  assert.equal(response.status, 200)
  assert.equal(response.json.mode, 'on')
  assert.equal(response.json.phase, 'idle')
  assert.equal(response.json.capability.status, 'ok')
  assert.equal(response.json.capability.libraries[0], 'numpy')
})

test('status requires a session id', async (t) => {
  const { handlers } = setup(t)
  const response = await invoke(handlers.status, makeRequest({ url: '/api/pal-mode/status' }))
  assert.equal(response.status, 400)
})

test('run returns a stored attempt or 404', async (t) => {
  const { handlers } = setup(t)
  const found = await invoke(
    handlers.run,
    makeRequest({ url: '/api/pal-mode/run?sessionId=s1&runId=run-1' }),
  )
  assert.equal(found.status, 200)
  assert.equal(found.json.run.program, 'print(1)')

  const missing = await invoke(
    handlers.run,
    makeRequest({ url: '/api/pal-mode/run?sessionId=s1&runId=missing' }),
  )
  assert.equal(missing.status, 404)

  const traversal = await invoke(
    handlers.run,
    makeRequest({ url: '/api/pal-mode/run?sessionId=s1&runId=..%2Fsecret' }),
  )
  assert.equal(traversal.status, 400)
})
