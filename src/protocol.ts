export type Selection = {
  kind: 'chat' | 'terminal' | 'none' | 'remote'
  revision: number
  workspaceId?: string
  paneKey?: string
}
type Reference = { key: string; url: string | null }
type PullRequest = Reference & { state: string; checks: string | null }
type SessionDetails = { model: string | null; effort: string | null; tokens: number | null; percent: number | null }
type GitState = {
  files: number; staged: number; unstaged: number; untracked: number; conflicted: number
  tracking: { kind: 'tracked'; ahead: number; behind: number } | { kind: 'no-upstream' | 'detached' | 'unknown' }
}
export type Worktree = {
  workspaceId: string; available: boolean; name: string; branch: string; state: string
  inReview: boolean; activity: string
  terminalPaneKey: string | null; relatedSessions: number
  metadataKey?: string
  sessionDetails: SessionDetails | null
  gitState?: GitState | null
  issues: Reference[]; prs: PullRequest[]
}
type ErrorResult = { ok: false; error: string }
type SelectionResult = ErrorResult | { ok: true; selection: Selection }
export type WorktreeFilter = 'all' | 'working' | 'waiting' | 'done' | 'review' | 'openPr' | 'merged' | 'failed' | 'inactive'
export type FilterCounts = Record<WorktreeFilter, number>
export type WorkerList = {
  ok: true; changed: false; identity: string; kind: 'agent' | 'no-agent'; name: string
  rows: Worktree[]; total: number; filteredTotal: number; filter: WorktreeFilter; page: number; counts: FilterCounts
  metadataToken?: number
}
type ScanResult = ErrorResult | { ok: true; changed: true } | WorkerList
// prs and inReview are present only when GitHub gave a newer answer than Orca's stored one.
type WorktreeMetadata = {
  metadataKey: string; sessionDetails: SessionDetails | null; gitState: GitState | null
  prs?: PullRequest[]; inReview?: boolean
}
type MetadataResult = ErrorResult | { ok: true; changed: true } | { ok: true; changed: false; details: WorktreeMetadata[] }
declare module 'orca' {
  interface PluginRequests {
    'probe.selection': { output: SelectionResult }
    'probe.scan': { input: { identity: string; page: number; filter: WorktreeFilter }; output: ScanResult }
    'probe.metadata': { input: { identity: string; token: number }; output: MetadataResult }
    'probe.focus': { input: { workspaceId: string; paneKey: string; identity: string }; output: ErrorResult | { ok: true; selection: Selection; elapsedMs: number } }
    'probe.openWorktree': { input: { workspaceId: string; identity: string; action: 'open' | 'code' }; output: ErrorResult | { ok: true } }
  }
}
