import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

test('the private runtime adapter refuses mutations before opening local runtime metadata', async () => {
  const root = await mkdtemp(join(tmpdir(), 'session-worktrees-local-test-'))
  const previous = process.env.ORCA_USER_DATA_PATH
  process.env.ORCA_USER_DATA_PATH = root
  try {
    const { callLocalRuntime } = await import('./local.mjs?isolated-profile')
    for (const method of ['session.tabs.activate', 'terminal.focus', 'workspace.open']) {
      await assert.rejects(callLocalRuntime(method, {}), { message: 'Unsupported local read RPC.' })
    }
  } finally {
    if (previous === undefined) delete process.env.ORCA_USER_DATA_PATH
    else process.env.ORCA_USER_DATA_PATH = previous
    await rm(root, { recursive: true, force: true })
  }
})

const snapshot = {
  truncated: false,
  worktrees: [{
    worktreeId: 'project::worker', hostId: 'local', path: '/fixture/project', workspaceKind: 'git',
    agents: [{ paneKey: 'worker-pane', orcaSessionId: 'worker-session', parentPaneKey: 'coordinator-pane', structuredHostOwned: true }]
  }]
}

test('both verified builds use the fenced snapshot and preserve exact delegation identity', async () => {
  const { scanAgents } = await import('./local.mjs')
  for (const appVersion of ['1.4.314', '1.4.315']) {
    const methods = []
    const result = await scanAgents({
      rpc: async (method, params, request) => {
        methods.push(method)
        if (method === 'status.get') return { appVersion, runtimeId: 'fixture' }
        assert.deepEqual(params, { limit: 1000 })
        assert.equal(request.runtimeId, 'fixture')
        return snapshot
      },
      readCli: async () => assert.fail('Unexpected CLI fallback')
    })
    assert.deepEqual(methods, ['status.get', 'worktree.ps'])
    const [agent] = result.agents
    assert.equal(agent.sessionId, 'worker-session')
    assert.equal(agent.parentPaneKey, 'coordinator-pane')
    assert.equal(agent.chatOwned, true)
  }
})

test('the snapshot falls back when the version, runtime ID or reply shape is unverified', async () => {
  const { scanAgents } = await import('./local.mjs')
  const validStatus = { appVersion: '1.4.315', runtimeId: 'fixture' }
  const cases = [
    { status: { ...validStatus, appVersion: '1.4.316' }, calls: ['status.get'] },
    { status: { ...validStatus, runtimeId: 123 }, calls: ['status.get'] },
    { status: validStatus, reply: { ...snapshot, truncated: 'false' }, calls: ['status.get', 'worktree.ps'] },
    { status: validStatus, reply: { ...snapshot, worktrees: [{ ...snapshot.worktrees[0], agents: [{ paneKey: 42 }] }] }, calls: ['status.get', 'worktree.ps'] }
  ]
  for (const { status, reply, calls } of cases) {
    const observed = []
    const result = await scanAgents({
      rpc: async method => {
        observed.push(method)
        return method === 'status.get' ? status : reply
      },
      readCli: async () => { observed.push('cli'); return snapshot }
    })
    assert.deepEqual(observed, [...calls, 'cli'])
    assert.equal(result.agents[0].sessionId, 'worker-session')
  }
  await assert.rejects(scanAgents({
    rpc: async () => null,
    readCli: async () => ({ worktrees: [] })
  }), /worktree response is invalid/)
})
