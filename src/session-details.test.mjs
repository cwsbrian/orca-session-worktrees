import { test } from 'node:test'
import assert from 'node:assert/strict'
import { chatPaneKey } from './local.mjs'
import { createSessionDetailsReader, sessionDetails } from './session-details.mjs'

const options = {
  sessionNeverStarted: false,
  current: { model: 'test-model', effort: 'high', acceptedInputSources: { effort: 'saved' } },
  contextUsage: { current: { used: { kind: 'report', usedTokens: 2000, percentage: 2.2 } } }
}
const target = { workspaceId: 'worker-worktree', chatSessionId: 'chat', sessionPaneKey: chatPaneKey('chat') }

test('maps session options and provider-reported context without inferring an estimate', () => {
  assert.deepEqual(sessionDetails(options), { model: 'test-model', effort: 'high', tokens: 2000, percent: 2 })
  assert.deepEqual(sessionDetails({
    ...options, current: { model: 'default-model', defaulted: ['model'] },
    contextUsage: { current: { used: { kind: 'percentage', percentage: 23.8 } } }
  }), { model: null, effort: null, tokens: null, percent: 24 })
  assert.equal(sessionDetails({
    ...options, current: null, contextUsage: { current: { used: { kind: 'estimate' } } }
  }), null)
  assert.equal(sessionDetails({ ...options, sessionNeverStarted: true }), null)
})

test('checks the installed runtime and exact pane identity before reading session options', async () => {
  const calls = []
  const read = createSessionDetailsReader(async (method, params, request) => {
    calls.push({ method, params, request })
    return method === 'status.get' ? { appVersion: '1.4.314', runtimeId: 'runtime' } : options
  })
  assert.deepEqual(await read([{ ...target, sessionPaneKey: 'other-pane' }]), new Map())
  assert.deepEqual(calls, [])
  assert.deepEqual((await read([target])).get(target.workspaceId), sessionDetails(options))
  assert.deepEqual(calls.map(({ method }) => method), ['status.get', 'agentSession.options'])
  assert.deepEqual(calls[1].params, { sessionId: 'chat' })
  assert.equal(calls[1].request.runtimeId, 'runtime')
  await read([target])
  assert.deepEqual(calls.map(({ method }) => method), ['status.get', 'agentSession.options', 'status.get'])
})

test('unsupported runtimes and read failures leave worktree details usable', async () => {
  const unsupported = createSessionDetailsReader(async method => {
    assert.equal(method, 'status.get')
    return { appVersion: '1.4.315', runtimeId: 'other-version' }
  })
  assert.deepEqual(await unsupported([target]), new Map())
  const unavailable = createSessionDetailsReader(async method => {
    if (method === 'status.get') return { appVersion: '1.4.314', runtimeId: 'runtime' }
    throw new Error('Session unavailable')
  })
  assert.equal((await unavailable([target])).get(target.workspaceId), null)
})
