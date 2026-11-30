import test from 'node:test'
import assert from 'node:assert/strict'
import { redactText, redactValue } from '../lib/redact.js'

test('known credential shapes are redacted and counted', () => {
  const secret = 'sk-abcdefghijklmnopqrstuvwx'
  const result = redactText(`key=${secret} end`)
  assert.match(result.text, /\[REDACTED:deepseek-key\]/u)
  assert.equal(result.text.includes(secret), false)
  assert.equal(result.redactions, 1)
  assert.deepEqual(result.kinds, ['deepseek-key'])
})

test('structured results are redacted recursively before they enter context', () => {
  const secret = 'ghp_abcdefghijklmnopqrstuvwxyz0123456789'
  const result = redactValue({
    answer: { token: secret, value: 55 },
    checks: [{ name: 'x', detail: `saw ${secret}` }],
    nested: [1, { ok: true }],
  })
  assert.equal(JSON.stringify(result.value).includes(secret), false)
  assert.equal(result.value.answer.value, 55)
  assert.equal(result.value.nested[0], 1)
  assert.ok(result.redactions >= 2)
})

test('non-secret values are unchanged', () => {
  const value = { answer: 0.685, checks: [{ name: 'sum', actual: 55 }] }
  const result = redactValue(value)
  assert.deepEqual(result.value, value)
  assert.equal(result.redactions, 0)
})

test('depth is capped so a cyclic object cannot hang redaction', () => {
  const node = { value: 1 }
  node.self = node
  const result = redactValue(node)
  assert.equal(result.value.value, 1)
})
