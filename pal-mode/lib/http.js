import { messageOf } from './util.js'
import { MODES } from './mode-store.js'

export const ROUTE_PREFIX = '/api/pal-mode'

/**
 * @param {any} response
 * @param {number} status
 * @param {unknown} value
 */
function sendJson(response, status, value) {
  if (response.headersSent) {
    response.end()
    return
  }
  const body = JSON.stringify(value)
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
  })
  response.end(body)
}

/** @param {unknown} origin */
function isLoopbackOrigin(origin) {
  if (typeof origin !== 'string' || origin === '') return false
  try {
    const url = new URL(origin)
    if (url.protocol === 'dsh-app:') return true
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return false
    const host = url.hostname.replace(/^\[|\]$/gu, '')
    return host === '127.0.0.1' || host === 'localhost' || host === '::1'
  } catch {
    return false
  }
}

/** @param {any} request @param {any} response */
function applyCors(request, response) {
  const origin = request.headers?.origin
  if (!isLoopbackOrigin(origin)) return
  response.setHeader('access-control-allow-origin', origin)
  response.setHeader('vary', 'origin')
}

/**
 * Reject non-local pages. The JSON content type on POST remains the CSRF
 * boundary: a cross-site JSON request needs a preflight that only loopback or
 * app origins pass.
 * @param {any} request
 * @param {any} response
 * @returns {boolean}
 */
function guard(request, response) {
  const origin = request.headers?.origin
  if (origin !== undefined && origin !== 'null' && !isLoopbackOrigin(origin)) {
    sendJson(response, 403, { ok: false, error: 'origin is not a local page' })
    return false
  }
  return true
}

/**
 * @param {any} request
 * @param {number} [limit]
 * @returns {Promise<any>}
 */
function readJsonBody(request, limit = 64 * 1024) {
  return new Promise((resolveBody, rejectBody) => {
    let size = 0
    const chunks = []
    request.on('data', (chunk) => {
      size += chunk.length
      if (size > limit) {
        rejectBody(new Error('request body is too large'))
        request.destroy?.()
        return
      }
      chunks.push(chunk)
    })
    request.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8').trim()
      if (text === '') {
        resolveBody({})
        return
      }
      try {
        resolveBody(JSON.parse(text))
      } catch {
        rejectBody(new Error('request body is not valid JSON'))
      }
    })
    request.on('error', rejectBody)
  })
}

/** @param {any} request @returns {string} */
function querySessionId(request) {
  try {
    const url = new URL(request.url ?? '/', 'http://localhost')
    return (url.searchParams.get('sessionId') ?? '').trim()
  } catch {
    return ''
  }
}

/** @param {unknown} value @returns {string} */
function validSessionId(value) {
  return typeof value === 'string' && value.trim().length > 0 && value.trim().length <= 256 ? value.trim() : ''
}

/**
 * @param {unknown} value
 * @returns {string}
 */
function validRunId(value) {
  return typeof value === 'string' && /^[A-Za-z0-9._-]{1,120}$/u.test(value) ? value : ''
}

/**
 * Build the three route handlers. They are exported separately from registration
 * so tests can drive them with fake request/response objects.
 *
 * @param {{
 *   engine: any,
 *   modeStore: any,
 *   runStore: any,
 *   runtime: any,
 *   runner?: any,
 *   log?: { warn: (message: string) => void },
 * }} deps
 */
export function createHandlers(deps) {
  const { engine, modeStore, runStore, runtime, runner, crossVerifier, log } = deps

  /**
   * GET/POST /api/pal-mode/mode
   * @param {any} request @param {any} response
   */
  async function mode(request, response) {
    applyCors(request, response)
    if (request.method === 'OPTIONS') {
      response.writeHead(204, {
        'access-control-allow-methods': 'GET, POST, OPTIONS',
        'access-control-allow-headers': 'x-dsh-pal, content-type',
        'access-control-max-age': '600',
      })
      response.end()
      return
    }
    if (request.method !== 'GET' && request.method !== 'POST') {
      response.writeHead(405, { allow: 'GET, POST' })
      response.end()
      return
    }
    if (!guard(request, response)) return

    if (request.method === 'GET') {
      const sessionId = validSessionId(querySessionId(request))
      if (sessionId === '') {
        sendJson(response, 400, { ok: false, error: 'a sessionId query parameter is required' })
        return
      }
      sendJson(response, 200, { ok: true, sessionId, mode: modeStore.get(sessionId), modes: MODES })
      return
    }

    const contentType = String(request.headers?.['content-type'] ?? '').toLowerCase()
    if (!contentType.startsWith('application/json')) {
      sendJson(response, 415, { ok: false, error: 'content-type must be application/json' })
      return
    }
    let body
    try {
      body = await readJsonBody(request)
    } catch (error) {
      sendJson(response, 400, { ok: false, error: messageOf(error) })
      return
    }
    const sessionId = validSessionId(body?.sessionId)
    if (sessionId === '') {
      sendJson(response, 400, { ok: false, error: 'sessionId must be a non-empty string' })
      return
    }
    if (body?.mode !== 'on' && body?.mode !== 'off') {
      sendJson(response, 400, { ok: false, error: 'mode must be "on" or "off"', modes: MODES })
      return
    }
    const applied = modeStore.set(sessionId, body.mode)
    if (!applied.ok) {
      sendJson(response, 500, { ok: false, error: 'the PAL mode could not be saved', mode: modeStore.get(sessionId) })
      return
    }
    if (body.mode === 'on' && typeof runner?.resetSession === 'function') {
      try {
        runner.resetSession(sessionId)
      } catch {
        /* best effort */
      }
    }
    if (body.mode === 'off' && typeof runner?.cancelSession === 'function') {
      try {
        runner.cancelSession(sessionId)
      } catch {
        /* cancellation is best effort; the mode still changes */
      }
    }
    engine.onModeChanged(sessionId, body.mode)
    sendJson(response, 200, { ok: true, sessionId, mode: body.mode, modes: MODES })
  }

  /**
   * GET /api/pal-mode/status
   * @param {any} request @param {any} response
   */
  async function status(request, response) {
    applyCors(request, response)
    if (!guard(request, response)) return
    if (request.method !== 'GET') {
      response.writeHead(405, { allow: 'GET' })
      response.end()
      return
    }
    const sessionId = validSessionId(querySessionId(request))
    if (sessionId === '') {
      sendJson(response, 400, { ok: false, error: 'a sessionId query parameter is required' })
      return
    }
    if (runtime.peek() === null) {
      // Kick the cached probe; this request reports "unknown" until it settles.
      void runtime.resolve().catch(() => {})
    }
    try {
      const snapshot = engine.snapshot(sessionId)
      sendJson(response, 200, {
        ok: true,
        ...snapshot,
        capability: runtime.capability(),
        crossVerifier: typeof crossVerifier?.status === 'function' ? crossVerifier.status() : null,
      })
    } catch (error) {
      log?.warn?.(`PAL status failed: ${messageOf(error)}`)
      sendJson(response, 500, { ok: false, error: 'could not read PAL status' })
    }
  }

  /**
   * GET /api/pal-mode/run
   * @param {any} request @param {any} response
   */
  async function run(request, response) {
    applyCors(request, response)
    if (!guard(request, response)) return
    if (request.method !== 'GET') {
      response.writeHead(405, { allow: 'GET' })
      response.end()
      return
    }
    const sessionId = validSessionId(querySessionId(request))
    let runId = ''
    try {
      runId = validRunId(new URL(request.url ?? '/', 'http://localhost').searchParams.get('runId') ?? '')
    } catch {
      runId = ''
    }
    if (sessionId === '' || runId === '') {
      sendJson(response, 400, { ok: false, error: 'sessionId and runId are required' })
      return
    }
    try {
      const detail = runStore.getRun(sessionId, runId)
      if (detail !== null && detail !== undefined && typeof runStore.runDir === 'function') {
        detail.directory = runStore.runDir(sessionId, runId)
      }
      if (detail === null || detail === undefined) {
        sendJson(response, 404, { ok: false, error: 'run not found' })
        return
      }
      sendJson(response, 200, { ok: true, run: detail })
    } catch (error) {
      log?.warn?.(`PAL run detail failed: ${messageOf(error)}`)
      sendJson(response, 500, { ok: false, error: 'could not read the PAL run' })
    }
  }

  return { mode, status, run }
}

/**
 * Register the routes on the local web server.
 * @param {any} ctx
 * @param {any} deps
 * @returns {() => void}
 */
export function registerRoutes(ctx, deps) {
  const handlers = createHandlers(deps)
  const disposeMode = ctx.webServer.register({ kind: 'exact', path: `${ROUTE_PREFIX}/mode`, handler: handlers.mode })
  const disposeStatus = ctx.webServer.register({ kind: 'exact', path: `${ROUTE_PREFIX}/status`, handler: handlers.status })
  const disposeRun = ctx.webServer.register({ kind: 'exact', path: `${ROUTE_PREFIX}/run`, handler: handlers.run })
  return () => {
    disposeMode()
    disposeStatus()
    disposeRun()
  }
}
