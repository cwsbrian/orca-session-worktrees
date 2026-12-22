import { assert, mockHost, mount, test } from 'orca/testing'
import * as panel from './panel'
import type { Selection, WorkerList } from './protocol'

test('switching coordinators clears prior rows and rejects a delayed response', async () => {
  const a: Selection = { kind: 'terminal', workspaceId: 'shared', paneKey: 'A', revision: 1 }
  const b: Selection = { kind: 'terminal', workspaceId: 'shared', paneKey: 'B', revision: 2 }
  const aIdentity = JSON.stringify(['shared', 'terminal', 'A'])
  const bIdentity = JSON.stringify(['shared', 'terminal', 'B'])
  let selected = a
  let aRequests = 0
  let aMetadataRequests = 0
  let finishOldRequest: ((value: WorkerList) => void) | undefined
  let finishOldMetadata: (() => void) | undefined
  function response(identity: string, name: string, branch: string): WorkerList {
    return { ok: true, changed: false, identity, kind: 'agent', name, total: 1, filteredTotal: 1, filter: 'all', page: 0,
      counts: { all: 1, working: 1, waiting: 0, done: 0, review: 0, openPr: 0, merged: 0, failed: 0, inactive: 0 },
      metadataToken: identity === aIdentity ? 1 : 2,
      rows: [{ workspaceId: branch, available: true, name: branch, branch, state: 'working', inReview: false, activity: '', terminalPaneKey: null, relatedSessions: 0, sessionDetails: null, metadataKey: 'same-worker', issues: [], prs: [] }] }
  }

  const host = mockHost({
    requests: {
      'probe.selection': () => ({ ok: true, selection: selected }),
      'probe.scan': ({ identity }) => {
        if (identity !== aIdentity) return response(identity, 'Coordinator B', 'B-worker')
        if (++aRequests <= 2) return response(identity, 'Coordinator A', 'A-worker')
        return new Promise<WorkerList>(resolve => { finishOldRequest = resolve })
      },
      'probe.metadata': ({ identity }) => {
        if (identity !== aIdentity || ++aMetadataRequests === 1) return { ok: true, changed: false, details: [] }
        return new Promise(resolve => { finishOldMetadata = () => resolve({ ok: true, changed: false,
          details: [{ metadataKey: 'same-worker', gitState: null, sessionDetails: { model: 'Stale model', effort: null, percent: null, tokens: null } }] }) })
      }
    }
  })
  const view = await mount(panel, { host })
  async function waitUntil(predicate: () => boolean) {
    const deadline = Date.now() + 4000
    while (!predicate()) {
      if (Date.now() > deadline) throw new Error('Expected render did not arrive')
      await new Promise(resolve => setTimeout(resolve, 25))
    }
  }

  try {
    await waitUntil(() => !!view.find({ text: 'A-worker' }))
    await waitUntil(() => !!finishOldRequest)
    selected = b
    await waitUntil(() => host.calls.some(call => call.method === 'plugin.request' && JSON.stringify(call.params).includes(JSON.stringify(bIdentity))))
    // The test renderer settles pending host requests before exposing the new tree.
    finishOldRequest!(response(aIdentity, 'Coordinator A', 'OLD-worker'))
    finishOldMetadata!()
    await view.settled()
    await view.rerender()
    assert.equal(view.find({ text: 'A-worker' }), null)
    assert.equal(view.find({ text: 'OLD-worker' }), null)
    assert.equal(view.find({ text: 'Stale model' }), null)
    assert.ok(view.find({ text: 'B-worker' }))
    assert.deepEqual(view.errors, [])
  } finally {
    await view.unmount()
  }
})

test('the panel displays session details and preserves filter counts and ambiguous rows', async () => {
  const selection: Selection = { kind: 'terminal', workspaceId: 'shared', paneKey: 'A', revision: 1 }
  const identity = JSON.stringify(['shared', 'terminal', 'A'])
  const working = { workspaceId: 'working', available: true, name: 'Working branch', branch: 'working-branch', state: 'working', inReview: false, activity: 'Running tests', terminalPaneKey: null, relatedSessions: 1, sessionDetails: { model: 'gpt-6.2-sol', effort: 'high', tokens: 147815, percent: 31 }, gitState: { files: 3, staged: 1, unstaged: 1, untracked: 1, conflicted: 0, tracking: { kind: 'tracked' as const, ahead: 2, behind: 0 } }, issues: [], prs: [{ key: '#41', url: 'https://example.com/pull/41', state: 'open', checks: null }] }
  const merged = { ...working, workspaceId: 'merged', name: 'Merged branch', branch: 'merged-branch', state: 'done', activity: 'Stale final reply', relatedSessions: 2, sessionDetails: null, gitState: { files: 0, staged: 0, unstaged: 0, untracked: 0, conflicted: 0, tracking: { kind: 'no-upstream' as const } }, prs: [{ key: '#42', url: null, state: 'merged', checks: 'success' }] }
  const waiting = { ...working, workspaceId: 'waiting', branch: 'terminal-branch', state: 'waiting', terminalPaneKey: 'terminal', sessionDetails: null, prs: [] }
  const actions: unknown[] = []
  const host = mockHost({ requests: {
    'probe.selection': { ok: true, selection },
    'probe.scan': ({ filter, page }) => {
      const byFilter = { all: [working, waiting, merged], working: [working], waiting: [waiting], merged: [merged] }
      const rows = byFilter[filter as keyof typeof byFilter] ?? []
      const result: WorkerList = { ok: true, changed: false, identity, kind: 'agent', name: 'Coordinator', filter, page, total: 3, filteredTotal: rows.length,
        counts: { all: 3, working: 1, waiting: 1, done: 1, review: 0, openPr: 1, merged: 1, failed: 0, inactive: 0 },
        rows: rows.map(({ gitState, ...row }) => ({ ...row, metadataKey: row.workspaceId, sessionDetails: null }))
      }
      return rows.length ? { ...result, metadataToken: 1 } : result
    },
    'probe.metadata': () => ({
      ok: true, changed: false, details: [working, waiting, merged].map(({ workspaceId, gitState, sessionDetails }) => ({
        metadataKey: workspaceId, gitState, sessionDetails
      }))
    }),
    'probe.openWorktree': input => { actions.push(input); return { ok: true } },
    'probe.focus': input => { actions.push(input); return { ok: true, selection, elapsedMs: 0 } }
  } })
  const view = await mount(panel, { host })
  try {
    await view.select({ label: 'Filter worktrees' }, 'working')
    assert.ok(view.find({ role: 'button', label: 'Open worktree' }))
    assert.ok(view.find({ role: 'button', label: 'Open code' }))
    assert.equal(view.find({ role: 'button', label: 'Open worker terminal' }), null)
    assert.ok(view.find({ text: 'gpt-6.2-sol (high) · 31% context' }))
    assert.ok(view.find({ text: '3 uncommitted files · Ahead 2' }))
    assert.ok(view.find({ type: 'Spinner', label: 'Working' }))
    assert.ok(view.find({ text: 'Running tests' }))
    assert.ok(view.find({ type: 'Badge', text: 'Open PR' }))
    await view.press({ label: 'Open worktree' })
    await view.select({ label: 'Filter worktrees' }, 'waiting')
    await view.press({ label: 'Open worker terminal' })
    assert.deepEqual(actions, [
      { workspaceId: 'working', identity, action: 'open' },
      { workspaceId: 'waiting', identity, paneKey: 'terminal' }
    ])
    await view.select({ label: 'Filter worktrees' }, 'merged')
    assert.equal(view.find({ text: 'working-branch' }), null)
    assert.ok(view.find({ text: 'merged-branch' }))
    assert.ok(view.find({ text: '2 worker sessions' }))
    assert.ok(view.find({ text: 'Clean' }))
    assert.ok(view.find({ type: 'Badge', text: 'Done' }))
    assert.ok(view.find({ type: 'Badge', text: 'Merged' }))
    for (const text of ['In progress', 'Last dispatch', 'Stale final reply', 'Merged branch', 'Checks passed', 'No linked ticket']) {
      assert.equal(view.find({ text }), null)
    }
    assert.ok(view.find({ label: 'Filter worktrees' })?.props.options?.some((option: { value: string; label: string }) => option.value === 'all' && option.label === 'All (3)'))
    await view.select({ label: 'Filter worktrees' }, 'failed')
    assert.ok(view.find({ type: 'EmptyState', label: 'No matching worktrees' }))
    await view.select({ label: 'Filter worktrees' }, 'all')
    assert.ok(view.find({ text: 'working-branch' }))
    assert.ok(view.find({ text: 'merged-branch' }))
  } finally { await view.unmount() }
})

test('a newer pull request state from the metadata replaces the stored one on the card', async () => {
  const selection: Selection = { kind: 'terminal', workspaceId: 'shared', paneKey: 'A', revision: 1 }
  const identity = JSON.stringify(['shared', 'terminal', 'A'])
  const pr = { key: '#41', url: 'https://example.com/pull/41', state: 'open', checks: 'failure' }
  const host = mockHost({ requests: {
    'probe.selection': { ok: true, selection },
    'probe.scan': (): WorkerList => ({ ok: true, changed: false, identity, kind: 'agent', name: 'Coordinator', filter: 'all', page: 0, total: 1, filteredTotal: 1,
      counts: { all: 1, working: 0, waiting: 0, done: 1, review: 1, openPr: 1, merged: 0, failed: 1, inactive: 0 }, metadataToken: 1,
      rows: [{ workspaceId: 'stale', available: true, name: 'Stale', branch: 'stale-branch', state: 'done', inReview: true, activity: '',
        terminalPaneKey: null, relatedSessions: 0, sessionDetails: null, gitState: null, metadataKey: 'stale', issues: [], prs: [pr] }] }),
    'probe.metadata': () => ({ ok: true, changed: false, details: [{
      metadataKey: 'stale', gitState: null, sessionDetails: null, inReview: false, prs: [{ ...pr, state: 'merged', checks: 'success' }]
    }] })
  } })
  const view = await mount(panel, { host })
  try {
    await view.settled()
    await view.rerender()
    assert.ok(view.find({ text: 'stale-branch' }))
    assert.ok(view.find({ type: 'Badge', text: 'Merged' }))
    for (const text of ['In review', 'Open PR', 'Checks failed']) assert.equal(view.find({ type: 'Badge', text }), null)
    assert.deepEqual(view.errors, [])
  } finally { await view.unmount() }
})
