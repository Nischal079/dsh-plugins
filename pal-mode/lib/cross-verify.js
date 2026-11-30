import { isPlainObject, messageOf, truncate } from './util.js'
import { redactText } from './redact.js'

const SYSTEM = [
  'You are an adversarial scientific and computational auditor.',
  'You receive a task plan, a primary program, an independent verifier program, the two reported answers, and Host-decoded checks.',
  'Your job is to find conceptual errors that two programs written by the same model could share: misinterpreted requirements, wrong units or dimensions, sign conventions, boundary/limit behavior, invalid assumptions, and checks that merely restate the programs.',
  'Return ONLY a JSON object with this shape:',
  '{"agrees": true|false, "confidence": "high"|"medium"|"low", "concerns": ["..."], "possible_misinterpretations": ["..."], "suggested_checks": ["..."]}',
  'Set agrees=false if the result could be a self-consistent execution of the wrong problem or if a correctness-critical property is unchecked.',
  'Use confidence "low" when you had too little information to judge. Do not rewrite code. Do not speculate about hidden reasoning. Keep every list short and specific.',
].join('\n')

/** @param {unknown} value */
function textOf(value) {
  return typeof value === 'string' ? value : ''
}

/** @param {unknown} value */
function redactJson(value, max) {
  return truncate(redactText(JSON.stringify(value ?? null)).text, max)
}

/**
 * Normalise a provider catalogue of unknown shape into callable routes.
 * @param {unknown} providers
 * @returns {{ provider: string, model: string, preferred: boolean }[]}
 */
function routesFromProviders(providers) {
  const out = []
  if (!Array.isArray(providers)) return out
  for (const entry of providers) {
    if (typeof entry === 'string') continue
    if (!isPlainObject(entry)) continue
    const provider = entry.id ?? entry.provider ?? entry.name ?? entry.key
    if (typeof provider !== 'string' || provider === '') continue
    const models = entry.models ?? entry.modelIds ?? entry.availableModels
    if (Array.isArray(models) && models.length > 0) {
      for (const item of models) {
        const model = typeof item === 'string' ? item : item?.id ?? item?.model ?? item?.name
        if (typeof model !== 'string' || model === '') continue
        out.push({
          provider,
          model,
          preferred: item?.default === true || item?.isDefault === true || item?.recommended === true,
        })
      }
    }
  }
  return out
}

/**
 * The route the current session is using, probed across the documented shapes.
 * A failed probe returns null and leaves the independence check unperformed.
 * @param {any} ctx
 * @param {string} sessionId
 * @returns {any | null}
 */
function sessionRouteOf(ctx, sessionId) {
  try {
    const agent = ctx.get?.('agents')?.get?.(sessionId)
    const header =
      agent?.session?.requestHeader?.() ??
      agent?.requestHeader?.() ??
      agent?.session?.header?.() ??
      null
    const route = header?.config ?? header ?? null
    if (route !== null && typeof route === 'object') return route
    const selected = ctx.get?.('agentDefaultModel')?.currentSelection?.()
    return selected && typeof selected.provider === 'string' ? selected : null
  } catch {
    return null
  }
}

/**
 * @param {any} llm
 * @param {{ provider: string, model: string, maxTokens: number }} route
 * @param {any} options
 * @param {AbortSignal} signal
 * @param {number} timeoutMs
 */
async function collectText(llm, route, options, signal, timeoutMs) {
  const prepared = await llm.prepareCall({ provider: route.provider, model: route.model, maxTokens: route.maxTokens, temperature: 0 }, signal)
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  const onAbort = () => controller.abort()
  signal?.addEventListener?.('abort', onAbort, { once: true })
  try {
    const stream = prepared.stream({
      ...prepared.config,
      ...options,
      signal: controller.signal,
      temperature: 0,
      maxTokens: route.maxTokens,
    })
    let text = ''
    /** @type {any} */
    let finish = null
    for await (const chunk of stream) {
      if (chunk?.type === 'text-delta' && typeof chunk.text === 'string') text += chunk.text
      else if (chunk?.type === 'finish') {
        finish = chunk.reason
        if (chunk.reason?.kind === 'error' || chunk.reason?.kind === 'aborted') {
          throw new Error(chunk.reason.failure?.message || 'the audit model aborted the request')
        }
      }
    }
    return { text, finish }
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener?.('abort', onAbort)
  }
}

/** @param {string} text */
function parseVerdict(text) {
  const trimmed = text.trim()
  const first = trimmed.indexOf('{')
  const last = trimmed.lastIndexOf('}')
  if (first < 0 || last <= first) throw new Error('the audit model did not return JSON')
  const parsed = JSON.parse(trimmed.slice(first, last + 1))
  if (!isPlainObject(parsed) || typeof parsed.agrees !== 'boolean') {
    throw new Error('the audit JSON has no boolean `agrees`')
  }
  /** @param {unknown} value @param {number} max */
  const list = (value, max) =>
    Array.isArray(value) ? value.filter((item) => typeof item === 'string' && item.trim() !== '').slice(0, max).map((item) => truncate(item.trim(), 600)) : []
  return {
    agrees: parsed.agrees,
    // A missing or unrecognised confidence is treated as low so it cannot
    // silently upgrade the tier. See crossVerifierRequireConfidence.
    confidence: parsed.confidence === 'high' || parsed.confidence === 'medium' ? parsed.confidence : 'low',
    concerns: list(parsed.concerns, 8),
    misinterpretations: list(parsed.possible_misinterpretations, 8),
    suggestedChecks: list(parsed.suggested_checks, 8),
  }
}

/**
 * Opt-in second-model audit. It never changes a verdict to a better tier when
 * the audit fails or is unavailable; it only upgrades when a distinct model
 * agrees with sufficient confidence, and downgrades when it disagrees.
 *
 * @param {{
 *   ctx: any,
 *   config: any,
 *   log?: { warn: (message: string) => void },
 * }} options
 */
export function createCrossVerifier(options) {
  const { ctx, config, log } = options
  const mode = config.crossVerifierMode ?? (config.crossVerifierEnabled ? 'explicit' : 'off')
  /** @type {Map<string, any>} */
  const routeCache = new Map()
  /** @type {any | null} */
  let lastResolved = null

  function configuredRoute() {
    if (config.crossVerifierProvider !== '' && config.crossVerifierModel !== '') {
      return { provider: config.crossVerifierProvider, model: config.crossVerifierModel }
    }
    return null
  }

  /**
   * Best-effort discovery of a distinct route. Every probe is defensive: an
   * unknown or absent service shape simply contributes no candidates.
   * @param {string} sessionId
   * @returns {Promise<{ route: any | null, reason: string }>}
   */
  async function discoverRoute(sessionId) {
    const explicit = configuredRoute()
    if (explicit !== null) return { route: explicit, reason: '' }
    if (mode !== 'auto') return { route: null, reason: 'cross-model audit is off' }

    const sessionRoute = sessionRouteOf(ctx, sessionId)
    const sources = []
    const llm = ctx.get?.('llm')
    if (llm) {
      sources.push(() => llm.listProviders?.())
      sources.push(() => llm.providers?.())
    }
    const catalog = ctx.get?.('modelCatalog')
    if (catalog) {
      sources.push(() => catalog.providers?.())
      sources.push(() => catalog.list?.())
    }
    const agent = ctx.get?.('agents')?.get?.(sessionId)
    if (agent) {
      sources.push(() => agent.modelCatalog?.())
      sources.push(() => agent.listProviders?.())
    }

    /** @type {{ provider: string, model: string, preferred: boolean }[]} */
    const candidates = []
    for (const source of sources) {
      try {
        const value = await source()
        candidates.push(...routesFromProviders(value))
      } catch {
        /* an unsupported shape contributes no candidates */
      }
    }
    const distinct = candidates.filter(
      (candidate) =>
        !(
          sessionRoute !== null &&
          sessionRoute.provider === candidate.provider &&
          sessionRoute.model === candidate.model
        ),
    )
    if (distinct.length === 0) {
      return {
        route: null,
        reason:
          candidates.length === 0
            ? 'no model catalogue is exposed to discover a distinct audit route; set crossVerifierProvider and crossVerifierModel'
            : 'every discoverable audit route matches the session route; set crossVerifierProvider and crossVerifierModel',
      }
    }
    const chosen = distinct.find((candidate) => candidate.preferred) ?? distinct[0]
    return { route: { provider: chosen.provider, model: chosen.model }, reason: '' }
  }

  async function resolveRoute(sessionId, force = false) {
    if (!force && routeCache.has(sessionId)) return routeCache.get(sessionId)
    const resolved = await discoverRoute(sessionId)
    routeCache.set(sessionId, resolved)
    lastResolved = resolved
    return resolved
  }

  return {
    enabled: mode !== 'off',
    mode,

    /**
     * Synchronous capability facts for /status and the model policy. `available`
     * is null until an audit has resolved a route.
     */
    status() {
      const explicit = configuredRoute()
      if (mode === 'off') {
        return { mode, configured: explicit !== null, available: false, route: null, reason: 'cross-model audit is off' }
      }
      if (explicit !== null) {
        return { mode, configured: true, available: true, route: explicit, reason: '' }
      }
      return {
        mode,
        configured: false,
        available: lastResolved === null ? null : lastResolved.route !== null,
        route: lastResolved?.route ?? null,
        reason: lastResolved?.reason ?? 'auto discovery has not run yet',
      }
    },

    /**
     * @param {{
     *   sessionId: string,
     *   plan: any,
     *   program: string,
     *   verificationProgram: string,
     *   primary: any,
     *   verifier: any,
     *   checks: any[],
     *   answer: unknown,
     *   signal?: AbortSignal,
     * }} request
     */
    async audit(request) {
      if (mode === 'off') return { status: 'disabled', reason: 'cross-model audit is off' }
      const llm = ctx.get?.('llm')
      if (llm === undefined || llm === null || typeof llm.prepareCall !== 'function') {
        return { status: 'unavailable', reason: 'the llm service is unavailable' }
      }
      if (request.program.length > config.crossVerifierMaxProgramChars || request.verificationProgram.length > config.crossVerifierMaxProgramChars) {
        return {
          status: 'skipped',
          reason: `a program exceeds the ${config.crossVerifierMaxProgramChars}-character cross-audit limit`,
        }
      }

      const resolved = await resolveRoute(request.sessionId)
      if (resolved.route === null) {
        return { status: 'unavailable', reason: resolved.reason }
      }
      const route = resolved.route
      const sessionRoute = sessionRouteOf(ctx, request.sessionId)
      if (
        sessionRoute !== null &&
        sessionRoute.provider === route.provider &&
        sessionRoute.model === route.model
      ) {
        return {
          status: 'same-model-skipped',
          reason: 'the configured audit route is the session route, so it would not be independent',
          model: route,
        }
      }

      const planLines = [
        `Question: ${textOf(request.plan?.question)}`,
        `Observable: ${textOf(request.plan?.observable)}`,
        `Units: ${textOf(request.plan?.units)}`,
        `Algorithm: ${textOf(request.plan?.algorithm)}`,
        `Complexity: ${textOf(request.plan?.complexity)}`,
        `Limit case: ${textOf(request.plan?.limitCase)}`,
        `Data provenance: ${textOf(request.plan?.dataProvenance)}`,
        `Expected output: ${textOf(request.plan?.expectedOutput)}`,
        `Declared verification properties: ${redactJson(request.plan?.verificationProperties ?? [], 2_000)}`,
      ]
      const prompt = [
        redactText(planLines.join('\n')).text,
        '',
        'Primary program:',
        '```python',
        truncate(request.program, config.crossVerifierMaxProgramChars),
        '```',
        '',
        'Verifier program:',
        '```python',
        truncate(request.verificationProgram, config.crossVerifierMaxProgramChars),
        '```',
        '',
        `Primary answer: ${redactJson(request.answer, 4_000)}`,
        `Verifier answer: ${redactJson(request.verifier?.result?.answer, 4_000)}`,
        '',
        'Host-decoded checks:',
        truncate(redactText(JSON.stringify(request.checks ?? [], null, 1)).text, 6_000),
        '',
        `Primary stdout tail: ${truncate(request.primary?.stdoutTail ?? request.primary?.stdout ?? '', 1_500)}`,
        `Primary stderr tail: ${truncate(request.primary?.stderrTail ?? request.primary?.stderr ?? '', 1_500)}`,
      ].join('\n')

      try {
        const { text } = await collectText(
          llm,
          { provider: route.provider, model: route.model, maxTokens: config.crossVerifierMaxTokens },
          {
            messages: [{ role: 'user', content: [{ type: 'text', text: prompt }] }],
            system: SYSTEM,
            sessionId: request.sessionId,
            purpose: 'pal-cross-verify',
          },
          request.signal ?? new AbortController().signal,
          config.crossVerifierTimeoutMs,
        )
        const verdict = parseVerdict(text)
        return {
          status: verdict.agrees ? 'agrees' : 'disagrees',
          model: route,
          confidence: verdict.confidence,
          concerns: verdict.concerns,
          misinterpretations: verdict.misinterpretations,
          suggestedChecks: verdict.suggestedChecks,
          reason: verdict.agrees ? '' : (verdict.concerns[0] ?? 'the second-model audit disagrees'),
          rawTail: truncate(redactText(text).text, 1_200),
        }
      } catch (error) {
        const reason = messageOf(error)
        log?.warn?.(`PAL cross-model audit failed: ${reason}`)
        return { status: 'failed', reason, model: route, rawTail: '' }
      }
    },
  }
}
