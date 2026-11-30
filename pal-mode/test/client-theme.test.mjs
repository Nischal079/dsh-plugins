import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

// The exact alias tokens the live theme exposes (Theme.listTokens). A token
// that is not on this list falls through to its fallback, which previously
// produced white text on a white panel in the dark theme.
const KNOWN_TOKENS = new Set([
  '--dsw-alias-bg-base',
  '--dsw-alias-bg-layer-1',
  '--dsw-alias-bg-layer-2',
  '--dsw-alias-bg-overlay',
  '--dsw-alias-border-l1',
  '--dsw-alias-border-l2',
  '--dsw-alias-brand-primary',
  '--dsw-alias-label-primary',
  '--dsw-alias-label-secondary',
  '--dsw-alias-state-error-primary',
  '--dsw-alias-state-idle-primary',
  '--dsw-alias-state-success-primary',
  '--dsw-alias-state-warn-primary',
  '--dsw-specific-sidebar-fill',
])

const source = readFileSync(new URL('../client.js', import.meta.url), 'utf8')

test('every theme token used by the client exists in the live alias table', () => {
  const used = new Set([...source.matchAll(/--dsw-alias-[a-z0-9-]+/gu)].map((match) => match[0]))
  assert.ok(used.size > 0)
  for (const token of used) {
    assert.ok(KNOWN_TOKENS.has(token), `unknown theme token ${token}; use an alias token or a Canvas/CanvasText fallback`)
  }
})

test('the inspector panel paints with theme-aware background and text', () => {
  assert.match(source, /\.pal-panel\{[^}]*background:var\(--dsw-alias-bg-overlay,Canvas\)/u)
  assert.match(source, /\.pal-panel\{[^}]*color:var\(--dsw-alias-label-primary,CanvasText\)/u)
  assert.match(source, /\.pal-pre\{[^}]*background:var\(--dsw-alias-bg-base,Canvas\)/u)
  assert.doesNotMatch(source, /var\(--dsw-alias-(?:bg-elevated|border-subtle|label-tertiary|bg-hover)/u)
})

test('the inspector trigger is labelled Runs and opens the stored reports', () => {
  assert.match(source, /runs: 'Runs'/u)
  assert.match(source, /runs: '记录'/u)
  assert.match(source, /className: 'pal-more-label'[\s\S]{0,80}?t\('runs'\)/u)
  assert.match(source, /plan !== null \|\| runs\.length > 0/u)
})
