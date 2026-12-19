import { test } from 'node:test'
import assert from 'node:assert/strict'
import { registerPanelHandlers } from './worker.mjs'
import { selectionIdentity } from './worker-list.mjs'

const coordinator = { workspaceId: 'shared', kind: 'terminal', paneKey: 'A' }
const request = { identity: selectionIdentity(coordinator) }
const worktree = { workspaceId: 'worker', workspaceName: 'Worker', branch: 'implementation', path: '/fixture', kind: 'git', hostId: 'local' }
const chat = { workspaceId: worktree.workspaceId, paneKey: 'worker-chat', parentPaneKey: 'A', kind: 'chat', chatOwned: true, sessionId: 'chat', state: 'working' }
const snapshot = { agents: [coordinator, chat], worktrees: [worktree] }
const history = [{ workspaceId: worktree.workspaceId, paneKey: chat.paneKey, dispatchStatus: 'dispatched' }]
const git = { files: 2 }
const session = { model: 'fixture-model', percent: 27 }

function fixture(overrides = {}) {
  const handlers = new Map()
  registerPanelHandlers({ panels: { handle: (name, handler) => handlers.set(name, handler) } }, {
    selection: async () => coordinator,
    scan: async () => snapshot,
    readHistory: async () => history,
    readGitState: async () => new Map(),
    readSessionDetails: async () => new Map(),
    ...overrides
  })
  return (name, input) => handlers.get('probe.' + name)(input)
}

test('base cards and counts arrive before independently requested metadata', async () => {
  const calls = []
  const ask = fixture({
    readGitState: async targets => {
      calls.push('git')
      assert.equal(targets[0].gitPath, worktree.path)
      return new Map([[worktree.path, git]])
    },
    readSessionDetails: async targets => {
      calls.push('session')
      assert.equal(targets[0].chatSessionId, chat.sessionId)
      return new Map([[worktree.workspaceId, session]])
    }
  })
  const base = await ask('scan', request)
  assert.deepEqual(calls, [])
  assert.equal(base.counts.working, 1)
  assert.equal(base.rows[0].gitState, undefined)
  assert.equal('path' in base.rows[0], false)
  assert.equal('chatSessionId' in base.rows[0], false)
  const metadataRequest = { ...request, token: base.metadataToken }
  const result = await ask('metadata', metadataRequest)
  assert.deepEqual(calls.sort(), ['git', 'session'])
  assert.deepEqual(result.details, [{ metadataKey: base.rows[0].metadataKey, gitState: git, sessionDetails: session }])
  assert.equal((await ask('metadata', metadataRequest)).ok, false)
})

test('refresh reads fresh PR state while previous metadata is pending and rejects it on selection change', async () => {
  let current = coordinator
  let state = 'open'
  let release
  const pending = new Promise(resolve => { release = resolve })
  const ask = fixture({
    selection: async () => current,
    scan: async () => ({ ...snapshot, worktrees: [{ ...worktree, linkedPR: { number: 3, state } }] }),
    readGitState: () => pending
  })
  const first = await ask('scan', request)
  assert.equal(first.counts.openPr, 1)
  const oldRequest = { ...request, token: first.metadataToken }
  assert.equal((await ask('metadata', { ...oldRequest, identity: 'wrong' })).ok, false)
  const oldMetadata = ask('metadata', oldRequest)
  state = 'merged'
  const refreshed = await ask('scan', request)
  assert.equal(refreshed.counts.openPr, 0)
  assert.equal(refreshed.counts.merged, 1)
  assert.equal(refreshed.rows[0].metadataKey, first.rows[0].metadataKey)
  current = { ...coordinator, paneKey: 'B' }
  release(new Map([[worktree.path, git]]))
  assert.deepEqual(await oldMetadata, { ok: true, changed: true })
  assert.deepEqual(await ask('scan', request), { ok: true, changed: true })
})
