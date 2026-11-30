import { isPlainObject } from './util.js'

/**
 * Defaults and the complete accepted key set. Unknown keys fail activation so a
 * typo cannot silently weaken a limit.
 */
export const DEFAULT_CONFIG = Object.freeze({
  enabled: true,
  maxAttempts: 3,
  maxPlanRevisions: 5,
  executionTimeoutMs: 120_000,
  memoryLimitMb: 2048,
  maxOutputBytes: 262_144,
  maxProgramChars: 200_000,
  maxChecks: 32,
  requireVerification: true,
  requireAnswerCheck: true,
  answerRtol: 1e-6,
  answerAtol: 1e-9,
  retentionRuns: 20,
  verifiedRunRetention: 50,
  pinVerifiedRuns: true,
  redactSecrets: true,
  outputDetail: 'compact',
  crossVerifierMode: 'auto',
  crossVerifierProvider: '',
  crossVerifierModel: '',
  crossVerifierRequireConfidence: true,
  crossVerifierTimeoutMs: 30_000,
  crossVerifierMaxTokens: 2048,
  crossVerifierMaxProgramChars: 30_000,
  pythonPath: '',
  extraGuidance: '',
  verbose: false,
})

/** Keys accepted only for backwards compatibility and normalized below. */
const LEGACY_KEYS = Object.freeze(['crossVerifierEnabled'])

const CROSS_VERIFIER_MODES = Object.freeze(['off', 'auto', 'explicit'])

const INTEGER_RANGES = Object.freeze({
  maxAttempts: [1, 10],
  maxPlanRevisions: [0, 20],
  executionTimeoutMs: [1_000, 600_000],
  memoryLimitMb: [128, 16_384],
  maxOutputBytes: [4_096, 4_194_304],
  maxProgramChars: [1_000, 500_000],
  maxChecks: [1, 64],
  retentionRuns: [1, 100],
  verifiedRunRetention: [0, 200],
  crossVerifierTimeoutMs: [1_000, 120_000],
  crossVerifierMaxTokens: [128, 32_768],
  crossVerifierMaxProgramChars: [1_000, 200_000],
})

const BOOLEAN_KEYS = Object.freeze([
  'enabled',
  'requireVerification',
  'requireAnswerCheck',
  'pinVerifiedRuns',
  'redactSecrets',
  'crossVerifierRequireConfidence',
  'verbose',
])

const STRING_KEYS = Object.freeze([
  'pythonPath',
  'extraGuidance',
  'crossVerifierProvider',
  'crossVerifierModel',
  'crossVerifierMode',
])

/**
 * @typedef {typeof DEFAULT_CONFIG & { crossVerifierEnabled: boolean }} PalConfig
 */

/**
 * Validate and detach the raw row config.
 *
 * `crossVerifierEnabled` is the v2 spelling. It is still accepted: an explicit
 * `false` means `off`, an explicit `true` means `explicit`, and its absence
 * selects the v2.1 default `auto`. Unknown keys still fail activation.
 *
 * @param {Record<string, unknown>} raw
 * @returns {PalConfig}
 */
export function resolveConfig(raw = {}) {
  if (!isPlainObject(raw)) throw new Error('PAL config must be a plain object')
  const unknown = Object.keys(raw).filter((key) => !(key in DEFAULT_CONFIG) && !LEGACY_KEYS.includes(key))
  if (unknown.length > 0) {
    throw new Error(
      `PAL config has unknown key(s) ${unknown.join(', ')} — accepted keys are ${Object.keys(DEFAULT_CONFIG).join(', ')}`,
    )
  }

  if (raw.crossVerifierEnabled !== undefined && typeof raw.crossVerifierEnabled !== 'boolean') {
    throw new Error('PAL config `crossVerifierEnabled` must be a boolean')
  }

  /** @type {Record<string, unknown>} */
  const merged = { ...DEFAULT_CONFIG }
  for (const key of Object.keys(raw)) {
    if (key in DEFAULT_CONFIG && raw[key] !== undefined) merged[key] = raw[key]
  }

  for (const key of BOOLEAN_KEYS) {
    if (typeof merged[key] !== 'boolean') throw new Error(`PAL config \`${key}\` must be a boolean`)
  }

  for (const [key, [min, max]] of Object.entries(INTEGER_RANGES)) {
    const value = merged[key]
    if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
      throw new Error(`PAL config \`${key}\` must be an integer from ${min} to ${max}`)
    }
  }

  for (const key of ['answerRtol', 'answerAtol']) {
    const value = merged[key]
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1e6) {
      throw new Error(`PAL config \`${key}\` must be a finite number from 0 to 1e6`)
    }
  }

  for (const key of STRING_KEYS) {
    if (typeof merged[key] !== 'string') throw new Error(`PAL config \`${key}\` must be a string`)
  }

  if (merged.outputDetail !== 'compact' && merged.outputDetail !== 'full') {
    throw new Error('PAL config `outputDetail` must be "compact" or "full"')
  }

  const pythonPath = String(merged.pythonPath).trim()
  if (pythonPath !== '' && !pythonPath.startsWith('/')) {
    throw new Error('PAL config `pythonPath` must be an absolute path or an empty string')
  }
  if (String(merged.extraGuidance).length > 4_000) {
    throw new Error('PAL config `extraGuidance` must be at most 4000 characters')
  }

  let mode = String(merged.crossVerifierMode).trim()
  if (!CROSS_VERIFIER_MODES.includes(mode)) {
    throw new Error(`PAL config \`crossVerifierMode\` must be one of ${CROSS_VERIFIER_MODES.join(', ')}`)
  }
  // Back-compat: the legacy boolean only wins when the new key is absent.
  if (raw.crossVerifierMode === undefined && raw.crossVerifierEnabled !== undefined) {
    mode = raw.crossVerifierEnabled ? 'explicit' : 'off'
  }

  const crossVerifierProvider = String(merged.crossVerifierProvider).trim()
  const crossVerifierModel = String(merged.crossVerifierModel).trim()
  if ((crossVerifierProvider === '') !== (crossVerifierModel === '')) {
    throw new Error('PAL config `crossVerifierProvider` and `crossVerifierModel` must be set together')
  }
  if (mode === 'explicit' && crossVerifierProvider === '') {
    throw new Error('PAL config `crossVerifierMode: "explicit"` needs `crossVerifierProvider` and `crossVerifierModel`')
  }

  return Object.freeze({
    ...merged,
    pythonPath,
    extraGuidance: String(merged.extraGuidance).trim(),
    crossVerifierMode: mode,
    crossVerifierEnabled: mode !== 'off',
    crossVerifierProvider,
    crossVerifierModel,
  })
}
