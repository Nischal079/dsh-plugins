/**
 * PAL Mode — a per-session program-aided reasoning workflow for DeepSeek
 * Harness.
 *
 * OFF (the default) leaves the model's prompt and tool list untouched. ON adds
 * `pal_plan` and `pal_run`: `pal_run` executes Python in the confined process
 * sandbox together with a separately executed verifier, and only a Host-validated
 * verdict is reported as verified.
 *
 * @module @local/pal-mode
 */
import { resolveConfig } from './lib/config.js'
import { createCrossVerifier } from './lib/cross-verify.js'
import { createEngine } from './lib/engine.js'
import { registerRoutes } from './lib/http.js'
import { createModeStore } from './lib/mode-store.js'
import { buildPalPolicy } from './lib/prompt.js'
import { createRunStore } from './lib/run-store.js'
import { createRuntime } from './lib/runtime.js'
import { createRunner } from './lib/sandbox-run.js'
import { createTools } from './lib/tools.js'
import { messageOf } from './lib/util.js'

/** Loader row id. */
export const name = 'pal-mode'

/** Services the feature cannot work without. Sandbox/subprocess are optional at
 * activation and fail closed at execution time, so the toggle still works on a
 * deployment that cannot execute code. */
export const inject = ['webServer', 'tools', 'systemPrompt']

export function apply(ctx, rawConfig) {
  const config = resolveConfig(rawConfig ?? {})
  const log = createLog(ctx, config.verbose)

  if (!config.enabled) {
    log.info('disabled by configuration')
    return
  }

  const modeStore = createModeStore({ log })
  const runStore = createRunStore({
    retentionRuns: config.retentionRuns,
    verifiedRunRetention: config.verifiedRunRetention,
    pinVerifiedRuns: config.pinVerifiedRuns,
    log,
  })
  const engine = createEngine({ modeStore, runStore, config, log })
  const runtime = createRuntime({ config, ctx, log })
  const runner = createRunner({ ctx, config, runtime, runStore, log })
  const crossVerifier = createCrossVerifier({ ctx, config, log })
  const tools = createTools({ config, engine, runner, runStore, runtime, crossVerifier, log })

  // Resolve the interpreter once in the background so the first /status call can
  // show capability facts without making the toggle wait for a probe.
  void runtime.resolve().catch((error) => log.warn(`interpreter probe failed: ${messageOf(error)}`))

  /** @type {{ key: string, text: string }} */
  let policyCache = { key: '\u0000', text: '' }
  function policyText() {
    const capability = runtime.capability()
    const cross = crossVerifier.status()
    const key = [
      capability.libraries.join(','),
      (capability.catalog ?? []).map((item) => `${item.name}:${item.available ? 1 : 0}`).join(','),
      cross.mode,
      cross.available === null ? 'unknown' : cross.available ? 'yes' : 'no',
    ].join('|')
    if (policyCache.key !== key) {
      policyCache = {
        key,
        text: buildPalPolicy({
          maxAttempts: config.maxAttempts,
          libraries: capability.libraries,
          catalog: capability.catalog,
          extraGuidance: config.extraGuidance,
          crossVerifier: cross,
          answerRtol: config.answerRtol,
          answerAtol: config.answerAtol,
          requireAnswerCheck: config.requireAnswerCheck,
        }),
      }
    }
    return policyCache.text
  }

  // Same-origin Host routes used by the composer toggle and inspector.
  ctx.effect(() => registerRoutes(ctx, { engine, modeStore, runStore, runtime, runner, crossVerifier, log }), 'pal-mode: routes')

  // Global tools, admitted only while the calling agent's session has PAL on.
  ctx.effect(() => {
    const disposers = tools.map((definition) =>
      ctx.tools.register(definition, {
        when: (context) => {
          const id = context?.agent?.id
          return id !== undefined && id !== null && modeStore.isOn(String(id))
        },
      }),
    )
    return () => {
      for (const dispose of disposers) {
        try {
          dispose()
        } catch {
          /* already disposed */
        }
      }
    }
  }, 'pal-mode: tools')

  // Turn boundaries create/reset the per-task budget and settle the visible phase.
  ctx.effect(
    () =>
      ctx.on('session/event', (session, event) => {
        try {
          if (session === undefined || session === null || event === undefined || event === null) return
          const sessionId = String(session.id)
          if (event.type === 'turn/start') engine.onTurnStart(sessionId, event.data?.turn)
          else if (event.type === 'turn/end') engine.onTurnEnd(sessionId)
        } catch (error) {
          log.warn(`PAL session event handling failed: ${messageOf(error)}`)
        }
      }),
    'pal-mode: session events',
  )

  const promptOrder = (() => {
    try {
      return ctx.systemPrompt.getSectionOrder('TOOL_WEB_SEARCH') + 0.7
    } catch {
      return 41
    }
  })()

  // Per-agent policy: a prompt section that is empty while OFF, plus a guard that
  // keeps a queued call from running after the toggle is switched off.
  ctx.effect(() => {
    /** @type {Map<object, () => void>} */
    const disposers = new Map()

    /** @param {any} agent */
    const attach = (agent) => {
      if (agent === undefined || agent === null || agent.ctx === undefined) return
      if (disposers.has(agent)) return
      const sessionId = String(agent.id)
      const dispose = agent.ctx.effect(() => {
        const disposeGuard = agent.ctx.tools.guard((execution) => {
          if (execution === undefined || execution === null) return undefined
          if (execution.name !== 'pal_run' && execution.name !== 'pal_plan') return undefined
          const id = String(execution.agent?.id ?? sessionId)
          if (modeStore.isOn(id)) return undefined
          return 'PAL Mode is off for this session: the composer toggle is OFF. Answer without PAL execution.'
        })
        const disposeSection = agent.ctx.systemPrompt.section({
          name: 'pal:policy',
          order: promptOrder,
          text: () => (modeStore.isOn(sessionId) ? policyText() : ''),
        })
        return () => {
          disposeSection()
          disposeGuard()
          disposers.delete(agent)
        }
      }, 'pal-mode: per-agent policy')
      disposers.set(agent, dispose)
    }

    const off = ctx.on('agent/created', ({ agent }) => {
      attach(agent)
    })

    try {
      for (const agent of ctx.get('agents')?.list?.() ?? []) attach(agent)
    } catch {
      /* an unreachable agent is left to the next creation */
    }

    return () => {
      off()
      for (const dispose of [...disposers.values()]) {
        try {
          dispose()
        } catch {
          /* already disposed with its agent */
        }
      }
      disposers.clear()
    }
  }, 'pal-mode: agent bindings')

  // Terminate any child the plugin still owns and forget live phase state.
  ctx.effect(
    () => () => {
      try {
        runner.disposeAll()
      } catch {
        /* provider cleanup is best effort */
      }
      engine.dispose()
    },
    'pal-mode: cleanup',
  )

  log.info(
    `ready (default=off, maxAttempts=${config.maxAttempts}, maxPlanRevisions=${config.maxPlanRevisions}, requireVerification=${config.requireVerification}, timeout=${config.executionTimeoutMs} ms)`,
  )
}

/**
 * @param {any} ctx
 * @param {boolean} verbose
 */
function createLog(ctx, verbose) {
  /** @param {'info' | 'warn' | 'error'} level @param {string} message */
  const write = (level, message) => {
    try {
      const logger = ctx?.logger
      if (logger && typeof logger[level] === 'function') {
        logger[level](`[pal-mode] ${message}`)
        return
      }
      if (level === 'info' && !verbose) return
      const fallback = level === 'error' ? console.error : level === 'warn' ? console.warn : console.log
      fallback(`[pal-mode] ${message}`)
    } catch {
      /* logging must never break the agent loop */
    }
  }
  return {
    info: (message) => write('info', message),
    warn: (message) => write('warn', message),
    error: (message) => write('error', message),
  }
}
