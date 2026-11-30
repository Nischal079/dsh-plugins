import { spawnSync } from 'node:child_process'
import { existsSync, readdirSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { messageOf } from './util.js'

/**
 * Modules reported by the capability probe. The list is deliberately broad:
 * the model should never have to guess whether a library exists, and a
 * preflight import failure is free but still costs a round trip.
 */
const PROBE_MODULES = Object.freeze([
  ['numpy', 'numpy'],
  ['scipy', 'scipy'],
  ['pandas', 'pandas'],
  ['sympy', 'sympy'],
  ['networkx', 'networkx'],
  ['z3', 'z3-solver'],
  ['ortools', 'ortools'],
  ['matplotlib', 'matplotlib'],
  ['seaborn', 'seaborn'],
  ['sklearn', 'scikit-learn'],
  ['statsmodels', 'statsmodels'],
  ['numba', 'numba'],
  ['mpmath', 'mpmath'],
  ['cvxpy', 'cvxpy'],
  ['pulp', 'pulp'],
  ['gmpy2', 'gmpy2'],
  ['tqdm', 'tqdm'],
  ['requests', 'requests'],
  ['bs4', 'beautifulsoup4'],
  ['lxml', 'lxml'],
  ['pyarrow', 'pyarrow'],
  ['duckdb', 'duckdb'],
  ['pytest', 'pytest'],
  ['hypothesis', 'hypothesis'],
  ['numexpr', 'numexpr'],
  ['bottleneck', 'bottleneck'],
  ['xarray', 'xarray'],
  ['uncertainties', 'uncertainties'],
])

const PROBE_SCRIPT = `
import json, sys, importlib.util
if sys.version_info[0] < 3:
    raise SystemExit("PAL requires Python 3")
modules = ${JSON.stringify(PROBE_MODULES)}
stdlib_names = set(getattr(sys, "stdlib_module_names", ()))
catalog = {}
for module, distribution in modules:
    entry = {"available": False, "version": "", "stdlib": module in stdlib_names}
    try:
        if importlib.util.find_spec(module) is not None:
            entry["available"] = True
            try:
                import importlib.metadata as metadata
                entry["version"] = metadata.version(distribution)
            except Exception:
                entry["version"] = "unknown"
    except Exception:
        pass
    catalog[module] = entry
print(json.dumps({"version": sys.version.split()[0], "executable": sys.executable, "catalog": catalog}))
`.trim()

/**
 * Candidate bundled interpreters under `$DSH_HOME/dsh-runtimes/*`.
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {string[]}
 */
export function bundledPythonCandidates(env = process.env) {
  const home = typeof env?.DSH_HOME === 'string' && env.DSH_HOME.trim() !== '' ? env.DSH_HOME : join(homedir(), '.dsh')
  const root = join(home, 'dsh-runtimes')
  let entries = []
  try {
    entries = readdirSync(root, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort()
  } catch {
    return []
  }
  /** @type {string[]} */
  const candidates = []
  for (const name of entries) {
    for (const relative of ['dependencies/python/bin/python3', 'dependencies/python/bin/python.exe', 'dependencies/python/python.exe']) {
      const candidate = join(root, name, relative)
      if (existsSync(candidate)) candidates.push(candidate)
    }
  }
  return candidates
}

/**
 * Probe one interpreter in isolation. `find_spec` reports availability without
 * importing the libraries, so this stays cheap for NumPy/SciPy-scale packages.
 *
 * @param {string} executable
 * @param {{ timeoutMs?: number, env?: NodeJS.ProcessEnv }} [options]
 * @returns {{ ok: true, path: string, version: string, libraries: Record<string, string>, catalog: { name: string, available: boolean, version: string, stdlib: boolean }[] } | { ok: false, reason: string }}
 */
export function probePython(executable, options = {}) {
  const result = spawnSync(executable, ['-I', '-c', PROBE_SCRIPT], {
    encoding: 'utf8',
    timeout: options.timeoutMs ?? 10_000,
    maxBuffer: 1024 * 1024,
    windowsHide: true,
    env: options.env ?? {
      PATH: '/usr/bin:/bin:/usr/sbin:/sbin:/usr/local/bin:/opt/homebrew/bin',
      HOME: tmpdir(),
      LANG: 'en_US.UTF-8',
      LC_ALL: 'en_US.UTF-8',
    },
  })
  if (result.error) return { ok: false, reason: messageOf(result.error) }
  if (result.status !== 0) {
    return { ok: false, reason: `exit ${result.status}: ${(result.stderr || '').trim().slice(0, 400)}` }
  }
  const line = String(result.stdout || '')
    .trim()
    .split('\n')
    .filter(Boolean)
    .pop()
  try {
    const parsed = JSON.parse(line ?? '')
    if (typeof parsed?.version !== 'string' || !parsed.version.startsWith('3.')) {
      return { ok: false, reason: 'interpreter did not report a Python 3 version' }
    }
    /** @type {Record<string, string>} */
    const libraries = {}
    /** @type {{ name: string, available: boolean, version: string, stdlib: boolean }[]} */
    const catalog = []
    if (parsed.catalog && typeof parsed.catalog === 'object') {
      for (const [name, entry] of Object.entries(parsed.catalog)) {
        if (typeof name !== 'string' || !entry || typeof entry !== 'object') continue
        const available = entry.available === true
        const version = typeof entry.version === 'string' ? entry.version : ''
        const stdlib = entry.stdlib === true
        catalog.push({ name, available, version, stdlib })
        if (available) libraries[name] = version
      }
    } else if (parsed.libraries && typeof parsed.libraries === 'object') {
      // v2 probe shape: an available-only map. Kept for injected probes.
      for (const [name, version] of Object.entries(parsed.libraries)) {
        if (typeof name !== 'string' || typeof version !== 'string') continue
        catalog.push({ name, available: true, version, stdlib: false })
        libraries[name] = version
      }
    }
    catalog.sort((a, b) => a.name.localeCompare(b.name))
    return { ok: true, path: String(parsed.executable || executable), version: parsed.version, libraries, catalog }
  } catch {
    return { ok: false, reason: `unreadable probe output: ${String(result.stdout || '').slice(0, 200)}` }
  }
}

/**
 * Cached interpreter resolution and capability facts.
 *
 * Order: explicit config path, bundled runtime interpreters, then `python3` from
 * the subprocess provider's execution world. A failure is cached too, so a
 * status poll does not respawn a broken probe repeatedly.
 *
 * @param {{
 *   config: { pythonPath: string },
 *   ctx?: any,
 *   log?: { info?: (message: string) => void, warn?: (message: string) => void },
 *   discover?: (env: NodeJS.ProcessEnv) => string[],
 *   probe?: typeof probePython,
 *   env?: NodeJS.ProcessEnv,
 * }} options
 */
export function createRuntime(options) {
  const config = options.config
  const ctx = options.ctx
  const log = options.log
  const env = options.env ?? process.env
  const discover = options.discover ?? bundledPythonCandidates
  const probe = options.probe ?? probePython
  /** @type {null | { ok: boolean, path?: string, version?: string, libraries?: Record<string, string>, source?: string, reason?: string, checkedAt: number }} */
  let cached = null
  /** @type {Promise<any> | null} */
  let pending = null

  async function resolveOnce() {
    /** @type {{ path: string, source: string }[]} */
    const candidates = []
    if (config.pythonPath !== '') candidates.push({ path: config.pythonPath, source: 'config' })
    for (const candidate of discover(env)) candidates.push({ path: candidate, source: 'dsh-runtimes' })

    // A configured or bundled interpreter that exists but fails its probe should
    // still fall back to the provider's PATH lookup.
    {
      try {
        const resolved = await ctx?.get?.('subprocess')?.resolveExecutable?.('python3', env)
        if (typeof resolved === 'string' && resolved !== '') candidates.push({ path: resolved, source: 'PATH' })
      } catch (error) {
        log?.warn?.(`could not resolve python3 from PATH: ${messageOf(error)}`)
      }
    }

    /** @type {string[]} */
    const reasons = []
    for (const candidate of candidates) {
      if (!candidate.path.includes('/') && !candidate.path.includes('\\')) {
        // A bare name was accepted directly (test injection); probe it anyway.
        const probed = probe(candidate.path)
        if (probed.ok) {
          return { ...probed, source: candidate.source, checkedAt: Date.now() }
        }
        reasons.push(`${candidate.path}: ${probed.reason}`)
        continue
      }
      if (!existsSync(candidate.path)) {
        reasons.push(`${candidate.path}: not found`)
        continue
      }
      const probed = probe(candidate.path)
      if (probed.ok) {
        return { ...probed, source: candidate.source, checkedAt: Date.now() }
      }
      reasons.push(`${candidate.path}: ${probed.reason}`)
    }

    return {
      ok: false,
      reason:
        reasons.length > 0
          ? `No usable Python 3 interpreter found (${reasons.join('; ')})`
          : 'No Python 3 interpreter found. Set `pythonPath` in the PAL bundle config or install the DSH Python runtime.',
      checkedAt: Date.now(),
    }
  }

  return {
    /**
     * Resolve the interpreter, caching the outcome.
     * @param {{ force?: boolean }} [request]
     */
    async resolve(request = {}) {
      if (request.force) {
        cached = null
        pending = null
      }
      if (cached !== null) return cached
      if (pending !== null) return pending
      pending = resolveOnce()
        .then((result) => {
          cached = result
          if (result.ok) log?.info?.(`using Python ${result.version} at ${result.path} (${result.source})`)
          else log?.warn?.(result.reason)
          return result
        })
        .catch((error) => {
          cached = { ok: false, reason: messageOf(error), checkedAt: Date.now() }
          return cached
        })
        .finally(() => {
          pending = null
        })
      return pending
    },

    /** @returns {any | null} */
    peek() {
      return cached
    },

    /** Client-facing capability block. */
    capability() {
      if (cached === null) return { status: 'unknown', path: null, version: null, libraries: [], catalog: [], reason: '' }
      if (!cached.ok) {
        return {
          status: 'unavailable',
          path: null,
          version: null,
          libraries: [],
          catalog: [],
          reason: cached.reason ?? 'unavailable',
        }
      }
      const catalog =
        Array.isArray(cached.catalog) && cached.catalog.length > 0
          ? cached.catalog.map((item) => ({ ...item }))
          : Object.entries(cached.libraries ?? {}).map(([name, version]) => ({
              name,
              available: true,
              version,
              stdlib: false,
            }))
      return {
        status: 'ok',
        path: cached.path ?? null,
        version: cached.version ?? null,
        libraries: Object.keys(cached.libraries ?? {}).sort(),
        catalog,
        reason: '',
      }
    },
  }
}
