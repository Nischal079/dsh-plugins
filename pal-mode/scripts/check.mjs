#!/usr/bin/env node
/**
 * Cross-platform syntax check for the Host and client halves.
 * Equivalent to `node --check` over index.js, client.js, and lib/*.js.
 */
import { readdirSync } from 'node:fs'
import { spawnSync } from 'node:child_process'

const files = [
  'index.js',
  'client.js',
  ...readdirSync('lib')
    .filter((name) => name.endsWith('.js'))
    .sort()
    .map((name) => `lib/${name}`),
  ...readdirSync('scripts')
    .filter((name) => name.endsWith('.mjs'))
    .sort()
    .map((name) => `scripts/${name}`),
]

for (const file of files) {
  const result = spawnSync(process.execPath, ['--check', file], { encoding: 'utf8' })
  if (result.status !== 0) {
    process.stderr.write(result.stderr || `syntax check failed: ${file}\n`)
    process.exit(1)
  }
}

console.log(`syntax: ok (${files.length} files)`)
