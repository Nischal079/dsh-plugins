import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join, relative } from 'node:path'
import { redactText, redactValue } from './redact.js'
import { headTail, isPlainObject, messageOf, readJsonSafe, truncate } from './util.js'

/** The shipped Python guard, copied into every run directory. */
const RUNNER_SOURCE = readFileSync(fileURLToPath(new URL('./runner.py', import.meta.url)), 'utf8')
const MAX_SPILL_BYTES = 8 * 1024 * 1024
const MAX_ARTIFACT_FILES = 100

/** @param {unknown} error @returns {string} */
function codeOf(error) {
  return typeof error === 'object' && error !== null && typeof (/** @type {any} */ (error).code) === 'string'
    ? /** @type {any} */ (error).code
    : ''
}

/**
 * Execute one Python program inside the process sandbox.
 *
 * @param {{
 *   ctx: any,
 *   config: any,
 *   runtime: any,
 *   runStore: any,
 *   log?: { info?: (message: string) => void, warn?: (message: string) => void },
 * }} options
 */
export function createRunner(options) {
  const { ctx, config, runtime, runStore, log } = options
  /** @type {Map<string, Set<any>>} */
  const activeBySession = new Map()
  /** @type {Set<string>} */
  const cancelled = new Set()

  /** @param {string} sessionId */
  function workspaceOf(sessionId) {
    try {
      // The live Agent owns the Session; the `agents` service is the correct
      // lookup (there is no `sessions` service). `workingDirectory.get` takes
      // the Session, so unwrap `agent.session` when present.
      const agent = ctx.get?.('agents')?.get?.(sessionId)
      const session = agent?.session ?? agent
      const workingDirectory = ctx.get?.('workingDirectory')
      const headerCwd = session?.header?.cwd
      const directory =
        typeof headerCwd === 'string' && headerCwd !== ''
          ? headerCwd
          : session !== undefined && typeof workingDirectory?.get === 'function'
            ? workingDirectory.get(session)
            : ''
      if (typeof directory === 'string' && directory !== '' && existsSync(directory)) return directory
      const fallback = workingDirectory?.defaultDirectory
      if (typeof fallback === 'string' && fallback !== '' && existsSync(fallback)) return fallback
    } catch {
      /* fall through */
    }
    return process.cwd()
  }

  /** @param {any} reader */
  function readCollected(reader) {
    if (reader === undefined || reader === null || typeof reader.readFrom !== 'function') {
      return { text: '', truncated: false }
    }
    try {
      const read = reader.readFrom(0)
      return { text: typeof read?.text === 'string' ? read.text : '', truncated: Boolean(read?.lossy) }
    } catch (error) {
      return { text: `[PAL: could not read process output: ${messageOf(error)}]`, truncated: true }
    }
  }

  /**
   * @param {string} root
   * @param {string} [prefix]
   * @returns {{ name: string, bytes: number, scratch?: boolean }[]}
   */
  function listArtifacts(root, prefix = '') {
    /** @type {{ name: string, bytes: number, scratch?: boolean }[]} */
    const out = []
    /** @param {string} directory */
    const walk = (directory) => {
      let entries = []
      try {
        entries = readdirSync(directory, { withFileTypes: true })
      } catch {
        return
      }
      for (const entry of entries) {
        if (out.length >= MAX_ARTIFACT_FILES) return
        const full = join(directory, entry.name)
        const rel = relative(root, full)
        if (entry.isDirectory()) {
          if (entry.name === 'tmp') continue
          walk(full)
          continue
        }
        if (!entry.isFile()) continue
        try {
          out.push({ name: prefix === '' ? rel : `${prefix}${rel}`, bytes: statSync(full).size, ...(prefix === '' ? {} : { scratch: true }) })
        } catch {
          /* a vanished artifact is simply omitted */
        }
      }
    }
    walk(root)
    return out
  }

  return {
    /**
     * @param {{
     *   sessionId: string,
     *   runId: string,
     *   kind: 'primary' | 'verify',
     *   code: string,
     *   primaryFacts?: any,
     *   timeoutMs?: number,
     *   memoryMb?: number,
     *   scratchDir?: string,
     *   signal?: AbortSignal,
     * }} request
     */
    async execute(request) {
      const startedAt = Date.now()
      const sessionId = String(request.sessionId)
      const runId = String(request.runId)
      const kind = request.kind === 'verify' ? 'verify' : 'primary'
      const runDir = runStore.runDir(sessionId, runId)
      const workDir = join(runDir, kind)
      const sandbox = ctx.get?.('sandbox')
      const subprocess = ctx.get?.('subprocess')
      const timeoutMs = Number.isInteger(request.timeoutMs) ? request.timeoutMs : config.executionTimeoutMs
      const memoryMb = Number.isInteger(request.memoryMb) ? request.memoryMb : config.memoryLimitMb
      const scratchDir = typeof request.scratchDir === 'string' && request.scratchDir !== '' ? request.scratchDir : null
      const scratchMode = scratchDir === null ? 'none' : process.platform === 'win32' ? 'per-run' : 'task'

      /** @param {string} code @param {string} message @param {boolean} [executed] */
      const failure = (code, message, executed = false) => ({
        ok: false,
        executed,
        exitCode: null,
        signal: null,
        timedOut: false,
        denied: false,
        durationMs: Date.now() - startedAt,
        stdout: '',
        stderr: '',
        stdoutHead: '',
        stdoutTail: '',
        stdoutDigest: null,
        stderrHead: '',
        stderrTail: '',
        stderrDigest: null,
        stdoutTruncated: false,
        stderrTruncated: false,
        redactions: 0,
        sandbox: null,
        result: null,
        report: null,
        artifacts: [],
        scratch: { mode: scratchMode, dir: scratchDir },
        error: { code, message },
      })

      if (sandbox === undefined || sandbox === null || typeof sandbox.confine !== 'function') {
        return failure('sandbox_unavailable', 'The process sandbox is unavailable, so PAL refuses to execute code unconfined.')
      }
      if (subprocess === undefined || subprocess === null || typeof subprocess.spawn !== 'function') {
        return failure('runtime_unavailable', 'The subprocess service is unavailable, so PAL cannot execute code.')
      }

      const capability = await runtime.resolve()
      if (!capability.ok) return failure('runtime_unavailable', capability.reason || 'No Python 3 interpreter is available.')

      try {
        mkdirSync(workDir, { recursive: true })
        mkdirSync(join(workDir, 'tmp'), { recursive: true })
        writeFileSync(join(runDir, 'runner.py'), RUNNER_SOURCE, 'utf8')
      } catch (error) {
        return failure('runtime_unavailable', `Could not create the PAL run directory: ${messageOf(error)}`)
      }

      const programPath = join(workDir, kind === 'verify' ? 'verify.py' : 'program.py')
      const resultPath = join(workDir, 'result.json')
      const reportPath = join(workDir, 'runner-report.json')
      const primaryPath = join(workDir, 'primary.json')
      try {
        writeFileSync(programPath, String(request.code), 'utf8')
        if (kind === 'verify') {
          writeFileSync(primaryPath, `${JSON.stringify(request.primaryFacts ?? {}, null, 2)}\n`, 'utf8')
        }
      } catch (error) {
        return failure('runtime_unavailable', `Could not write the PAL program: ${messageOf(error)}`)
      }

      const workspace = workspaceOf(sessionId)
      const scratchForChild = scratchMode === 'task' && scratchDir !== null ? scratchDir : workDir
      try {
        if (scratchMode === 'task' && scratchDir !== null) mkdirSync(scratchDir, { recursive: true })
      } catch (error) {
        return failure('runtime_unavailable', `Could not create the PAL scratch directory: ${messageOf(error)}`)
      }
      const env = {
        PATH: `${join(capability.path, '..')}:/usr/bin:/bin:/usr/sbin:/sbin`,
        HOME: workDir,
        TMPDIR: join(workDir, 'tmp'),
        LANG: 'en_US.UTF-8',
        LC_ALL: 'en_US.UTF-8',
        PYTHONUNBUFFERED: '1',
        PYTHONDONTWRITEBYTECODE: '1',
        PAL_RESULT: resultPath,
        PAL_REPORT: reportPath,
        PAL_RUN_DIR: workDir,
        PAL_SCRATCH: scratchForChild,
        PAL_WORKSPACE: workspace,
        PAL_PRIMARY: kind === 'verify' ? primaryPath : '',
        PAL_LIMITS: JSON.stringify({
          memoryMb,
          cpuSeconds: Math.ceil(timeoutMs / 1000) + 2,
          maxOutputBytes: config.maxOutputBytes,
        }),
        OMP_NUM_THREADS: '2',
        OPENBLAS_NUM_THREADS: '2',
        MKL_NUM_THREADS: '2',
        NUMEXPR_NUM_THREADS: '2',
      }

      const argv = [capability.path, '-I', '-B', join(runDir, 'runner.py'), programPath]
      /** @type {any} */
      let confined
      try {
        const policy = {
          mode: 'workspace-write',
          workspaceRoot: runDir,
          sessionId,
          ...(scratchMode === 'task' && scratchDir !== null ? { additionalWritableRoots: [scratchDir] } : {}),
        }
        confined = await sandbox.confine(argv, policy, request.signal)
      } catch (error) {
        return failure('sandbox_unavailable', `The sandbox could not confine the process, so PAL did not run it: ${messageOf(error)}`)
      }
      const spawnArgv = Array.isArray(confined?.argv) ? confined.argv : argv
      const denialSignatures = Array.isArray(confined?.denialSignatures) ? confined.denialSignatures.map(String) : []
      const runnerFailureRules = Array.isArray(confined?.runnerFailureRules) ? confined.runnerFailureRules : []

      if (cancelled.has(sessionId) || request.signal?.aborted) {
        cancelled.delete(sessionId)
        return failure('aborted', 'The run was cancelled before the process started.')
      }
      /** @type {any} */
      let handle
      try {
        handle = subprocess.spawn({
          argv: spawnArgv,
          cwd: workspace,
          stdio: {
            stdin: 'ignore',
            stdout: { maxBytes: config.maxOutputBytes, spill: { maxBytes: MAX_SPILL_BYTES } },
            stderr: { maxBytes: config.maxOutputBytes, spill: { maxBytes: MAX_SPILL_BYTES } },
          },
          graceMs: 3000,
          env,
          signal: request.signal,
        })
      } catch (error) {
        if (request.signal?.aborted) return failure('aborted', 'The run was cancelled before the process started.')
        const code = codeOf(error)
        if (code === 'ENOENT' || code === 'EACCES') {
          return failure('runtime_unavailable', `The Python interpreter could not be started: ${messageOf(error)}`)
        }
        return failure('spawn_failed', `The confined process could not be started: ${messageOf(error)}`)
      }

      if (!activeBySession.has(sessionId)) activeBySession.set(sessionId, new Set())
      activeBySession.get(sessionId).add(handle)
      let timedOut = false
      const timer = setTimeout(() => {
        timedOut = true
        try {
          handle.terminate()
        } catch {
          /* the provider owns termination */
        }
      }, timeoutMs)
      if (typeof timer === 'object' && timer !== null && typeof timer.unref === 'function') timer.unref()

      /** @type {any} */
      let outcome = null
      let doneError = null
      try {
        outcome = await handle.done
      } catch (error) {
        doneError = error
      } finally {
        clearTimeout(timer)
        const set = activeBySession.get(sessionId)
        set?.delete(handle)
        if (set && set.size === 0) activeBySession.delete(sessionId)
      }

      const durationMs = Date.now() - startedAt
      const stdout = readCollected(handle.collected?.stdout)
      const stderr = readCollected(handle.collected?.stderr)
      const exitCode = typeof outcome?.exitCode === 'number' ? outcome.exitCode : null
      const signal = typeof outcome?.signal === 'string' ? outcome.signal : null
      const stderrText = stderr.text

      const runnerFailure = runnerFailureRules.find((rule) =>
        (Array.isArray(rule?.fatalSignatures) ? rule.fatalSignatures : []).some(
          (signature) => typeof signature === 'string' && signature !== '' && stderrText.toLowerCase().includes(signature.toLowerCase()),
        ),
      )

      const stdoutRedacted = config.redactSecrets ? redactText(stdout.text) : { text: stdout.text, redactions: 0 }
      const stderrRedacted = config.redactSecrets ? redactText(stderrText) : { text: stderrText, redactions: 0 }
      const stdoutText = truncate(stdoutRedacted.text, config.maxOutputBytes)
      const stderrSafe = truncate(stderrRedacted.text, config.maxOutputBytes)
      const stdoutSlices = headTail(stdoutText, config.outputDetail === 'full' ? config.maxOutputBytes : 4_000)
      const stderrSlices = headTail(stderrSafe, config.outputDetail === 'full' ? config.maxOutputBytes : 4_000)

      try {
        writeFileSync(join(workDir, 'stdout.log'), stdoutText, 'utf8')
        writeFileSync(join(workDir, 'stderr.log'), stderrSafe, 'utf8')
      } catch {
        /* logs are supplementary */
      }

      const resultSize = (() => {
        try {
          return statSync(resultPath).size
        } catch {
          return 0
        }
      })()
      const resultOversize = resultSize > 1_000_000
      const rawResult = resultOversize ? null : readJsonSafe(resultPath, null)
      const rawReport = readJsonSafe(reportPath, null)
      // Structured output is a leak channel too: a program can put a secret in
      // `answer` or `checks` and never print it. Redact before anything reads it.
      const resultRedacted = config.redactSecrets ? redactValue(rawResult) : { value: rawResult, redactions: 0 }
      const reportRedacted = config.redactSecrets ? redactValue(rawReport) : { value: rawReport, redactions: 0 }
      const result = resultRedacted.value
      const report = reportRedacted.value
      const redactions = stdoutRedacted.redactions + stderrRedacted.redactions + resultRedacted.redactions + reportRedacted.redactions
      const artifacts = [
        ...listArtifacts(runDir),
        ...(scratchMode === 'task' && scratchDir !== null ? listArtifacts(scratchDir, 'scratch/') : []),
      ]

      const base = {
        exitCode,
        signal,
        timedOut,
        denied: false,
        durationMs,
        stdout: stdoutText,
        stderr: stderrSafe,
        stdoutHead: stdoutSlices.head,
        stdoutTail: stdoutSlices.tail,
        stdoutDigest: stdoutSlices.digest,
        stderrHead: stderrSlices.head,
        stderrTail: stderrSlices.tail,
        stderrDigest: stderrSlices.digest,
        stdoutTruncated: stdout.truncated || stdoutSlices.truncated,
        stderrTruncated: stderr.truncated || stderrSlices.truncated,
        redactions,
        result: isPlainObject(result) ? result : null,
        resultOversize,
        report: isPlainObject(report) ? report : null,
        artifacts,
        scratch: { mode: scratchMode, dir: scratchDir },
        sandbox: {
          mode: 'workspace-write',
          enforcement: typeof confined?.enforcement === 'string' ? confined.enforcement : 'unknown',
          denied: false,
        },
      }

      if (runnerFailure !== undefined) {
        return {
          ...base,
          ok: false,
          executed: false,
          error: {
            code: 'sandbox_unavailable',
            message: `The sandbox runner failed before the program ran: ${truncate(stderrSafe || 'runner failure', 600)}`,
          },
        }
      }
      if (doneError !== null) {
        return { ...base, ok: false, executed: true, error: { code: 'process_failed', message: messageOf(doneError) } }
      }

      const aborted = request.signal?.aborted === true || cancelled.has(sessionId)
      const denied = exitCode !== 0 && denialSignatures.some((signature) => stderrText.includes(signature))
      const ok = !timedOut && !aborted && !denied && exitCode === 0 && report?.ok !== false
      const sandboxFacts = { ...base.sandbox, denied }
      let error = null
      if (timedOut) error = { code: 'timeout', message: `Execution exceeded ${timeoutMs} ms and was terminated.` }
      else if (aborted) error = { code: 'aborted', message: 'The run was cancelled.' }
      else if (denied) error = { code: 'denied', message: 'The sandbox denied a file operation.' }
      else if (exitCode !== 0) {
        const message =
          typeof report?.error?.message === 'string' && report.error.message !== ''
            ? report.error.message
            : `Process exited with code ${exitCode}.`
        error = { code: 'execution_failed', message: truncate(message, 1000) }
      }

      cancelled.delete(sessionId)
      return { ...base, ok, executed: true, denied, sandbox: sandboxFacts, error }
    },

    /** @param {string} sessionId */
    resetSession(sessionId) {
      cancelled.delete(String(sessionId))
    },

    /** @param {string} sessionId */
    cancelSession(sessionId) {
      cancelled.add(String(sessionId))
      const handles = activeBySession.get(String(sessionId))
      if (!handles) return 0
      let count = 0
      for (const handle of handles) {
        try {
          handle.terminate()
          count += 1
        } catch {
          /* best effort */
        }
      }
      return count
    },

    disposeAll() {
      for (const handles of activeBySession.values()) {
        for (const handle of handles) {
          try {
            handle.terminate()
          } catch {
            /* best effort */
          }
        }
      }
      activeBySession.clear()
    },

    /** @internal test seam */
    _RUNNER_SOURCE: RUNNER_SOURCE,
  }
}
