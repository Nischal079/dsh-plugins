import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'

/** @param {string} text @returns {string} */
export function digestText(text) {
  return `sha256:${createHash('sha256').update(String(text)).digest('hex')}`
}

/**
 * Split bounded output into head and tail around an explicit omission marker.
 * The digest lets a reader verify that two reports refer to the same output.
 *
 * @param {unknown} value
 * @param {number} max
 * @param {number} [headRatio]
 * @returns {{ head: string, tail: string, omitted: number, digest: string, bytes: number, lines: number, truncated: boolean }}
 */
export function headTail(value, max = 6_000, headRatio = 0.4) {
  const text = typeof value === 'string' ? value : value === undefined || value === null ? '' : String(value)
  const budget = Number.isFinite(max) && max > 0 ? Math.floor(max) : 6_000
  const bytes = Buffer.byteLength(text, 'utf8')
  const lines = text === '' ? 0 : text.split('\n').length
  if (text.length <= budget) {
    return { head: text, tail: '', omitted: 0, digest: digestText(text), bytes, lines, truncated: false }
  }
  const marker = `\n… [${text.length - budget} characters omitted; full log in artifacts] …\n`
  const available = Math.max(0, budget - marker.length)
  const headLength = Math.floor(available * Math.min(0.8, Math.max(0.1, headRatio)))
  const tailLength = Math.max(0, available - headLength)
  return {
    head: text.slice(0, headLength),
    tail: text.slice(text.length - tailLength),
    omitted: text.length - headLength - tailLength,
    digest: digestText(text),
    bytes,
    lines,
    truncated: true,
  }
}

/**
 * Stable SHA-256 hex digest for a string.
 * @param {string} text
 * @returns {string}
 */
export function hashText(text) {
  return createHash('sha256').update(String(text)).digest('hex')
}

/**
 * Program normalisation used for duplicate-attempt detection. Whitespace only,
 * so a re-indented copy of the same program still counts as the same approach.
 * @param {string} text
 * @returns {string}
 */
export function normalizeProgram(text) {
  return String(text)
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((line) => line.replace(/[ \t]+$/u, ''))
    .join('\n')
    .trim()
}

/** @param {unknown} value @returns {value is Record<string, unknown>} */
export function isPlainObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * Shorten text to at most `max` characters, marking the cut explicitly.
 * @param {unknown} value
 * @param {number} max
 * @returns {string}
 */
export function truncate(value, max) {
  const text = typeof value === 'string' ? value : value === undefined || value === null ? '' : String(value)
  if (!Number.isFinite(max) || max <= 0) return ''
  if (text.length <= max) return text
  return `${text.slice(0, Math.max(0, max - 24))}\n… [truncated ${text.length - max + 24} chars]`
}

/**
 * Keep the final `max` characters, marking the cut explicitly.
 * @param {unknown} value
 * @param {number} max
 * @returns {string}
 */
export function tailText(value, max) {
  const text = typeof value === 'string' ? value : value === undefined || value === null ? '' : String(value)
  if (!Number.isFinite(max) || max <= 0) return ''
  if (text.length <= max) return text
  return `… [truncated ${text.length - max + 24} chars]\n${text.slice(-(Math.max(0, max - 24)))}`
}

/**
 * Write JSON through a same-directory temporary file so a crash cannot leave a
 * half-written store.
 * @param {string} file
 * @param {unknown} value
 */
export function atomicWriteJson(file, value) {
  mkdirSync(dirname(file), { recursive: true })
  const temporary = `${file}.${process.pid}.${Date.now()}.tmp`
  writeFileSync(temporary, `${JSON.stringify(value, null, 2)}\n`, 'utf8')
  renameSync(temporary, file)
}

/** @param {string} file @param {unknown} fallback @returns {any} */
export function readJsonSafe(file, fallback) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'))
  } catch {
    return fallback
  }
}

/** @param {string} file @returns {boolean} */
export function isFile(file) {
  try {
    return statSync(file).isFile()
  } catch {
    return false
  }
}

/** @param {unknown} error @returns {string} */
export function messageOf(error) {
  if (error instanceof Error) return `${error.name}: ${error.message}`
  if (typeof error === 'string') return error
  try {
    return JSON.stringify(error)
  } catch {
    return String(error)
  }
}

/**
 * Canonical JSON for value comparison (sorted object keys).
 * @param {unknown} value
 * @returns {string}
 */
export function canonicalJson(value) {
  /** @param {unknown} item @returns {unknown} */
  const sort = (item) => {
    if (Array.isArray(item)) return item.map(sort)
    if (isPlainObject(item)) {
      /** @type {Record<string, unknown>} */
      const out = {}
      for (const key of Object.keys(item).sort()) out[key] = sort(item[key])
      return out
    }
    return item
  }
  try {
    return JSON.stringify(sort(value))
  } catch {
    return String(value)
  }
}

/**
 * Cap a value's display text without losing the type for small values.
 * @param {unknown} value
 * @param {number} max
 * @returns {string}
 */
export function preview(value, max = 400) {
  if (value === undefined) return ''
  let text
  try {
    text = typeof value === 'string' ? value : JSON.stringify(value, null, 1)
  } catch {
    text = String(value)
  }
  return truncate(text, max)
}

/**
 * Read an array of strings defensively, trimming and dropping empties.
 * @param {unknown} value
 * @param {number} maxItems
 * @param {number} maxLength
 * @returns {string[]}
 */
export function stringList(value, maxItems, maxLength) {
  if (!Array.isArray(value)) return []
  const out = []
  for (const item of value) {
    if (typeof item !== 'string') continue
    const text = item.trim()
    if (text === '') continue
    out.push(truncate(text, maxLength))
    if (out.length >= maxItems) break
  }
  return out
}

/** @param {number} ms @returns {string} */
export function formatDuration(ms) {
  if (!Number.isFinite(ms) || ms < 0) return '—'
  if (ms < 1000) return `${Math.round(ms)} ms`
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)} s`
  const minutes = Math.floor(ms / 60_000)
  const seconds = Math.round((ms % 60_000) / 1000)
  return `${minutes}m ${seconds}s`
}
