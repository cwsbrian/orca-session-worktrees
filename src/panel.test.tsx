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
  let finishOldRequest: ((value: WorkerList) => void) | undefined
  function response(identity: string, name: string, branch: string): WorkerList {
    return { ok: true, changed: false, identity, kind: 'agent', name, total: 1, filteredTotal: 1, filter: 'all', page: 0,
      counts: { all: 1, working: 1, waiting: 0, done: 0, review: 0, openPr: 0, merged: 0, failed: 0, inactive: 0 },
      rows: [{ workspaceId: branch, available: true, name: branch, branch, state: 'working', workflowStatus: 'in-progress', dispatchStatus: 'dispatched', activity: '', sessionPaneKey: null, relatedSessions: 0, issues: [], prs: [] }] }
  }

  const host = mockHost({
    requests: {
      'probe.selection': () => ({ ok: true, selection: selected }),
      'probe.scan': ({ identity }) => {
        if (identity !== aIdentity) return response(identity, 'Coordinator B', 'B-worker')
        if (++aRequests === 1) return response(identity, 'Coordinator A', 'A-worker')
        return new Promise<WorkerList>(resolve => { finishOldRequest = resolve })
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
    await view.settled()
    await view.rerender()
    assert.equal(view.find({ text: 'A-worker' }), null)
    assert.equal(view.find({ text: 'OLD-worker' }), null)
    assert.ok(view.find({ text: 'B-worker' }))
    assert.deepEqual(view.errors, [])
  } finally {
    await view.unmount()
  }
})

test('the filter menu selects a status and preserves the full counts', async () => {
  const selection: Selection = { kind: 'terminal', workspaceId: 'shared', paneKey: 'A', revision: 1 }
  const identity = JSON.stringify(['shared', 'terminal', 'A'])
  const working = { workspaceId: 'working', available: true, name: 'Working branch', branch: 'working-branch', state: 'working', workflowStatus: 'in-progress', dispatchStatus: 'dispatched', activity: '', sessionPaneKey: 'agent', relatedSessions: 1, issues: [], prs: [] }
  const merged = { ...working, workspaceId: 'merged', name: 'Merged branch', branch: 'merged-branch', state: 'done', dispatchStatus: 'completed', sessionPaneKey: null, prs: [{ key: '#42', title: '', url: null, state: 'merged', checks: 'success' }] }
  const host = mockHost({ requests: {
    'probe.selection': { ok: true, selection },
    'probe.scan': ({ filter, page }) => {
      const rows = filter === 'merged' ? [merged] : filter === 'failed' ? [] : [working, merged]
      return { ok: true, changed: false, identity, kind: 'agent', name: 'Coordinator', filter, page, total: 2, filteredTotal: rows.length,
        counts: { all: 2, working: 1, waiting: 0, done: 1, review: 0, openPr: 0, merged: 1, failed: 0, inactive: 0 }, rows }
    }
  } })
  const view = await mount(panel, { host })
  try {
    assert.ok(view.find({ role: 'button', label: 'Open worktree' }))
    assert.ok(view.find({ role: 'button', label: 'Open code' }))
    assert.ok(view.find({ role: 'button', label: 'Open session' }))
    await view.select({ label: 'Filter worktrees' }, 'merged')
    assert.equal(view.find({ text: 'working-branch' }), null)
    assert.ok(view.find({ text: 'merged-branch' }))
    assert.ok(view.find({ label: 'Filter worktrees' })?.props.options?.some((option: { value: string; label: string }) => option.value === 'all' && option.label === 'All (2)'))
    await view.select({ label: 'Filter worktrees' }, 'failed')
    assert.ok(view.find({ type: 'EmptyState', label: 'No matching worktrees' }))
    await view.select({ label: 'Filter worktrees' }, 'all')
    assert.ok(view.find({ text: 'working-branch' }))
    assert.ok(view.find({ text: 'merged-branch' }))
  } finally { await view.unmount() }
})
