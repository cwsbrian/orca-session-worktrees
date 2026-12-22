export type Selection = {
  kind: 'chat' | 'terminal' | 'none' | 'remote'
  revision: number
  workspaceId?: string
  paneKey?: string
}
type Reference = { key: string; url: string | null }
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
  /** A local Git worktree, so a linked pull request can open in the diff tab. */
  canDiff?: boolean
  sessionDetails: SessionDetails | null
  gitState?: GitState | null
  issues: Reference[]; prs: (Reference & { state: string; checks: string | null })[]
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
type WorktreeMetadata = { metadataKey: string; sessionDetails: SessionDetails | null; gitState: GitState | null }
type MetadataResult = ErrorResult | { ok: true; changed: true } | { ok: true; changed: false; details: WorktreeMetadata[] }
/** The document the diff tab opens: `<worktree>/.orca/pr-diff/PR-<number>.prdiff`. */
export type PrDiffPointer = { version: 1; workspaceId: string; pr: number; openedAt?: number }
export type PrDiffEntry = {
  path: string; oldPath: string | null; status: 'A' | 'M' | 'D' | 'R'
  additions: number | null; deletions: number | null; binary: boolean; submodule: boolean
  oldSha: string | null; newSha: string | null
}
export type PrDiffComparison = {
  pr: number; title: string; state: string; branch: string; head: string; mergeBase: string
  baseName: string; baseLabel: string; baseSource: 'pr' | 'default-branch'; notes: string[]
}
export type PrDiffSide = { kind: 'text'; text: string } | { kind: 'none' | 'unavailable' } | { kind: 'binary' | 'too-large'; size: number }
export type PrDiffFilesResult = ErrorResult | { ok: true; comparison: PrDiffComparison; files: PrDiffEntry[]; totalFiles: number }
export type PrDiffFileResult = ErrorResult | { ok: true; old: PrDiffSide; new: PrDiffSide }
declare module 'orca' {
  interface PluginRequests {
    'probe.selection': { output: SelectionResult }
    'probe.scan': { input: { identity: string; page: number; filter: WorktreeFilter }; output: ScanResult }
    'probe.metadata': { input: { identity: string; token: number }; output: MetadataResult }
    'probe.focus': { input: { workspaceId: string; paneKey: string; identity: string }; output: ErrorResult | { ok: true; selection: Selection; elapsedMs: number } }
    'probe.openPrDiff': { input: { workspaceId: string; identity: string; pr: number }; output: ErrorResult | { ok: true } }
    'probe.prDiffFiles': { input: { workspaceId: string; pr: number }; output: PrDiffFilesResult }
    'probe.prDiffFile': { input: { workspaceId: string; pr: number; oldSha: string | null; newSha: string | null }; output: PrDiffFileResult }
    'probe.openWorktree': { input: { workspaceId: string; identity: string; action: 'open' | 'code' }; output: ErrorResult | { ok: true } }
  }
}
