import { defineCheck } from 'orca/testing'
import type { Selection, WorkerList } from './protocol'

const selection: Selection = { kind: 'terminal', workspaceId: 'test', paneKey: 'coordinator', revision: 1 }
const identity = JSON.stringify(['test', 'terminal', 'coordinator'])
const base: WorkerList = { ok: true, changed: false, identity, kind: 'agent', name: 'Coordinator', total: 0, filteredTotal: 0, filter: 'all', page: 0, counts: { all: 0, working: 0, waiting: 0, done: 0, review: 0, openPr: 0, merged: 0, failed: 0, inactive: 0 }, rows: [] }
const populated: WorkerList = { ...base, total: 2, filteredTotal: 2, counts: { ...base.counts, all: 2, working: 1, done: 1, review: 1, merged: 1, inactive: 1 }, rows: [
  { workspaceId: 'working', available: true, name: 'Booking dates', branch: 'feature/FRE-393-booking-date-preview',
    state: 'working', workflowStatus: 'in-progress', dispatchStatus: 'dispatched', activity: 'Running tests',
    sessionPaneKey: 'live-session', relatedSessions: 1, issues: [{ key: 'FRE-393', title: 'Booking dates', url: 'https://example.com/ticket/FRE-393' }], prs: [] },
  { workspaceId: 'finished', available: true, name: 'Completed change', branch: 'feature/FRE-394',
    state: 'inactive', workflowStatus: 'in-review', dispatchStatus: 'completed', activity: 'Implementation complete',
    sessionPaneKey: null, relatedSessions: 0, issues: [{ key: 'FRE-394', title: '', url: 'https://example.com/ticket/FRE-394' }],
    prs: [{ key: '#42', title: 'Complete booking flow', url: 'https://example.com/pull/42', state: 'merged', checks: 'success' }] }
] }
export default defineCheck({
  empty: { requests: { 'probe.selection': { ok: true, selection }, 'probe.scan': base } },
  populated: { requests: { 'probe.selection': { ok: true, selection }, 'probe.scan': populated } },
  noAgent: { requests: { 'probe.selection': { ok: true, selection: { kind: 'none', workspaceId: 'test', revision: 1 } } } }
})
