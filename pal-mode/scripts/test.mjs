#!/usr/bin/env node
/**
 * Cross-platform test entry point.
 *
 * Passes explicit files to `node --test` so the command works on Windows and on
 * Node versions that do not expand a directory argument, and does not depend on
 * shell globbing.
 */
import { readdirSync } from 'node:fs'
import { spawnSync } from 'node:child_process'

const files = readdirSync('test')
  .filter((name) => name.endsWith('.test.mjs'))
  .sort()
  .map((name) => `test/${name}`)

if (files.length === 0) {
  console.error('no test files found under test/')
  process.exit(1)
}

const result = spawnSync(process.execPath, ['--test', ...files], { stdio: 'inherit' })
process.exit(result.status ?? 1)
