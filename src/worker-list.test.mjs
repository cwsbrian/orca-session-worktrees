import { test } from 'node:test'
import assert from 'node:assert/strict'
import { selectDelegatedWorktrees, selectionIdentity, filterWorktrees, applyPullRequestState } from './worker-list.mjs'

const selected = { kind: 'terminal', workspaceId: 'shared', paneKey: 'A' }
const agent = (paneKey, workspaceId, parentPaneKey = null) => ({
  paneKey, workspaceId, workspaceName: workspaceId, parentPaneKey, title: paneKey, state: 'done',
  kind: 'terminal', live: true, address: 'term_' + paneKey
})
const worktree = (workspaceId, extra = {}) => ({ workspaceId, workspaceName: workspaceId, branch: workspaceId, path: '/' + workspaceId, state: 'inactive', ...extra })
const snapshot = { truncated: false, agents: [
  agent('A', 'shared'), agent('B', 'shared'), { ...agent('A-worker', 'current', 'A'), state: 'working' },
  agent('A-second', 'current', 'A'), agent('B-worker', 'other', 'B'), agent('nested', 'descendant', 'A-worker'), agent('unrelated', 'shared')
], worktrees: [
  worktree('shared'), worktree('current', { state: 'working' }), worktree('other'), worktree('descendant'),
  worktree('finished', { kind: 'git', hostId: 'local', workflowStatus: 'in-review', linkedPR: { number: 31, state: 'open', title: 'Add feature', url: 'https://example.com/pull/31', checksStatus: 'success' },
    linkedItems: [{ type: 'pr', provider: 'github', number: 31, url: 'https://example.com/pull/31' }, { type: 'issue', provider: 'jira', identifier: 'DEMO-393', url: 'https://example.com/browse/DEMO-393' }] })
] }
const history = [
  { workspaceId: 'current', paneKey: 'A-worker', dispatchStatus: 'dispatched' },
  { workspaceId: 'finished', paneKey: 'closed-retry', dispatchStatus: 'completed' },
  { workspaceId: 'finished', paneKey: 'closed', dispatchStatus: 'completed' }
]

test('show one worktree per exact delegation, including after the worker session ends', () => {
  const a = selectDelegatedWorktrees(selected, snapshot, history)
  assert.deepEqual(a.worktrees.map(worker => worker.workspaceId), ['current', 'finished'])
  const finished = a.worktrees.find(w => w.workspaceId === 'finished')
  assert.equal(finished.terminalPaneKey, null)
  assert.equal(finished.gitPath, '/finished')
  assert.equal(finished.state, 'done')
  assert.equal(finished.inReview, true)
  assert.deepEqual(finished.prs.map(pr => [pr.key, pr.state, pr.checks]), [['#31', 'open', 'success']])
  assert.equal(finished.issues[0].key, 'DEMO-393')
  const refreshed = { ...snapshot, worktrees: snapshot.worktrees.map(w => w.workspaceId === 'finished' ? { ...w, linkedPR: { ...w.linkedPR, state: 'merged' } } : w) }
  const merged = selectDelegatedWorktrees(selected, refreshed, history).worktrees.find(w => w.workspaceId === 'finished')
  assert.equal(merged.prs[0].state, 'merged')
  assert.equal(merged.inReview, false)
  assert.equal(a.worktrees[0].terminalPaneKey, 'A-worker')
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

test('session details require one related Chat even when only one session is active', () => {
  const chat = { ...agent('chat-pane', 'current', 'A'), kind: 'chat', chatOwned: true, sessionId: 'chat', state: 'working' }
  const terminal = agent('terminal-pane', 'current', 'A')
  const coordinator = agent('A', 'shared')
  const single = selectDelegatedWorktrees(selected, { ...snapshot, agents: [coordinator, chat] })
  assert.equal(single.worktrees[0].chatSessionId, 'chat')
  assert.equal(single.worktrees[0].chatPaneKey, 'chat-pane')
  assert.equal(single.worktrees[0].terminalPaneKey, null)
  const multiple = selectDelegatedWorktrees(selected, { ...snapshot, agents: [coordinator, chat, terminal] })
  assert.equal(multiple.worktrees[0].relatedSessions, 2)
  assert.equal(multiple.worktrees[0].chatSessionId, null)
  assert.equal(multiple.worktrees[0].terminalPaneKey, null)
  const ambiguous = selectDelegatedWorktrees(selected, {
    ...snapshot, agents: [coordinator, chat, { ...chat, sessionId: 'different-chat', state: 'done' }]
  })
  assert.equal(ambiguous.worktrees[0].relatedSessions, 2)
  assert.equal(ambiguous.worktrees[0].chatSessionId, null)
  assert.equal(ambiguous.worktrees[0].terminalPaneKey, null)
})

test('completion takes precedence over board progress, and current worker activity takes precedence over old completion', () => {
  const coordinator = agent('A', 'shared')
  const completed = { ...agent('closed', 'current', 'A'), activity: 'Old final reply' }
  const workspace = worktree('current', { state: 'working', workflowStatus: 'in-progress' })
  const project = { ...snapshot, worktrees: [workspace] }
  const dispatch = [{ workspaceId: 'current', paneKey: 'closed', dispatchStatus: 'completed' }]
  const done = selectDelegatedWorktrees(selected, { ...project, agents: [coordinator, completed] })
  assert.equal(done.worktrees[0].state, 'done')
  assert.equal(done.worktrees[0].activity, '')
  const closed = selectDelegatedWorktrees(selected, { ...project, agents: [coordinator] }, dispatch)
  assert.equal(closed.worktrees[0].state, 'done')

  for (const [observed, shown] of [['working', 'working'], ['permission', 'waiting']]) {
    const active = { ...agent('active', 'current', 'A'), state: observed, activity: 'Current tool' }
    const list = selectDelegatedWorktrees(selected, { ...project, agents: [coordinator, completed, active] }, dispatch)
    assert.equal(list.worktrees[0].state, shown)
    assert.equal(list.worktrees[0].activity, 'Current tool')
    assert.equal(filterWorktrees(list.worktrees, shown).rows.length, 1)
    assert.equal(filterWorktrees(list.worktrees, 'done').rows.length, 0)
  }
})

test('the newest dispatch outcome overrides an older completion', () => {
  const project = { ...snapshot, agents: [agent('A', 'shared')] }
  const rows = selectDelegatedWorktrees(selected, project, [
    { workspaceId: 'current', dispatchStatus: 'failed' },
    { workspaceId: 'current', dispatchStatus: 'completed' }
  ]).worktrees
  assert.equal(rows[0].state, 'failed')
  assert.equal(filterWorktrees(rows, 'failed').rows.length, 1)
  assert.equal(filterWorktrees(rows, 'done').rows.length, 0)
})

test('filters use shared lifecycle statuses and retain meaningful PR overlaps', () => {
  const worktrees = [
    { workspaceId: 'running', state: 'working', prs: [] },
    { workspaceId: 'waiting', state: 'waiting', prs: [] },
    { workspaceId: 'finished', state: 'done', prs: [{ state: 'merged' }, { state: 'merged' }] },
    { workspaceId: 'review', state: 'done', inReview: true, prs: [{ state: 'open', checks: 'failure' }] },
    { workspaceId: 'inactive', state: 'inactive', prs: [] }
  ]
  const result = filterWorktrees(worktrees, 'merged')
  assert.deepEqual(result.counts, { all: 5, working: 1, waiting: 1, done: 2, review: 1, openPr: 1, merged: 1, failed: 1, inactive: 1 })
  assert.deepEqual(result.rows.map(row => row.workspaceId), ['finished'])
  assert.deepEqual(filterWorktrees(worktrees, 'done').rows.map(row => row.workspaceId), ['finished', 'review'])
  assert.deepEqual(filterWorktrees(worktrees, 'review').rows.map(row => row.workspaceId), ['review'])
  assert.deepEqual(filterWorktrees(worktrees, 'failed').rows.map(row => row.workspaceId), ['review'])
  assert.equal(filterWorktrees(worktrees, 'working').rows[0].workspaceId, 'running')
  assert.deepEqual(filterWorktrees([], 'failed').rows, [])
})

test('a newer GitHub answer replaces only the linked pull request Orca has not settled', () => {
  const linkedPR = { number: 31, state: 'open', url: 'https://github.com/example/repo/pull/31', checksStatus: 'failure' }
  const linkedItems = [{ type: 'pr', provider: 'github', number: 30, state: 'open' }, { type: 'pr', provider: 'github', number: 31 }]
  const project = state => ({ ...snapshot, worktrees: [worktree('finished', { workflowStatus: 'in-review', linkedPR: { ...linkedPR, state }, linkedItems })] })
  const asked = []
  const fresh = key => { asked.push(key); return { state: 'merged', checks: 'success' } }
  const select = (state, lookup) => selectDelegatedWorktrees(selected, project(state), history, lookup).worktrees.find(w => w.workspaceId === 'finished')

  const stored = select('open')
  assert.deepEqual(stored.prs.map(pr => [pr.key, pr.state, pr.checks]), [['#30', 'open', null], ['#31', 'open', 'failure']])
  assert.equal(stored.prTarget.key, 'github.com/example/repo#31')
  const row = select('open', fresh)
  assert.deepEqual(asked, ['github.com/example/repo#31'])
  assert.deepEqual(row.prs.map(pr => [pr.key, pr.state, pr.checks]), [['#30', 'open', null], ['#31', 'merged', 'success']])
  assert.equal(row.prs[1].url, linkedPR.url)
  assert.equal(row.inReview, true)
  assert.equal(applyPullRequestState(stored, { state: 'closed', checks: 'neutral' }).prs[1].state, 'closed')
  assert.equal(applyPullRequestState(stored, null), stored)

  asked.length = 0
  const settled = select('closed', fresh)
  assert.deepEqual(asked, [])
  assert.equal(settled.prTarget, null)
  assert.deepEqual(settled.prs[1], { key: '#31', url: linkedPR.url, state: 'closed', checks: 'failure' })
})
