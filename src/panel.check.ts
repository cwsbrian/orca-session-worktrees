import { defineCheck } from 'orca/testing'
import type { Selection, WorkerList } from './protocol'

const selection: Selection = { kind: 'terminal', workspaceId: 'test', paneKey: 'coordinator', revision: 1 }
const identity = JSON.stringify(['test', 'terminal', 'coordinator'])
const base: WorkerList = { ok: true, changed: false, identity, kind: 'agent', name: 'Coordinator', total: 0, filteredTotal: 0, filter: 'all', page: 0, counts: { all: 0, working: 0, waiting: 0, done: 0, review: 0, openPr: 0, merged: 0, failed: 0, inactive: 0 }, rows: [] }
const populated: WorkerList = { ...base, total: 3, filteredTotal: 3, counts: { ...base.counts, all: 3, working: 1, waiting: 1, done: 1, review: 1, openPr: 1, merged: 1, failed: 1 }, rows: [
  { workspaceId: 'working', available: true, name: 'Booking dates', branch: 'feature/DEMO-393-booking-date-preview',
    state: 'working', inReview: false, activity: 'Running tests',
    sessionPaneKey: 'live-session', relatedSessions: 1, sessionDetails: { model: 'gpt-6.2-sol', effort: 'high', tokens: 147815, percent: 68 },
    gitState: { files: 3, staged: 1, unstaged: 1, untracked: 1, conflicted: 0, tracking: { kind: 'tracked', ahead: 2, behind: 0 } },
    issues: [{ key: 'DEMO-393', url: 'https://example.com/ticket/DEMO-393' }], prs: [] },
  { workspaceId: 'waiting', available: true, name: 'Booking tests', branch: 'feature/DEMO-395-booking-tests',
    state: 'waiting', inReview: true, activity: 'Waiting for test input',
    sessionPaneKey: 'waiting-session', relatedSessions: 1, sessionDetails: { model: 'gpt-6.2-sol', effort: null, tokens: 32000, percent: null },
    gitState: null, issues: [],
    prs: [{ key: '#43', url: 'https://example.com/pull/43', state: 'open', checks: 'failed' }] },
  { workspaceId: 'finished', available: true, name: 'Completed change', branch: 'feature/DEMO-394',
    state: 'done', inReview: false, activity: 'Implementation complete',
    sessionPaneKey: null, relatedSessions: 0, sessionDetails: null, gitState: { files: 0, staged: 0, unstaged: 0, untracked: 0, conflicted: 0, tracking: { kind: 'no-upstream' } },
    issues: [{ key: 'DEMO-394', url: 'https://example.com/ticket/DEMO-394' }],
    prs: [{ key: '#42', url: 'https://example.com/pull/42', state: 'merged', checks: 'success' }] }
] }
const completed: WorkerList = { ...base, total: 1, filteredTotal: 1, counts: { ...base.counts, all: 1, done: 1 }, rows: [
  { ...populated.rows[0], state: 'done', activity: 'Implementation complete', issues: [],
    gitState: { files: 14, staged: 0, unstaged: 11, untracked: 3, conflicted: 0, tracking: { kind: 'no-upstream' } } }
] }
const baseWithPendingDetails: WorkerList = {
  ...populated, metadataToken: 1,
  rows: populated.rows.map(({ gitState, ...row }) => ({ ...row, metadataKey: row.workspaceId, sessionDetails: null }))
}
export default defineCheck({
  empty: { requests: { 'probe.selection': { ok: true, selection }, 'probe.scan': base } },
  populated: { requests: { 'probe.selection': { ok: true, selection }, 'probe.scan': populated } },
  completed: { requests: { 'probe.selection': { ok: true, selection }, 'probe.scan': completed } },
  pendingDetails: { requests: { 'probe.selection': { ok: true, selection }, 'probe.scan': baseWithPendingDetails,
    'probe.metadata': { ok: false, error: 'Fixture metadata temporarily unavailable.' } } },
  noAgent: { requests: { 'probe.selection': { ok: true, selection: { kind: 'none', workspaceId: 'test', revision: 1 } } } }
})
