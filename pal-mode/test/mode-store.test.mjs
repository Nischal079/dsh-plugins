import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createModeStore } from '../lib/mode-store.js'

function makeRoot(t) {
  const root = mkdtempSync(join(tmpdir(), 'pal-mode-test-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  return root
}

test('unknown sessions default to off', (t) => {
  const root = makeRoot(t)
  const store = createModeStore({ file: join(root, 'modes.json') })
  assert.equal(store.get('session-a'), 'off')
  assert.equal(store.isOn('session-a'), false)
})

test('set on persists and a fresh store reads it back', (t) => {
  const root = makeRoot(t)
  const file = join(root, 'modes.json')
  const store = createModeStore({ file })
  assert.deepEqual(store.set('session-a', 'on'), { ok: true, mode: 'on', changed: true })
  assert.equal(store.get('session-a'), 'on')
  const stored = JSON.parse(readFileSync(file, 'utf8'))
  assert.equal(stored.version, 1)
  assert.equal(stored.modes['session-a'], 'on')

  const reopened = createModeStore({ file })
  assert.equal(reopened.get('session-a'), 'on')
})

test('set off removes the entry and repeats are no-ops', (t) => {
  const root = makeRoot(t)
  const file = join(root, 'modes.json')
  const store = createModeStore({ file })
  store.set('session-a', 'on')
  assert.deepEqual(store.set('session-a', 'off'), { ok: true, mode: 'off', changed: true })
  assert.equal(store.get('session-a'), 'off')
  assert.deepEqual(store.set('session-a', 'off'), { ok: true, mode: 'off', changed: false })
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')).modes, {})
})

test('the tracked-session cap evicts the oldest entry', (t) => {
  const root = makeRoot(t)
  const store = createModeStore({ file: join(root, 'modes.json'), maxSessions: 2 })
  store.set('a', 'on')
  store.set('b', 'on')
  store.set('c', 'on')
  assert.equal(store.get('a'), 'off')
  assert.equal(store.get('b'), 'on')
  assert.equal(store.get('c'), 'on')
})

test('a corrupted file is treated as empty rather than crashing', (t) => {
  const root = makeRoot(t)
  const file = join(root, 'modes.json')
  writeFileSync(file, '{not json', 'utf8')
  const store = createModeStore({ file })
  assert.equal(store.get('a'), 'off')
})

test('a failed persist leaves the live mode unchanged', (t) => {
  const root = makeRoot(t)
  mkdirSync(join(root, 'blocker'))
  writeFileSync(join(root, 'blocker', 'file'), 'x')
  // The modes file's parent is a regular file, so mkdir/write must fail.
  const store = createModeStore({ file: join(root, 'blocker', 'file', 'modes.json') })
  const result = store.set('a', 'on')
  assert.equal(result.ok, false)
  assert.equal(store.get('a'), 'off')
})

test('invalid ids and modes are rejected', (t) => {
  const root = makeRoot(t)
  const store = createModeStore({ file: join(root, 'modes.json') })
  assert.equal(store.set('', 'on').ok, false)
  assert.equal(store.set('a', 'maybe').ok, false)
  assert.equal(store.get(''), 'off')
})
