import { homedir } from 'node:os'
import { join } from 'node:path'
import { atomicWriteJson, isPlainObject, messageOf, readJsonSafe } from './util.js'

/** @typedef {'on' | 'off'} PalMode */

export const MODE_ON = /** @type {const} */ ('on')
export const MODE_OFF = /** @type {const} */ ('off')
export const MODES = Object.freeze([MODE_OFF, MODE_ON])

const MAX_TRACKED_SESSIONS = 500

/**
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {string}
 */
export function defaultPalRoot(env = process.env) {
  const home = typeof env?.DSH_HOME === 'string' && env.DSH_HOME.trim() !== '' ? env.DSH_HOME : join(homedir(), '.dsh')
  return join(home, 'pal')
}

/**
 * @param {unknown} value
 * @returns {string}
 */
function sessionKey(value) {
  if (typeof value !== 'string') return ''
  const text = value.trim()
  if (text === '' || text.length > 256) return ''
  return text
}

/**
 * Durable per-session PAL mode.
 *
 * Only `on` entries are stored, so the default for every new or unknown session
 * is OFF. The file is plugin-owned state: no session event type is appended and
 * the ON/OFF state never enters model history.
 *
 * @param {{ file?: string, maxSessions?: number, log?: { warn: (message: string) => void } }} [options]
 */
export function createModeStore(options = {}) {
  const file = options.file ?? join(defaultPalRoot(), 'modes.json')
  const maxSessions = options.maxSessions ?? MAX_TRACKED_SESSIONS
  const log = options.log
  /** @type {Map<string, PalMode> | null} */
  let cache = null

  /** @returns {Map<string, PalMode>} */
  function load() {
    if (cache !== null) return cache
    cache = new Map()
    const parsed = readJsonSafe(file, null)
    const modes = isPlainObject(parsed) && isPlainObject(parsed.modes) ? parsed.modes : null
    if (modes !== null) {
      for (const [key, value] of Object.entries(modes)) {
        const id = sessionKey(key)
        if (id !== '' && value === MODE_ON) cache.set(id, MODE_ON)
      }
    }
    return cache
  }

  return {
    file,
    /** @param {string} sessionId @returns {PalMode} */
    get(sessionId) {
      const id = sessionKey(sessionId)
      return id !== '' && load().get(id) === MODE_ON ? MODE_ON : MODE_OFF
    },
    /** @param {string} sessionId @returns {boolean} */
    isOn(sessionId) {
      return this.get(sessionId) === MODE_ON
    },
    /**
     * @param {string} sessionId
     * @param {PalMode} mode
     * @returns {{ ok: boolean, mode: PalMode, changed: boolean }}
     */
    set(sessionId, mode) {
      const id = sessionKey(sessionId)
      if (id === '' || (mode !== MODE_ON && mode !== MODE_OFF)) return { ok: false, mode: MODE_OFF, changed: false }
      const modes = load()
      const previous = modes.get(id) === MODE_ON ? MODE_ON : MODE_OFF
      if (previous === mode) return { ok: true, mode, changed: false }

      // Build the candidate first, persist it, then swap the cache: a failed
      // write leaves both the file and the live mode unchanged.
      const candidate = new Map(modes)
      if (mode === MODE_ON) {
        candidate.delete(id)
        candidate.set(id, MODE_ON)
        while (candidate.size > maxSessions) {
          const oldest = candidate.keys().next()
          if (oldest.done) break
          candidate.delete(oldest.value)
        }
      } else {
        candidate.delete(id)
      }
      try {
        atomicWriteJson(file, { version: 1, modes: Object.fromEntries(candidate) })
      } catch (error) {
        log?.warn(`could not persist PAL mode: ${messageOf(error)}`)
        return { ok: false, mode: previous, changed: false }
      }
      cache = candidate
      return { ok: true, mode, changed: true }
    },
    /** @returns {Record<string, PalMode>} */
    all() {
      return Object.fromEntries(load())
    },
    /** Drop the in-memory cache so the next read observes the file. */
    reset() {
      cache = null
    },
  }
}
