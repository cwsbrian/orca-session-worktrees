import { test } from 'node:test'
import assert from 'node:assert/strict'
import { selectDelegatedWorktrees, selectionIdentity, filterWorktrees } from './worker-list.mjs'

const selected = { kind: 'terminal', workspaceId: 'shared', paneKey: 'A' }
const agent = (paneKey, workspaceId, parentPaneKey = null) => ({
  paneKey, workspaceId, workspaceName: workspaceId, parentPaneKey, title: paneKey, state: 'done'
})
const worktree = (workspaceId, extra = {}) => ({ workspaceId, workspaceName: workspaceId, branch: workspaceId, path: '/' + workspaceId, state: 'inactive', ...extra })
const snapshot = { truncated: false, agents: [
  agent('A', 'shared'), agent('B', 'shared'), agent('A-worker', 'current', 'A'),
  agent('A-second', 'current', 'A'), agent('B-worker', 'other', 'B'), agent('nested', 'descendant', 'A-worker'), agent('unrelated', 'shared')
], worktrees: [
  worktree('shared'), worktree('current', { state: 'working' }), worktree('other'), worktree('descendant'),
  worktree('finished', { workflowStatus: 'in-review', linkedPR: { number: 31, state: 'open', title: 'Add feature', url: 'https://example.com/pull/31', checksStatus: 'success' },
    linkedItems: [{ type: 'pr', provider: 'github', number: 31, url: 'https://example.com/pull/31' }, { type: 'issue', provider: 'jira', identifier: 'FRE-393', url: 'https://example.com/browse/FRE-393' }] })
] }
const history = [
  { workspaceId: 'finished', paneKey: 'closed', dispatchStatus: 'completed', createdAt: 1 },
  { workspaceId: 'finished', paneKey: 'closed-retry', dispatchStatus: 'completed', createdAt: 2 },
  { workspaceId: 'current', paneKey: 'A-worker', dispatchStatus: 'dispatched', createdAt: 3 }
]

test('show one worktree per exact delegation, including after the worker session ends', () => {
  const a = selectDelegatedWorktrees(selected, snapshot, history)
  assert.deepEqual(a.worktrees.map(worker => worker.workspaceId), ['current', 'finished'])
  const finished = a.worktrees.find(w => w.workspaceId === 'finished')
  assert.equal(finished.sessionPaneKey, null)
  assert.equal(finished.dispatchStatus, 'completed')
  assert.equal(finished.workflowStatus, 'in-review')
  assert.deepEqual(finished.prs.map(pr => [pr.key, pr.state, pr.checks]), [['#31', 'open', 'success']])
  assert.equal(finished.issues[0].key, 'FRE-393')
  const refreshed = { ...snapshot, worktrees: snapshot.worktrees.map(w => w.workspaceId === 'finished' ? { ...w, linkedPR: { ...w.linkedPR, state: 'merged' } } : w) }
  assert.equal(selectDelegatedWorktrees(selected, refreshed, history).worktrees.find(w => w.workspaceId === 'finished').prs[0].state, 'merged')
  assert.equal(a.worktrees[0].sessionPaneKey, null)
  const b = selectDelegatedWorktrees({ ...selected, paneKey: 'B' }, snapshot)
  assert.deepEqual(b.worktrees.map(worker => worker.workspaceId), ['other'])
  assert.notEqual(selectionIdentity(selected), selectionIdentity({ ...selected, paneKey: 'B' }))
})

test('a previously delegated worktree missing from the current snapshot remains unavailable', () => {
  const a = selectDelegatedWorktrees(selected, snapshot, [{ workspaceId: 'missing', dispatchStatus: 'completed', createdAt: 1 }])
  assert.equal(a.worktrees.find(w => w.workspaceId === 'missing').available, false)
})

test('a selected agent without delegations has an empty list, a shell has no agent', () => {
  assert.equal(selectDelegatedWorktrees({ ...selected, paneKey: 'unrelated' }, snapshot).kind, 'agent')
  assert.equal(selectDelegatedWorktrees({ ...selected, paneKey: 'unrelated' }, snapshot).total, 0)
  assert.equal(selectDelegatedWorktrees({ ...selected, paneKey: 'shell' }, snapshot).kind, 'no-agent')
})

test('incomplete snapshots and ambiguous identities fail explicitly', () => {
  assert.throws(() => selectDelegatedWorktrees(selected, { ...snapshot, truncated: true }))
  assert.throws(() => selectDelegatedWorktrees(selected, { ...snapshot, agents: [...snapshot.agents, agent('A', 'shared')] }))
})

test('filters count all worktrees once per matching status, including completed historical and merged worktrees', () => {
  const worktrees = [
    { workspaceId: 'running', state: 'working', dispatchStatus: 'completed', prs: [] },
    { workspaceId: 'waiting', state: 'permission', prs: [] },
    { workspaceId: 'finished', state: 'inactive', workflowStatus: 'in-review', dispatchStatus: 'completed', prs: [{ state: 'merged' }, { state: 'merged' }] },
    { workspaceId: 'failed', state: 'inactive', dispatchStatus: 'failed', prs: [{ state: 'open', checks: 'failure' }] }
  ]
  const result = filterWorktrees(worktrees, 'merged')
  assert.deepEqual(result.counts, { all: 4, working: 1, waiting: 1, done: 1, review: 1, openPr: 1, merged: 1, failed: 1, inactive: 2 })
  assert.deepEqual(result.rows.map(row => row.workspaceId), ['finished'])
  assert.deepEqual(filterWorktrees(worktrees, 'done').rows.map(row => row.workspaceId), ['finished'])
  assert.equal(filterWorktrees(worktrees, 'working').rows[0].workspaceId, 'running')
  assert.deepEqual(filterWorktrees([], 'failed').rows, [])
})
