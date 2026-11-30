import test from 'node:test'
import assert from 'node:assert/strict'
import { DEFAULT_CONFIG, resolveConfig } from '../lib/config.js'

test('defaults are conservative and include v2 controls', () => {
  const config = resolveConfig({})
  assert.equal(config.maxAttempts, 3)
  assert.equal(config.maxPlanRevisions, 5)
  assert.equal(config.requireVerification, true)
  assert.equal(config.answerRtol, 1e-6)
  assert.equal(config.answerAtol, 1e-9)
  assert.equal(config.requireAnswerCheck, true)
  assert.equal(config.pinVerifiedRuns, true)
  assert.equal(config.outputDetail, 'compact')
  assert.equal(config.crossVerifierMode, 'auto')
  assert.equal(config.crossVerifierEnabled, true)
  assert.deepEqual(
    Object.keys(config).sort(),
    [...Object.keys(DEFAULT_CONFIG), 'crossVerifierEnabled'].sort(),
  )
})

test('known overrides are applied and detached', () => {
  const raw = { maxAttempts: 5, answerRtol: 1e-4, crossVerifierEnabled: true, crossVerifierProvider: 'p', crossVerifierModel: 'm' }
  const config = resolveConfig(raw)
  assert.equal(config.maxAttempts, 5)
  assert.equal(config.answerRtol, 1e-4)
  assert.equal(config.crossVerifierMode, 'explicit')
  assert.equal(config.crossVerifierProvider, 'p')
  raw.maxAttempts = 1
  assert.equal(config.maxAttempts, 5)
})

test('unknown keys fail activation', () => {
  assert.throws(() => resolveConfig({ maxAttemps: 4 }), /unknown key/u)
})

test('numeric and boolean values are validated', () => {
  for (const bad of [0, 11, 2.5, '3', null]) assert.throws(() => resolveConfig({ maxAttempts: bad }), /maxAttempts/u)
  assert.throws(() => resolveConfig({ maxPlanRevisions: -1 }), /maxPlanRevisions/u)
  assert.throws(() => resolveConfig({ answerRtol: -1 }), /answerRtol/u)
  assert.throws(() => resolveConfig({ answerAtol: Number.POSITIVE_INFINITY }), /answerAtol/u)
  assert.throws(() => resolveConfig({ requireVerification: 'yes' }), /must be a boolean/u)
  assert.throws(() => resolveConfig({ outputDetail: 'verbose' }), /outputDetail/u)
  assert.throws(() => resolveConfig({ pythonPath: 'python3' }), /absolute path/u)
})

test('cross-verifier route must be complete and enabled only with a route', () => {
  assert.throws(() => resolveConfig({ crossVerifierProvider: 'p' }), /set together/u)
  assert.throws(() => resolveConfig({ crossVerifierEnabled: true }), /needs/u)
  const config = resolveConfig({ crossVerifierEnabled: true, crossVerifierProvider: 'p', crossVerifierModel: 'm' })
  assert.equal(config.crossVerifierModel, 'm')
})

test('a non-object config is rejected', () => {
  assert.throws(() => resolveConfig(null), /plain object/u)
  assert.throws(() => resolveConfig([]), /plain object/u)
})

test('cross-verifier modes normalize and validate', () => {
  assert.equal(resolveConfig({}).crossVerifierMode, 'auto')
  assert.equal(resolveConfig({ crossVerifierEnabled: false }).crossVerifierMode, 'off')
  assert.equal(resolveConfig({ crossVerifierEnabled: true, crossVerifierProvider: 'p', crossVerifierModel: 'm' }).crossVerifierMode, 'explicit')
  assert.equal(resolveConfig({ crossVerifierMode: 'off', crossVerifierEnabled: true }).crossVerifierMode, 'off')
  assert.throws(() => resolveConfig({ crossVerifierMode: 'sometimes' }), /crossVerifierMode/u)
  assert.throws(() => resolveConfig({ crossVerifierMode: 'explicit' }), /crossVerifierProvider/u)
  assert.throws(() => resolveConfig({ crossVerifierProvider: 'p' }), /set together/u)
})

test('answer-check and confidence controls are booleans', () => {
  assert.equal(resolveConfig({}).requireAnswerCheck, true)
  assert.equal(resolveConfig({}).crossVerifierRequireConfidence, true)
  assert.throws(() => resolveConfig({ requireAnswerCheck: 'yes' }), /requireAnswerCheck/u)
  assert.throws(() => resolveConfig({ crossVerifierRequireConfidence: 1 }), /crossVerifierRequireConfidence/u)
})
