import test from 'node:test'
import assert from 'node:assert/strict'
import { resolveConfig } from '../lib/config.js'
import { createCrossVerifier } from '../lib/cross-verify.js'

function config(overrides = {}) {
  return resolveConfig({
    crossVerifierEnabled: true,
    crossVerifierProvider: 'provider-b',
    crossVerifierModel: 'model-b',
    ...overrides,
  })
}

function fakeLlm(reply) {
  return {
    async prepareCall(callConfig, signal) {
      assert.equal(callConfig.provider, 'provider-b')
      assert.equal(callConfig.model, 'model-b')
      assert.ok(signal === undefined || signal instanceof AbortSignal)
      return {
        config: callConfig,
        stream(options) {
          assert.equal(options.system.length > 0, true)
          assert.equal(options.messages.length, 1)
          return (async function* () {
            yield { type: 'text-delta', text: reply }
            yield { type: 'finish', reason: { kind: 'stop' } }
          })()
        },
      }
    },
  }
}

function request() {
  return {
    sessionId: 's1',
    plan: { question: 'q', observable: 'o', units: 'u', algorithm: 'a', verificationProperties: [{ name: 'p', kind: 'equals' }] },
    program: 'print(1)',
    verificationProgram: 'print(2)',
    primary: { stdout: '1' },
    verifier: { result: { answer: 1 } },
    checks: [{ name: 'p', passed: true }],
    answer: 1,
  }
}

test('an agreeing distinct model returns agrees', async () => {
  const llm = fakeLlm('{"agrees":true,"confidence":"high","concerns":[],"possible_misinterpretations":[],"suggested_checks":[]}')
  const verifier = createCrossVerifier({ ctx: { get: (name) => (name === 'llm' ? llm : undefined) }, config: config() })
  const result = await verifier.audit(request())
  assert.equal(result.status, 'agrees')
  assert.deepEqual(result.model, { provider: 'provider-b', model: 'model-b' })
})

test('a distinct model that disagrees is returned as disagrees', async () => {
  const llm = fakeLlm('{"agrees":false,"confidence":"medium","concerns":["wrong unit"],"possible_misinterpretations":["read cm as m"]}')
  const verifier = createCrossVerifier({ ctx: { get: (name) => (name === 'llm' ? llm : undefined) }, config: config() })
  const result = await verifier.audit(request())
  assert.equal(result.status, 'disagrees')
  assert.equal(result.reason, 'wrong unit')
  assert.deepEqual(result.concerns, ['wrong unit'])
})

test('unreadable output and provider failures degrade to failed, never agree', async () => {
  const llm = fakeLlm('not json')
  const verifier = createCrossVerifier({ ctx: { get: (name) => (name === 'llm' ? llm : undefined) }, config: config() })
  assert.equal((await verifier.audit(request())).status, 'failed')

  const broken = {
    async prepareCall() {
      throw new Error('provider down')
    },
  }
  const failed = createCrossVerifier({ ctx: { get: (name) => (name === 'llm' ? broken : undefined) }, config: config() })
  assert.equal((await failed.audit(request())).status, 'failed')
})

test('a missing llm service is unavailable, not agreement', async () => {
  const verifier = createCrossVerifier({ ctx: { get: () => undefined }, config: config() })
  assert.equal((await verifier.audit(request())).status, 'unavailable')
})

test('the session route is not used as its own independent auditor', async () => {
  const llm = fakeLlm('{"agrees":true}')
  const agents = { get: () => ({ session: { requestHeader: () => ({ config: { provider: 'provider-b', model: 'model-b' } }) } }) }
  const verifier = createCrossVerifier({
    ctx: { get: (name) => (name === 'llm' ? llm : name === 'agents' ? agents : undefined) },
    config: config(),
  })
  const result = await verifier.audit(request())
  assert.equal(result.status, 'same-model-skipped')
})

test('programs above the audit limit are skipped rather than sent', async () => {
  const verifier = createCrossVerifier({
    ctx: { get: (name) => (name === 'llm' ? fakeLlm('{}') : undefined) },
    config: config({ crossVerifierMaxProgramChars: 1000 }),
  })
  const result = await verifier.audit({ ...request(), program: 'x'.repeat(1001) })
  assert.equal(result.status, 'skipped')
})

test('auto mode discovers a distinct route from the model catalogue', async () => {
  const llm = fakeLlm('{"agrees":true,"confidence":"high"}')
  llm.listProviders = () => [{ id: 'provider-b', models: [{ id: 'model-b', default: true }] }]
  const verifier = createCrossVerifier({
    ctx: { get: (name) => (name === 'llm' ? llm : undefined) },
    config: resolveConfig({ crossVerifierMode: 'auto' }),
  })
  const result = await verifier.audit(request())
  assert.equal(result.status, 'agrees')
  assert.deepEqual(result.model, { provider: 'provider-b', model: 'model-b' })
  assert.equal(verifier.status().available, true)
})

test('auto mode with no discoverable route is unavailable, not agreement', async () => {
  const verifier = createCrossVerifier({
    ctx: { get: (name) => (name === 'llm' ? { async prepareCall() { throw new Error('must not call') } } : undefined) },
    config: resolveConfig({ crossVerifierMode: 'auto' }),
  })
  const result = await verifier.audit(request())
  assert.equal(result.status, 'unavailable')
  assert.match(result.reason, /distinct audit route/u)
  assert.equal(verifier.status().available, false)
})

test('auto mode skips a route that matches the session model', async () => {
  const llm = fakeLlm('{"agrees":true,"confidence":"high"}')
  llm.listProviders = () => [{ id: 'provider-b', models: [{ id: 'model-b' }] }]
  const agent = { session: { requestHeader: () => ({ config: { provider: 'provider-b', model: 'model-b' } }) } }
  const verifier = createCrossVerifier({
    ctx: {
      get: (name) => {
        if (name === 'llm') return llm
        if (name === 'agents') return { get: () => agent }
        return undefined
      },
    },
    config: resolveConfig({ crossVerifierMode: 'auto' }),
  })
  const result = await verifier.audit(request())
  assert.equal(result.status, 'unavailable')
  assert.match(result.reason, /session route/u)
})

test('a missing confidence is treated as low', async () => {
  const llm = fakeLlm('{"agrees":true}')
  const verifier = createCrossVerifier({ ctx: { get: (name) => (name === 'llm' ? llm : undefined) }, config: config() })
  const result = await verifier.audit(request())
  assert.equal(result.status, 'agrees')
  assert.equal(result.confidence, 'low')
})
