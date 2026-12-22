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

function fixture(overrides = {}, call = async () => { throw new Error('Unexpected host call') }) {
  const handlers = new Map()
  registerPanelHandlers({ panels: { handle: (name, handler) => handlers.set(name, handler) }, host: { call } }, {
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
  assert.equal('chatPaneKey' in base.rows[0], false)
  assert.equal(base.rows[0].terminalPaneKey, null)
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

test('a native Chat worktree opens through the Host API without a direct session action', async () => {
  const calls = []
  const ask = fixture({}, async (...args) => {
    calls.push(args)
    return { opened: true }
  })
  const target = { ...request, workspaceId: worktree.workspaceId }
  assert.deepEqual(await ask('focus', { ...target, paneKey: chat.paneKey }), { ok: false, error: 'The worker terminal is unavailable or ambiguous.' })
  assert.deepEqual(calls, [])
  assert.deepEqual(await ask('openWorktree', { ...target, action: 'open' }), { ok: true })
  assert.deepEqual(calls, [['workspace.open', { workspaceId: worktree.workspaceId }]])
})

test('only a current, live, unambiguous delegated terminal can be focused', async () => {
  const terminal = { ...chat, kind: 'terminal', paneKey: 'worker-terminal', address: 'term_fixture', live: true }
  let currentSelection = coordinator
  let agents = [coordinator, terminal]
  const observed = { workspaceId: worktree.workspaceId, kind: 'terminal', paneKey: terminal.paneKey }
  const calls = []
  const ask = fixture({
    selection: async () => currentSelection,
    scan: async () => ({ ...snapshot, agents })
  }, async (...args) => {
    calls.push(args)
    currentSelection = observed
    return { focused: true }
  })
  const target = { ...request, workspaceId: worktree.workspaceId, paneKey: terminal.paneKey }
  assert.equal((await ask('focus', { ...target, paneKey: 'other-pane' })).ok, false)
  assert.equal((await ask('focus', { ...target, identity: 'stale-selection' })).ok, false)
  agents = [coordinator, { ...terminal, live: false }]
  assert.equal((await ask('focus', target)).ok, false)
  agents = [coordinator, terminal, { ...terminal }]
  assert.equal((await ask('focus', target)).ok, false)
  assert.deepEqual(calls, [])
  agents = [coordinator, terminal]
  const result = await ask('focus', target)
  assert.equal(result.ok, true)
  assert.deepEqual(result.selection, observed)
  assert.deepEqual(calls, [['terminal.focus', { terminalId: terminal.address }]])
})

test('a linked pull request opens as a diff tab in its own worktree and nowhere else', async () => {
  const calls = []
  const linked = { ...worktree, linkedPR: { number: 7, state: 'open', url: 'https://example.com/pull/7' } }
  const ask = fixture({
    scan: async () => ({ ...snapshot, worktrees: [linked, { ...linked, workspaceId: 'folder', kind: 'folder' }] }),
    readHistory: async () => [...history, { workspaceId: 'folder', paneKey: 'other', dispatchStatus: 'completed' }],
    prDiff: { writePointer: async (path, pointer) => { calls.push(['writePointer', path, { ...pointer, openedAt: typeof pointer.openedAt }]); return '.orca/pr-diff/PR-7.prdiff' } }
  }, async (...args) => {
    calls.push(args)
    return { opened: true }
  })
  const target = { ...request, workspaceId: worktree.workspaceId }
  assert.deepEqual(await ask('openPrDiff', { ...target, pr: 8 }), { ok: false, error: 'The pull request is not linked to this worktree.' })
  assert.deepEqual(await ask('openPrDiff', { ...target, pr: '7' }), { ok: false, error: 'The pull request number is invalid.' })
  assert.deepEqual(await ask('openPrDiff', { ...target, workspaceId: 'folder', pr: 7 }), { ok: false, error: 'The pull request diff needs a local Git worktree.' })
  assert.deepEqual(await ask('openPrDiff', { ...target, identity: 'stale-selection', pr: 7 }), { ok: false, error: 'The selected session has changed.' })
  assert.deepEqual(calls, [])
  assert.deepEqual(await ask('openPrDiff', { ...target, pr: 7 }), { ok: true })
  assert.deepEqual(calls, [
    ['writePointer', worktree.path, { version: 1, workspaceId: worktree.workspaceId, pr: 7, openedAt: 'number' }],
    ['editor.open', { workspaceId: worktree.workspaceId, path: '.orca/pr-diff/PR-7.prdiff' }],
    ['workspace.open', { workspaceId: worktree.workspaceId }]
  ])
  const page = await ask('scan', request)
  assert.deepEqual(page.rows.map(row => [row.workspaceId, row.canDiff]), [['worker', true], ['folder', false]])
})

test('the diff tab reads only a worktree and pull request that Orca itself links', async () => {
  const reads = []
  let scans = 0
  const comparison = { pr: 7, mergeBase: 'base', head: 'head', notes: [] }
  const ask = fixture({
    scan: async () => {
      scans++
      return { ...snapshot, worktrees: [
        { ...worktree, linkedPR: { number: 7 }, linkedItems: [{ type: 'pr', number: 9 }, { type: 'issue', number: 11 }] },
        { ...worktree, workspaceId: 'remote', hostId: 'ssh:host', linkedPR: { number: 7 }, linkedItems: [] }
      ] }
    },
    prDiff: {
      files: async (path, pr) => { reads.push(['files', path, pr]); return { comparison, files: [{ path: 'a.txt' }], totalFiles: 1 } },
      file: async (path, versions) => { reads.push(['file', path, versions]); return { old: { kind: 'none' }, new: { kind: 'text', text: 'new\n' } } }
    }
  })
  const target = { workspaceId: worktree.workspaceId, pr: 7 }
  assert.deepEqual(await ask('prDiffFiles', target), { ok: true, comparison, files: [{ path: 'a.txt' }], totalFiles: 1 })
  assert.deepEqual(await ask('prDiffFile', { ...target, pr: 9, oldSha: null, newSha: 'b' }), { ok: true, old: { kind: 'none' }, new: { kind: 'text', text: 'new\n' } })
  assert.equal(scans, 1)
  assert.deepEqual(reads, [['files', worktree.path, 7], ['file', worktree.path, { oldSha: null, newSha: 'b' }]])
  assert.deepEqual(await ask('prDiffFiles', { ...target, pr: 11 }), { ok: false, error: 'PR #11 is not linked to this worktree.' })
  assert.deepEqual(await ask('prDiffFile', { ...target, pr: 0, oldSha: null, newSha: 'b' }), { ok: false, error: 'The pull request number is invalid.' })
  for (const workspaceId of ['remote', 'missing', '/etc', '']) {
    assert.equal((await ask('prDiffFiles', { workspaceId, pr: 7 })).ok, false)
  }
  assert.equal(reads.length, 2)
})

test('a diff answer that would exceed the Orca response limit is refused', async () => {
  const ask = fixture({
    scan: async () => ({ ...snapshot, worktrees: [{ ...worktree, linkedPR: { number: 7 }, linkedItems: [] }] }),
    prDiff: { file: async () => ({ old: { kind: 'text', text: 'x'.repeat(1048576) }, new: { kind: 'none' } }) }
  })
  assert.deepEqual(await ask('prDiffFile', { workspaceId: worktree.workspaceId, pr: 7, oldSha: 'a', newSha: null }), { ok: false, error: 'The file exceeds the Orca response limit.' })
})
