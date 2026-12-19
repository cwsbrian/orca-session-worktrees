export type Selection = {
  kind: 'chat' | 'terminal' | 'none' | 'remote'
  revision: number
  workspaceId?: string
  paneKey?: string
}
type Reference = { key: string; title: string; url: string | null }
export type Worktree = {
  workspaceId: string; available: boolean; name: string; branch: string; state: string
  workflowStatus: string | null; dispatchStatus: string | null; activity: string
  sessionPaneKey: string | null; relatedSessions: number
  issues: Reference[]; prs: (Reference & { state: string; checks: string | null })[]
}
type ErrorResult = { ok: false; error: string }
type SelectionResult = ErrorResult | { ok: true; selection: Selection }
export type WorktreeFilter = 'all' | 'working' | 'waiting' | 'done' | 'review' | 'openPr' | 'merged' | 'failed' | 'inactive'
export type FilterCounts = Record<WorktreeFilter, number>
export type WorkerList = {
  ok: true; changed: false; identity: string; kind: 'agent' | 'no-agent'; name: string
  rows: Worktree[]; total: number; filteredTotal: number; filter: WorktreeFilter; page: number; counts: FilterCounts
}
type ScanResult = ErrorResult | { ok: true; changed: true } | WorkerList
declare module 'orca' {
  interface PluginRequests {
    'probe.selection': { output: SelectionResult }
    'probe.scan': { input: { identity: string; page: number; filter: WorktreeFilter }; output: ScanResult }
    'probe.focus': { input: { workspaceId: string; paneKey: string; identity: string }; output: ErrorResult | { ok: true; selection: Selection; elapsedMs: number } }
    'probe.openWorktree': { input: { workspaceId: string; identity: string; action: 'open' | 'code' }; output: ErrorResult | { ok: true } }
  }
}
