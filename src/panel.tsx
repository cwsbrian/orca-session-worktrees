import { atom, Badge, Box, Button, IconButton, Select, Heading, Link, Spinner, EmptyState, plugin, read, Row, set, Stack, Text, type PanelContext, type Tone } from 'orca'
import type { Worktree, Selection, WorkerList, WorktreeFilter } from './protocol'

const selected = atom<Selection | null>(null)
const list = atom<WorkerList | null>(null)
const selectionError = atom('')
const listError = atom('')
const actionError = atom('')
const busy = atom(false)
const page = atom(0)
const activeFilter = atom<WorktreeFilter>('all')
let requestPage = (_page: number) => {}
let requestFilter = (_filter: WorktreeFilter) => {}

const filters: { key: WorktreeFilter; label: string }[] = [
  { key: 'all', label: 'All' },
  { key: 'working', label: 'Working' },
  { key: 'waiting', label: 'Waiting' },
  { key: 'done', label: 'Done' },
  { key: 'inactive', label: 'Inactive' },
  { key: 'review', label: 'In review' },
  { key: 'openPr', label: 'Open PR' },
  { key: 'merged', label: 'Merged' },
  { key: 'failed', label: 'Failed' }
]

function identity(selection: Selection | null) {
  return JSON.stringify([selection?.workspaceId ?? null, selection?.kind ?? null, selection?.paneKey ?? null])
}

function label(value: string): string {
  const labels: Record<string, string> = {
    waiting: 'Waiting', working: 'Working', active: 'Idle',
    done: 'Done', inactive: 'Inactive', archived: 'Archived', unavailable: 'Unavailable',
    unknown: 'Unknown', failed: 'Failed', merged: 'Merged', open: 'Open PR', closed: 'Closed'
  }
  return labels[value] || 'Unknown'
}

function statusTone(value: string): Tone {
  if (value === 'done' || value === 'merged') return 'success'
  if (['working', 'waiting', 'in-review'].includes(value)) return 'warning'
  if (value === 'failed' || value === 'unavailable') return 'danger'
  if (value === 'open') return 'accent'
  return 'neutral'
}

async function act(worktree: Worktree, action: 'open' | 'code' | 'session' | 'diff', pr = 0) {
  const currentIdentity = identity(read(selected))
  set(busy, true)
  set(actionError, '')
  try {
    const response = action === 'session' && worktree.terminalPaneKey
      ? await plugin.request('probe.focus', { workspaceId: worktree.workspaceId, paneKey: worktree.terminalPaneKey, identity: currentIdentity })
      : action === 'open' || action === 'code'
        ? await plugin.request('probe.openWorktree', { workspaceId: worktree.workspaceId, identity: currentIdentity, action })
        : action === 'diff'
          ? await plugin.request('probe.openPrDiff', { workspaceId: worktree.workspaceId, identity: currentIdentity, pr })
          : { ok: false, error: 'No matching live worker terminal.' }
    if (!response.ok && identity(read(selected)) === currentIdentity) set(actionError, response.error)
  } catch {
    if (identity(read(selected)) === currentIdentity) set(actionError, 'Could not complete the worktree action.')
  } finally {
    set(busy, false)
  }
}

export function setup(_ctx: PanelContext) {
  let stopped = false
  let currentIdentity = ''
  let generation = 0
  let selectionTimer: ReturnType<typeof setTimeout>
  let listTimer: ReturnType<typeof setTimeout>
  let metadataRequest: { version: number } | null = null

  function clearList(clearData = true) {
    generation++
    clearTimeout(listTimer)
    if (clearData) set(list, null)
    set(listError, '')
    set(actionError, '')
  }

  async function refreshMetadata(response: WorkerList, version: number) {
    if (response.metadataToken === undefined || metadataRequest?.version === version) return
    const request = { version }
    metadataRequest = request
    try {
      const result = await plugin.request('probe.metadata', { identity: response.identity, token: response.metadataToken })
      if (stopped || version !== generation || identity(read(selected)) !== response.identity || !result.ok) return
      const current = read(list)
      if (!current || current.identity !== response.identity) return
      if (result.changed) {
        if (current.metadataToken === response.metadataToken) set(list, null)
        return
      }
      const details = new Map(result.details.map(row => [row.metadataKey, row]))
      const rows = current.rows.map(row => {
        const metadata = row.metadataKey && details.get(row.metadataKey)
        return metadata ? { ...row, ...metadata } : row
      })
      set(list, { ...current, rows })
    } catch {
      // Optional details can retry on the next list refresh.
    } finally {
      if (metadataRequest === request) metadataRequest = null
    }
  }

  async function refreshList(expected: string, version: number, currentPage: number, filter: WorktreeFilter) {
    if (stopped || version !== generation) return
    try {
      const response = await plugin.request('probe.scan', { identity: expected, page: currentPage, filter })
      if (stopped || version !== generation || identity(read(selected)) !== expected) return
      if (!response.ok) {
        set(list, null)
        set(listError, response.error)
      } else if (!response.changed) {
        set(listError, '')
        if (currentPage > 0 && currentPage * 40 >= response.filteredTotal) {
          requestPage(0)
          return
        }
        const previous = read(list)
        const previousRows = new Map(previous?.identity === response.identity ? previous.rows.map(row => [row.metadataKey, row]) : [])
        const rows = response.rows.map(row => {
          const older = row.metadataKey && previousRows.get(row.metadataKey)
          return older ? { ...row, gitState: older.gitState, sessionDetails: older.sessionDetails } : row
        })
        set(list, { ...response, rows })
        void refreshMetadata(response, version)
      } else {
        // The worker observed a different selection while scanning. Hide the old data now.
        set(list, null)
      }
    } catch {
      if (stopped || version !== generation) return
      set(list, null)
      set(listError, 'Could not read delegated worktrees.')
    }
    if (!stopped && version === generation) {
      listTimer = setTimeout(() => { void refreshList(expected, version, currentPage, filter) }, 1250)
    }
  }

  requestPage = next => {
    if (stopped || !read(selected)?.paneKey || next < 0) return
    clearList(false)
    set(page, next)
    void refreshList(currentIdentity, generation, next, read(activeFilter))
  }

  requestFilter = next => {
    if (stopped || next === read(activeFilter)) return
    set(activeFilter, next)
    requestPage(0)
  }

  async function tick() {
    if (stopped) return
    try {
      const response = await plugin.request('probe.selection')
      if (stopped) return
      if (response.ok) {
        set(selectionError, '')
        const next = identity(response.selection)
        if (next !== currentIdentity) {
          clearList()
          currentIdentity = next
          set(page, 0)
          set(activeFilter, 'all')
          set(selected, response.selection)
          if (response.selection.paneKey) void refreshList(next, generation, 0, 'all')
        }
      } else {
        clearList()
        currentIdentity = ''
        set(selected, null)
        set(selectionError, response.error)
      }
    } catch {
      if (stopped) return
      clearList()
      currentIdentity = ''
      set(selected, null)
      set(selectionError, 'Could not identify the selected session.')
    }
    if (!stopped) selectionTimer = setTimeout(tick, 300)
  }
  void tick()
  return () => {
    stopped = true
    generation++
    clearTimeout(selectionTimer)
    clearTimeout(listTimer)
    requestPage = () => {}
    requestFilter = () => {}
  }
}

function sessionSummary(worktree: Worktree) {
  if (worktree.relatedSessions > 1) return worktree.relatedSessions + ' worker sessions'
  const details = worktree.sessionDetails
  if (!details) return ''
  const model = details.model ? details.model + (details.effort ? ' (' + details.effort + ')' : '') : ''
  const context = details.percent != null ? details.percent + '% context'
    : details.tokens != null ? details.tokens.toLocaleString('en-US') + ' tokens' : ''
  return [model, context].filter(Boolean).join(' · ')
}

function gitSummary(state: Worktree['gitState']) {
  if (!state) return 'Git unavailable'
  const { files, conflicted, tracking } = state
  const parts = files ? [files + (files === 1 ? ' uncommitted file' : ' uncommitted files')] : ['Clean']
  if (conflicted) parts.push(conflicted + ' conflicted')
  if (tracking.kind === 'tracked') {
    if (tracking.ahead) parts.push('Ahead ' + tracking.ahead)
    if (tracking.behind) parts.push('Behind ' + tracking.behind)
  } else if (tracking.kind === 'detached') {
    parts.push('Detached HEAD')
  }
  return parts.join(' · ')
}

function WorktreeCard({ worktree, disabled }: { worktree: Worktree; disabled: boolean }) {
  const session = sessionSummary(worktree)
  const active = worktree.state === 'working' || worktree.state === 'waiting'
  return <Box direction="column" padding="sm" gap="xs" border={active ? 'warning' : true} radius="md" background="card">
    <Box direction="row" align="center" justify="between" gap="xs">
      <Box grow shrink minWidth={0}><Text weight="semibold" truncate>{worktree.branch || worktree.name}</Text></Box>
      {worktree.available && <Box direction="row" align="center" gap="none" shrink={false}>
        <IconButton icon="folder" label="Open worktree" tooltip="Open worktree in Orca" size="xs" variant="ghost" disabled={disabled} onPress={() => act(worktree, 'open')} />
        <IconButton icon="code" label="Open code" tooltip="Open in code editor" size="xs" variant="ghost" disabled={disabled} onPress={() => act(worktree, 'code')} />
        {worktree.terminalPaneKey && <IconButton icon="terminal" label="Open worker terminal" tooltip="Open worker terminal" size="xs" variant="ghost" disabled={disabled} onPress={() => act(worktree, 'session')} />}
      </Box>}
    </Box>
    <Row gap="xs" align="center" wrap>
      {worktree.state === 'working' && <Spinner label="Working" labelHidden />}
      <Badge tone={statusTone(worktree.state)}>{label(worktree.state)}</Badge>
      {worktree.inReview && worktree.prs.length === 0 && <Badge tone="warning">In review</Badge>}
    </Row>
    {worktree.gitState !== undefined && <Text muted size="xs" truncate>{gitSummary(worktree.gitState)}</Text>}
    {session && <Text muted size="xs" truncate>{session}</Text>}
    {worktree.prs.map(pr => {
      const status = pr.state === 'open' && worktree.inReview ? 'in-review' : pr.state
      // In a local Git worktree the PR opens as a diff tab in Orca; the web page keeps its own link.
      const diffNumber = worktree.available && worktree.canDiff && /^#[1-9]\d{0,8}$/.test(pr.key) ? Number(pr.key.slice(1)) : 0
      return <Row key={pr.url || pr.key} gap="xs" align="center" wrap>
        {diffNumber ? <Link onPress={() => { if (!disabled) void act(worktree, 'diff', diffNumber) }}>PR {pr.key}</Link>
          : pr.url ? <Link href={pr.url}>PR {pr.key}</Link> : <Text size="xs">PR {pr.key}</Text>}
        {status === 'in-review' ? <Badge tone="warning">In review</Badge>
          : ['open', 'merged', 'closed'].includes(status) && <Badge tone={statusTone(status)}>{label(status)}</Badge>}
        {(pr.checks === 'failed' || pr.checks === 'failure') && <Badge tone="danger">Checks failed</Badge>}
        {diffNumber > 0 && pr.url && <Link href={pr.url}>Web</Link>}
      </Row>
    })}
    {worktree.issues.length > 0 && <Row gap="xs" align="center" wrap>
      {worktree.issues.map(issue => issue.url ? <Link key={issue.url} href={issue.url}>{issue.key}</Link>
        : <Badge key={issue.key} tone="neutral">{issue.key}</Badge>)}
    </Row>}
    {active && worktree.activity && <Text muted size="xs" truncate>{worktree.activity}</Text>}
  </Box>
}

export default function Panel() {
  const selection = read(selected)
  const data = read(list)
  const error = read(selectionError) || read(listError)
  const currentPage = read(page)
  const filter = read(activeFilter)
  const loadingFilter = !!data && (data.filter !== filter || data.page !== currentPage)
  return <Stack gap="md">
    <Stack gap="xs">
      <Heading>Session Worktrees</Heading>
      {data?.name && <Box direction="row" align="center" justify="between" gap="xs">
        <Box grow shrink minWidth={0}><Text muted truncate>{data.name}</Text></Box>
        {data.kind === 'agent' && <Box width={132} shrink={false}>
          <Select label="Filter worktrees" labelHidden value={filter}
            options={filters.map(option => ({ value: option.key, label: option.label + ' (' + data.counts[option.key] + ')' }))}
            onChange={value => { const option = filters.find(option => option.key === value); if (option) requestFilter(option.key) }} />
        </Box>}
      </Box>}
    </Stack>
    {error ? <Text tone="danger">{error}</Text> : !selection ? <Spinner label="Detecting selected session…" /> : selection.kind === 'remote' ? <EmptyState title="Remote session" description="Remote sessions are not supported." /> : !selection.paneKey || data?.kind === 'no-agent' ? <EmptyState title="No active agent selected" icon="agent" /> : !data ? <Spinner label="Loading linked worktrees…" /> : <Stack gap="sm">
      {loadingFilter ? <Spinner label="Loading filtered worktrees…" /> : data.total === 0 ? <EmptyState title="No delegated worktrees" description="Worktrees delegated by this session will appear here." icon="branch" /> : data.filteredTotal === 0 ? <EmptyState title="No matching worktrees" description="Choose another filter to see more worktrees." icon="filter" /> : data.rows.map(worktree =>
        <WorktreeCard key={worktree.workspaceId} worktree={worktree} disabled={read(busy)} />)}
      {!loadingFilter && data.filteredTotal > 40 && <Row gap="xs">
        <Button disabled={currentPage === 0} onPress={() => requestPage(currentPage - 1)}>Previous</Button>
        <Text muted size="xs">{currentPage + 1} / {Math.ceil(data.filteredTotal / 40)}</Text>
        <Button disabled={(currentPage + 1) * 40 >= data.filteredTotal} onPress={() => requestPage(currentPage + 1)}>Next</Button>
      </Row>}
      {read(actionError) && <Text tone="danger">{read(actionError)}</Text>}
    </Stack>}
  </Stack>
}
