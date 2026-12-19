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

function label(value: string | null): string {
  const labels: Record<string, string> = {
    permission: 'Needs input', waiting: 'Waiting', working: 'Working', active: 'Active',
    done: 'Done', inactive: 'Inactive', archived: 'Archived', unavailable: 'Unavailable',
    unknown: 'Unknown', 'in-progress': 'In progress', 'in-review': 'In review',
    completed: 'Completed', dispatched: 'Dispatched', failed: 'Failed',
    merged: 'Merged', open: 'Open', closed: 'Closed',
    success: 'Passed', failure: 'Failed', neutral: 'Neutral', pending: 'Pending'
  }
  return value ? labels[value] || value.replace(/-/g, ' ') : 'Unknown'
}

function statusTone(value: string | null): Tone {
  if (['done', 'completed', 'merged', 'success'].includes(value || '')) return 'success'
  if (['working', 'permission', 'waiting', 'blocked', 'in-review', 'pending'].includes(value || '')) return 'warning'
  if (['failed', 'failure', 'unavailable', 'error'].includes(value || '')) return 'danger'
  if (['active', 'open', 'dispatched'].includes(value || '')) return 'accent'
  return 'neutral'
}

async function act(worktree: Worktree, action: 'open' | 'code' | 'session') {
  const currentIdentity = identity(read(selected))
  set(busy, true)
  set(actionError, '')
  try {
    const response = action === 'session' && worktree.sessionPaneKey
      ? await plugin.request('probe.focus', { workspaceId: worktree.workspaceId, paneKey: worktree.sessionPaneKey, identity: currentIdentity })
      : action === 'open' || action === 'code'
        ? await plugin.request('probe.openWorktree', { workspaceId: worktree.workspaceId, identity: currentIdentity, action })
        : { ok: false, error: 'No matching live session.' }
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

  function clearList(clearData = true) {
    generation++
    clearTimeout(listTimer)
    if (clearData) set(list, null)
    set(listError, '')
    set(actionError, '')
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
        set(list, response)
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
      {loadingFilter ? <Spinner label="Loading filtered worktrees…" /> : data.total === 0 ? <EmptyState title="No delegated worktrees" description="Worktrees delegated by this session will appear here." icon="branch" /> : data.filteredTotal === 0 ? <EmptyState title="No matching worktrees" description="Choose another filter to see more worktrees." icon="filter" /> : data.rows.map(worktree => <Box key={worktree.workspaceId} direction="column" padding="sm" gap="sm" border={['working', 'permission', 'waiting'].includes(worktree.state) ? 'warning' : true} radius="md" background="card">
        <Stack gap="xs">
          <Box direction="row" align="center" justify="between" gap="xs">
            <Box grow shrink minWidth={0} direction="column" gap="xs">
              <Text weight="semibold" truncate>{worktree.branch || worktree.name}</Text>
              {worktree.name !== worktree.branch && worktree.branch && <Text muted size="xs" truncate>{worktree.name}</Text>}
            </Box>
            {worktree.available && <Box direction="row" align="center" gap="none" shrink={false}>
              <IconButton icon="folder" label="Open worktree" tooltip="Open worktree in Orca" size="xs" variant="ghost" disabled={read(busy)} onPress={() => act(worktree, 'open')} />
              <IconButton icon="code" label="Open code" tooltip="Open in code editor" size="xs" variant="ghost" disabled={read(busy)} onPress={() => act(worktree, 'code')} />
              {worktree.sessionPaneKey && <IconButton icon="terminal" label="Open session" tooltip="Open worker session" size="xs" variant="ghost" disabled={read(busy)} onPress={() => act(worktree, 'session')} />}
            </Box>}
          </Box>
          <Row gap="xs" align="center" wrap>
            {worktree.state === 'working' && <Spinner label="Working" labelHidden />}
            <Badge tone={statusTone(worktree.state)}>{label(worktree.state)}</Badge>
            {worktree.workflowStatus && <Badge tone={statusTone(worktree.workflowStatus)}>{label(worktree.workflowStatus)}</Badge>}
          </Row>
          {worktree.dispatchStatus && <Text size="xs" muted>Last dispatch: <Text tone={statusTone(worktree.dispatchStatus)}>{label(worktree.dispatchStatus)}</Text></Text>}
        </Stack>
        <Stack gap="xs">
          {worktree.prs.length ? worktree.prs.map(pr => <Stack key={pr.url || pr.key} gap="xs">
            <Row gap="xs" align="center" wrap>
              {pr.url ? <Link href={pr.url}>PR {pr.key}</Link> : <Text size="xs">PR {pr.key}</Text>}
              <Badge tone={statusTone(pr.state)}>{label(pr.state)}</Badge>
              {pr.checks && <Badge tone={statusTone(pr.checks)}>Checks {label(pr.checks).toLowerCase()}</Badge>}
            </Row>
            {pr.title && <Text muted size="xs" truncate>{pr.title}</Text>}
          </Stack>) : <Text muted size="xs">No linked PR{worktree.issues.length === 0 ? ' · No linked ticket' : ''}</Text>}
          {worktree.issues.length ? worktree.issues.map(issue => <Row key={issue.url || issue.key} gap="xs" align="center" wrap>
            {issue.url ? <Link href={issue.url}>{issue.key}</Link> : <Badge tone="neutral">{issue.key}</Badge>}
            {issue.title && <Text muted size="xs" truncate>{issue.title}</Text>}
          </Row>) : worktree.prs.length > 0 && <Text muted size="xs">No linked ticket</Text>}
          {worktree.activity && <Text muted size="xs" truncate>{worktree.activity}</Text>}
        </Stack>
      </Box>)}
      {!loadingFilter && data.filteredTotal > 40 && <Row gap="xs">
        <Button disabled={currentPage === 0} onPress={() => requestPage(currentPage - 1)}>Previous</Button>
        <Text muted size="xs">{currentPage + 1} / {Math.ceil(data.filteredTotal / 40)}</Text>
        <Button disabled={(currentPage + 1) * 40 >= data.filteredTotal} onPress={() => requestPage(currentPage + 1)}>Next</Button>
      </Row>}
      {read(actionError) && <Text tone="danger">{read(actionError)}</Text>}
    </Stack>}
  </Stack>
}
