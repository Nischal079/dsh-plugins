import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { defaultPalRoot } from './mode-store.js'
import { atomicWriteJson, hashText, isPlainObject, messageOf, readJsonSafe } from './util.js'

const STORE_VERSION = 2

/**
 * A filesystem-safe directory segment for a session or task id.
 * @param {string} value
 * @returns {string}
 */
export function safeSegment(value) {
  const text = typeof value === 'string' ? value.trim() : ''
  if (
    text !== '' &&
    text.length <= 256 &&
    !text.includes('/') &&
    !text.includes('\\') &&
    !text.includes('\0') &&
    text !== '.' &&
    text !== '..'
  ) {
    return text
  }
  return `s-${hashText(text).slice(0, 32)}`
}

/** @param {unknown} value @returns {string} */
function runIdOf(value) {
  return typeof value === 'string' && /^[A-Za-z0-9._-]{1,120}$/u.test(value) ? value : ''
}

/** @param {unknown} value @param {number} fallback */
function integerOr(value, fallback) {
  return Number.isInteger(value) && value >= 0 ? value : fallback
}

/**
 * @param {any} plan
 * @returns {any | null}
 */
function normalizePlan(plan) {
  if (!isPlainObject(plan)) return null
  if (typeof plan.computationNeeded === 'boolean') {
    return {
      computationNeeded: plan.computationNeeded,
      question: typeof plan.question === 'string' ? plan.question : '',
      observable: typeof plan.observable === 'string' ? plan.observable : '',
      units: typeof plan.units === 'string' ? plan.units : '',
      algorithm: typeof plan.algorithm === 'string' ? plan.algorithm : '',
      complexity: typeof plan.complexity === 'string' ? plan.complexity : '',
      limitCase: typeof plan.limitCase === 'string' ? plan.limitCase : '',
      dataProvenance: typeof plan.dataProvenance === 'string' ? plan.dataProvenance : '',
      expectedOutput: typeof plan.expectedOutput === 'string' ? plan.expectedOutput : '',
      verificationProperties: Array.isArray(plan.verificationProperties)
        ? plan.verificationProperties.filter((item) => isPlainObject(item) && typeof item.name === 'string' && typeof item.kind === 'string')
        : [],
      requestedLimits: isPlainObject(plan.requestedLimits) ? plan.requestedLimits : null,
      constraints: Array.isArray(plan.constraints) ? plan.constraints.filter((item) => typeof item === 'string') : [],
      changeNote: typeof plan.changeNote === 'string' ? plan.changeNote : '',
      rationale: typeof plan.rationale === 'string' ? plan.rationale : '',
      revision: integerOr(plan.revision, 0),
      legacy: plan.legacy === true,
    }
  }
  // Legacy plan shape from v1.
  return {
    computationNeeded: true,
    question: typeof plan.task === 'string' ? plan.task : '',
    observable: '',
    units: '',
    algorithm: typeof plan.approach === 'string' ? plan.approach : '',
    complexity: '',
    limitCase: '',
    dataProvenance: '',
    expectedOutput: typeof plan.expectedOutput === 'string' ? plan.expectedOutput : '',
    verificationProperties: [],
    requestedLimits: null,
    constraints: Array.isArray(plan.constraints) ? plan.constraints.filter((item) => typeof item === 'string') : [],
    changeNote: '',
    rationale: '',
    revision: 0,
    legacy: true,
  }
}

/**
 * @param {any} raw
 * @returns {any | null}
 */
function normalizeTask(raw) {
  if (!isPlainObject(raw)) return null
  const plan = normalizePlan(raw.plan)
  return {
    turn: Number.isInteger(raw.turn) ? raw.turn : null,
    taskId: typeof raw.taskId === 'string' && raw.taskId !== '' ? raw.taskId : `task-${hashText(String(raw.turn ?? Date.now())).slice(0, 10)}`,
    attemptsUsed: integerOr(
      raw.attemptsUsed,
      isPlainObject(raw.plan) && Number.isInteger(raw.plan.attemptsUsed) ? raw.plan.attemptsUsed : 0,
    ),
    hashes: Array.isArray(raw.hashes) ? raw.hashes.filter((item) => typeof item === 'string') : [],
    plan,
    revisions: integerOr(raw.revisions, 0),
    planCalls: integerOr(raw.planCalls, 0),
    lastStatus: typeof raw.lastStatus === 'string' ? raw.lastStatus : null,
    lastFailureKind: typeof raw.lastFailureKind === 'string' ? raw.lastFailureKind : null,
  }
}

/**
 * Durable PAL task state, plans, and run reports. The store never throws into
 * the agent loop: a failed write is logged and the in-memory document remains
 * authoritative for the live process.
 *
 * @param {{
 *   rootDir?: string,
 *   retentionRuns?: number,
 *   verifiedRunRetention?: number,
 *   pinVerifiedRuns?: boolean,
 *   log?: { warn: (message: string) => void },
 * }} [options]
 */
export function createRunStore(options = {}) {
  const rootDir = options.rootDir ?? defaultPalRoot()
  const retentionRuns = Number.isInteger(options.retentionRuns) ? options.retentionRuns : 20
  const verifiedRunRetention = Number.isInteger(options.verifiedRunRetention) ? options.verifiedRunRetention : 50
  const pinVerifiedRuns = options.pinVerifiedRuns !== false
  const log = options.log
  /** @type {Map<string, any>} */
  const cache = new Map()

  const sessionsDir = join(rootDir, 'sessions')
  const runsRoot = join(rootDir, 'runs')
  const scratchRoot = join(rootDir, 'scratch')

  /** @param {string} sessionId */
  function sessionFile(sessionId) {
    return join(sessionsDir, `${safeSegment(sessionId)}.json`)
  }

  /** @param {string} sessionId */
  function sessionRunsDir(sessionId) {
    return join(runsRoot, safeSegment(sessionId))
  }

  /** @param {string} sessionId @param {string} runId */
  function runDir(sessionId, runId) {
    return join(sessionRunsDir(sessionId), safeSegment(runId))
  }

  /** @param {string} sessionId @param {string} taskId */
  function scratchDir(sessionId, taskId) {
    return join(scratchRoot, safeSegment(sessionId), safeSegment(taskId))
  }

  /** @param {string} sessionId @returns {any} */
  function load(sessionId) {
    const key = String(sessionId)
    if (cache.has(key)) return cache.get(key)
    const raw = readJsonSafe(sessionFile(key), null)
    /** @type {any} */
    const doc = {
      version: STORE_VERSION,
      sessionId: key,
      turn: null,
      task: null,
      runs: [],
    }
    if (isPlainObject(raw)) {
      if (Number.isInteger(raw.turn)) doc.turn = raw.turn
      if (isPlainObject(raw.task)) doc.task = normalizeTask(raw.task)
      else if (isPlainObject(raw.plan)) {
        doc.task = normalizeTask({
          turn: raw.turn,
          plan: raw.plan,
          attemptsUsed: raw.plan.attemptsUsed,
          hashes: raw.plan.hashes,
        })
      }
      if (Array.isArray(raw.runs)) {
        doc.runs = raw.runs
          .filter((item) => isPlainObject(item) && runIdOf(item.runId) !== '')
          .map((item) => ({
            ...item,
            pinned: item.pinned === true && pinVerifiedRuns,
            legacy: item.legacy === true || item.status === 'verified',
          }))
      }
    }
    cache.set(key, doc)
    return doc
  }

  /** @param {string} sessionId @returns {boolean} */
  function save(sessionId) {
    try {
      atomicWriteJson(sessionFile(sessionId), load(sessionId))
      return true
    } catch (error) {
      log?.warn(`could not persist PAL run store for ${safeSegment(sessionId)}: ${messageOf(error)}`)
      return false
    }
  }

  /**
   * @param {string} sessionId
   * @param {any} summary
   * @param {any} [detail]
   */
  function addRun(sessionId, summary, detail) {
    const doc = load(sessionId)
    const id = runIdOf(summary?.runId)
    if (id === '') return false
    if (isPlainObject(detail)) {
      try {
        mkdirSync(runDir(sessionId, id), { recursive: true })
        writeFileSync(join(runDir(sessionId, id), 'run.json'), `${JSON.stringify(detail, null, 2)}\n`, 'utf8')
      } catch (error) {
        log?.warn(`could not write PAL run detail: ${messageOf(error)}`)
      }
    }
    const pinned = pinVerifiedRuns && summary?.pinned === true
    doc.runs = [{ ...summary, pinned }, ...doc.runs.filter((item) => item.runId !== id)]
    const kept = []
    let unpinned = 0
    let pinnedKept = 0
    /** @type {any[]} */
    const evicted = []
    for (const run of doc.runs) {
      if (run.pinned) {
        if (pinnedKept < verifiedRunRetention) {
          kept.push(run)
          pinnedKept += 1
        } else evicted.push(run)
      } else if (unpinned < retentionRuns) {
        kept.push(run)
        unpinned += 1
      } else evicted.push(run)
    }
    doc.runs = kept
    for (const run of evicted) {
      try {
        rmSync(runDir(sessionId, run.runId), { recursive: true, force: true })
      } catch {
        /* retention cleanup is best-effort */
      }
    }
    return save(sessionId)
  }

  return {
    rootDir,
    sessionFile,
    sessionRunsDir,
    runDir,
    scratchDir,
    load,
    save,
    /** @param {string} sessionId @returns {any} */
    getTask(sessionId) {
      return load(sessionId).task
    },
    /** @param {string} sessionId @param {any} task */
    setTask(sessionId, task) {
      load(sessionId).task = normalizeTask(task)
      load(sessionId).turn = Number.isInteger(task?.turn) ? task.turn : load(sessionId).turn
      save(sessionId)
    },
    /** Legacy accessors kept for the status route/tests. */
    getPlan(sessionId) {
      return load(sessionId).task?.plan ?? null
    },
    /** @param {string} sessionId @param {any} plan */
    setPlan(sessionId, plan) {
      const doc = load(sessionId)
      if (doc.task === null) doc.task = normalizeTask({ turn: doc.turn ?? 0, plan })
      else doc.task.plan = normalizePlan(plan)
      save(sessionId)
    },
    /** @param {string} sessionId @param {number | null} turn */
    setTurn(sessionId, turn) {
      load(sessionId).turn = Number.isInteger(turn) ? turn : null
      save(sessionId)
    },
    /** @param {string} sessionId @returns {number | null} */
    getTurn(sessionId) {
      const turn = load(sessionId).turn
      return Number.isInteger(turn) ? turn : null
    },
    /** @param {string} sessionId @returns {any[]} */
    listRuns(sessionId) {
      return load(sessionId).runs.map((item) => ({ ...item }))
    },
    /** @param {string} sessionId @param {any} summary @param {any} [detail] */
    addRun,
    /** @param {string} sessionId @param {string} runId @returns {any | null} */
    getRun(sessionId, runId) {
      const id = runIdOf(runId)
      if (id === '') return null
      const summary = load(sessionId).runs.find((item) => item.runId === id)
      if (!summary) return null
      const detail = readJsonSafe(join(runDir(sessionId, id), 'run.json'), null)
      return isPlainObject(detail) ? { ...summary, ...detail } : { ...summary }
    },
    /** @param {string} sessionId @param {string} taskId @returns {string} */
    ensureScratch(sessionId, taskId) {
      const dir = scratchDir(sessionId, taskId)
      mkdirSync(dir, { recursive: true })
      return dir
    },
    /** @param {string} sessionId @param {string} runId @param {Record<string,string>} files */
    writeArtifacts(sessionId, runId, files) {
      const id = runIdOf(runId)
      if (id === '') return []
      const dir = runDir(sessionId, id)
      const written = []
      try {
        mkdirSync(dir, { recursive: true })
      } catch (error) {
        log?.warn(`could not create PAL artifact directory: ${messageOf(error)}`)
        return []
      }
      for (const [name, content] of Object.entries(files)) {
        if (!/^[A-Za-z0-9._-]{1,80}$/u.test(name)) continue
        try {
          writeFileSync(join(dir, name), String(content), 'utf8')
          written.push(name)
        } catch (error) {
          log?.warn(`could not write PAL artifact ${name}: ${messageOf(error)}`)
        }
      }
      return written
    },
    /** @param {string} sessionId */
    clearSession(sessionId) {
      const doc = load(sessionId)
      doc.task = null
      doc.runs = []
      doc.turn = null
      cache.set(String(sessionId), doc)
      try {
        rmSync(sessionRunsDir(sessionId), { recursive: true, force: true })
        rmSync(join(scratchRoot, safeSegment(sessionId)), { recursive: true, force: true })
        rmSync(sessionFile(sessionId), { force: true })
      } catch {
        /* best effort */
      }
    },
    /** @param {string} sessionId @returns {boolean} */
    hasStore(sessionId) {
      return existsSync(sessionFile(sessionId))
    },
    /** Remove artifact dirs that no summary references and empty scratch trees. */
    gc(sessionId) {
      const doc = load(sessionId)
      const known = new Set(doc.runs.map((run) => run.runId))
      const root = sessionRunsDir(sessionId)
      try {
        for (const entry of readdirSync(root, { withFileTypes: true })) {
          if (entry.isDirectory() && !known.has(entry.name)) {
            rmSync(join(root, entry.name), { recursive: true, force: true })
          }
        }
      } catch {
        /* absent directory */
      }
    },
  }
}
