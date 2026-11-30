import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { apply } from '../index.js'
import { ROUTE_PREFIX } from '../lib/http.js'

function makeRequest({ method = 'GET', url = '/', headers = {}, body = null } = {}) {
  const request = new EventEmitter()
  request.method = method
  request.url = url
  request.headers = headers
  request.destroy = () => {}
  queueMicrotask(() => {
    if (body !== null) request.emit('data', Buffer.from(JSON.stringify(body)))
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

async function invoke(handler, request) {
  const response = makeResponse()
  await handler(request, response)
  return { status: response.statusCode, json: response.body ? JSON.parse(response.body) : null }
}

function makeHost() {
  const listeners = new Map()
  const state = { routes: [], toolRegs: [], sections: [], guards: [], effects: [] }
  const ctx = {
    logger: { info() {}, warn() {}, error() {} },
    effect(fn) {
      const dispose = fn()
      state.effects.push(dispose)
      return typeof dispose === 'function' ? dispose : () => {}
    },
    on(name, fn) {
      if (!listeners.has(name)) listeners.set(name, [])
      listeners.get(name).push(fn)
      return () => {}
    },
    emit(name, ...args) {
      for (const fn of listeners.get(name) ?? []) fn(...args)
    },
    get(name) {
      if (name === 'agents') return { list: () => [] }
      return undefined
    },
    tools: {
      register(definition, options) {
        state.toolRegs.push({ definition, options })
        return () => {}
      },
      guard() {},
    },
    systemPrompt: {
      getSectionOrder() {
        return 100
      },
      section() {
        return () => {}
      },
    },
    webServer: {
      register(route) {
        state.routes.push(route)
        return () => {}
      },
    },
  }
  return { ctx, state, listeners }
}

function makeAgent(host, id) {
  return {
    id,
    ctx: {
      effect(fn) {
        return fn()
      },
      tools: {
        guard(fn) {
          host.state.guards.push(fn)
          return () => {}
        },
      },
      systemPrompt: {
        section(section) {
          host.state.sections.push(section)
          return () => {}
        },
      },
    },
  }
}

test('activation registers routes, tools, and an empty OFF prompt policy', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'pal-apply-'))
  const previous = process.env.DSH_HOME
  process.env.DSH_HOME = home
  t.after(() => {
    rmSync(home, { recursive: true, force: true })
    if (previous === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previous
  })

  const host = makeHost()
  apply(host.ctx, {})

  assert.deepEqual(
    host.state.routes.map((route) => route.path).sort(),
    [`${ROUTE_PREFIX}/mode`, `${ROUTE_PREFIX}/run`, `${ROUTE_PREFIX}/status`],
  )
  assert.deepEqual(host.state.toolRegs.map((row) => row.definition.name).sort(), ['pal_plan', 'pal_run'])
  for (const row of host.state.toolRegs) {
    assert.equal(row.options.when({ agent: { id: 's1' } }), false)
    assert.equal(row.options.when({ agent: { id: 's1' } }), false)
  }

  const agent = makeAgent(host, 's1')
  host.ctx.emit('agent/created', { agent })
  assert.equal(host.state.sections.length, 1)
  assert.equal(host.state.sections[0].name, 'pal:policy')
  assert.equal(host.state.sections[0].text(), '')
})

test('the toggle admits tools, supplies policy, and the guard follows it', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'pal-apply-'))
  const previous = process.env.DSH_HOME
  process.env.DSH_HOME = home
  t.after(() => {
    rmSync(home, { recursive: true, force: true })
    if (previous === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previous
  })

  const host = makeHost()
  apply(host.ctx, {})
  const agent = makeAgent(host, 's1')
  host.ctx.emit('agent/created', { agent })

  const modeRoute = host.state.routes.find((route) => route.path.endsWith('/mode'))
  const statusRoute = host.state.routes.find((route) => route.path.endsWith('/status'))

  const enabled = await invoke(
    modeRoute.handler,
    makeRequest({
      method: 'POST',
      url: `${ROUTE_PREFIX}/mode`,
      headers: { 'content-type': 'application/json' },
      body: { sessionId: 's1', mode: 'on' },
    }),
  )
  assert.equal(enabled.status, 200)
  for (const row of host.state.toolRegs) assert.equal(row.options.when({ agent: { id: 's1' } }), true)

  const policy = host.state.sections[0].text()
  assert.match(policy, /PAL Mode \(program-aided reasoning\) is ON/u)
  assert.match(policy, /pal_plan/u)
  assert.match(policy, /protocol_verified/u)

  assert.equal(host.state.guards.length, 1)
  assert.equal(host.state.guards[0]({ name: 'pal_run', agent: { id: 's1' } }), undefined)
  assert.equal(host.state.guards[0]({ name: 'bash', agent: { id: 's1' } }), undefined)
  assert.match(host.state.guards[0]({ name: 'pal_run', agent: { id: 's2' } }), /PAL Mode is off/u)

  host.ctx.emit('session/event', { id: 's1' }, { type: 'turn/start', data: { turn: 1 } })
  const status = await invoke(statusRoute.handler, makeRequest({ url: `${ROUTE_PREFIX}/status?sessionId=s1` }))
  assert.equal(status.status, 200)
  assert.equal(status.json.mode, 'on')
  assert.equal(status.json.phase, 'analyzing')

  const disabled = await invoke(
    modeRoute.handler,
    makeRequest({
      method: 'POST',
      url: `${ROUTE_PREFIX}/mode`,
      headers: { 'content-type': 'application/json' },
      body: { sessionId: 's1', mode: 'off' },
    }),
  )
  assert.equal(disabled.status, 200)
  assert.equal(host.state.sections[0].text(), '')
  for (const row of host.state.toolRegs) assert.equal(row.options.when({ agent: { id: 's1' } }), false)
  assert.match(host.state.guards[0]({ name: 'pal_run', agent: { id: 's1' } }), /PAL Mode is off/u)
})

test('an unknown config key fails activation instead of silently weakening limits', (t) => {
  const home = mkdtempSync(join(tmpdir(), 'pal-apply-'))
  const previous = process.env.DSH_HOME
  process.env.DSH_HOME = home
  t.after(() => {
    rmSync(home, { recursive: true, force: true })
    if (previous === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previous
  })
  const host = makeHost()
  assert.throws(() => apply(host.ctx, { maxAttemps: 3 }), /unknown key/u)
})
