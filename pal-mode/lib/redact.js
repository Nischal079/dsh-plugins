import { isPlainObject } from './util.js'

/**
 * High-confidence secret redaction for model-facing output and persisted logs.
 * It deliberately avoids broad "token-like" heuristics that would corrupt
 * scientific output; only well-known credential shapes and private keys.
 */

const RULES = [
  {
    label: 'private-key',
    pattern: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/gu,
  },
  { label: 'aws-access-key', pattern: /\b(?:AKIA|ASIA|ABIA|ACCA)[0-9A-Z]{16}\b/gu },
  { label: 'github-token', pattern: /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})\b/gu },
  { label: 'slack-token', pattern: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/gu },
  { label: 'deepseek-key', pattern: /\bsk-[A-Za-z0-9_-]{20,}\b/gu },
  { label: 'google-key', pattern: /\bAIza[0-9A-Za-z_-]{35}\b/gu },
  { label: 'bearer-token', pattern: /\bBearer\s+[A-Za-z0-9._~+/-]{20,}=*/gu },
  { label: 'openai-key', pattern: /\bsk-proj-[A-Za-z0-9_-]{20,}\b/gu },
]

/**
 * @param {unknown} value
 * @returns {{ text: string, redactions: number, kinds: string[] }}
 */
export function redactText(value) {
  let text = typeof value === 'string' ? value : value === undefined || value === null ? '' : String(value)
  let redactions = 0
  const kinds = new Set()
  for (const rule of RULES) {
    text = text.replace(rule.pattern, () => {
      redactions += 1
      kinds.add(rule.label)
      return `[REDACTED:${rule.label}]`
    })
  }
  return { text, redactions, kinds: [...kinds].sort() }
}

const MAX_DEPTH = 8

/**
 * Recursively redact string leaves of a JSON value. Used for PAL_RESULT, the
 * runner report, and the cross-model audit prompt so a program cannot launder a
 * secret through structured output.
 *
 * @param {unknown} value
 * @param {number} [depth]
 * @returns {{ value: unknown, redactions: number, kinds: string[] }}
 */
export function redactValue(value, depth = 0) {
  if (depth > MAX_DEPTH) {
    return { value: '[TRUNCATED:max-depth]', redactions: 0, kinds: [] }
  }
  if (typeof value === 'string') {
    const result = redactText(value)
    return { value: result.text, redactions: result.redactions, kinds: result.kinds }
  }
  if (Array.isArray(value)) {
    let redactions = 0
    const kinds = new Set()
    const next = value.map((item) => {
      const result = redactValue(item, depth + 1)
      redactions += result.redactions
      for (const kind of result.kinds) kinds.add(kind)
      return result.value
    })
    return { value: next, redactions, kinds: [...kinds].sort() }
  }
  if (isPlainObject(value)) {
    let redactions = 0
    const kinds = new Set()
    const next = {}
    for (const [key, item] of Object.entries(value)) {
      const keyResult = redactText(key)
      redactions += keyResult.redactions
      for (const kind of keyResult.kinds) kinds.add(kind)
      const result = redactValue(item, depth + 1)
      redactions += result.redactions
      for (const kind of result.kinds) kinds.add(kind)
      next[keyResult.text] = result.value
    }
    return { value: next, redactions, kinds: [...kinds].sort() }
  }
  return { value, redactions: 0, kinds: [] }
}
