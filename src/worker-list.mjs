export function selectionIdentity(selection) {
  return JSON.stringify([selection?.workspaceId ?? null, selection?.kind ?? null, selection?.paneKey ?? null])
}

const waitingStates = ['permission', 'waiting', 'blocked']
const isRunning = worktree => worktree.state === 'working' || waitingStates.includes(worktree.state)

const worktreeFilters = {
  all: () => true,
  working: worktree => worktree.state === 'working',
  waiting: worktree => waitingStates.includes(worktree.state),
  done: worktree => !isRunning(worktree) && (worktree.state === 'done' || worktree.workflowStatus === 'completed' || worktree.dispatchStatus === 'completed'),
  review: worktree => worktree.workflowStatus === 'in-review',
  openPr: worktree => worktree.prs.some(pr => pr.state === 'open'),
  merged: worktree => worktree.prs.some(pr => pr.state === 'merged'),
  failed: worktree => ['failed', 'failure', 'error', 'unavailable'].includes(worktree.state) || worktree.dispatchStatus === 'failed' || worktree.prs.some(pr => pr.checks === 'failure' || pr.checks === 'failed'),
  inactive: worktree => ['inactive', 'archived'].includes(worktree.state)
}

export function filterWorktrees(worktrees, filter = 'all') {
  if (!Object.hasOwn(worktreeFilters, filter)) throw new Error('Unknown worktree filter.')
  const counts = Object.fromEntries(Object.entries(worktreeFilters).map(([key, predicate]) => [key, worktrees.filter(predicate).length]))
  return { counts, rows: worktrees.filter(worktreeFilters[filter]) }
}

function safeUrl(value) {
  if (typeof value !== 'string' || value.length > 2048) return undefined
  try {
    const url = new URL(value)
    if (url.protocol === 'https:' || url.protocol === 'http:') return value
  } catch {}
  return undefined
}

function shortText(value, max = 120) {
  return typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, max) : ''
}

function references(worktree) {
  const items = worktree?.linkedItems || []
  const issues = items.filter(item => item.type === 'issue' && (item.identifier || item.jiraIdentifier || item.linearIdentifier || item.number != null)).map(item => ({
    key: String(item.identifier || item.jiraIdentifier || item.linearIdentifier || ('#' + item.number)).slice(0, 60),
    title: shortText(item.title), url: safeUrl(item.url) ?? null
  }))
  const primary = worktree?.linkedPR
  const prs = items.filter(item => item.type === 'pr' && item.number != null).map(item => {
    const same = primary && ((item.url && item.url === primary.url) || (item.number === primary.number && item.provider === 'github'))
    return {
      key: '#' + item.number, url: safeUrl(item.url || (same && primary.url)) ?? null,
      title: shortText((same && primary.title) || item.title),
      state: (same && primary.state) || item.state || 'unknown',
      checks: (same && primary.checksStatus) || null
    }
  })
  if (primary?.number && !prs.some(pr => (pr.url && pr.url === primary.url) || (!pr.url && pr.key === '#' + primary.number))) {
    prs.unshift({ key: '#' + primary.number, url: safeUrl(primary.url) ?? null, title: shortText(primary.title), state: primary.state || 'unknown', checks: primary.checksStatus || null })
  }
  return { issues, prs }
}

export function selectDelegatedWorktrees(selection, snapshot, history = []) {
  if (!selection.paneKey) return { kind: 'no-agent', worktrees: [], total: 0 }
  if (snapshot.truncated) throw new Error('The Orca workspace snapshot is incomplete.')

  const matches = snapshot.agents.filter(agent => agent.workspaceId === selection.workspaceId && agent.paneKey === selection.paneKey)
  if (matches.length === 0) return { kind: 'no-agent', worktrees: [], total: 0 }
  if (matches.length !== 1) throw new Error('The selected session could not be uniquely identified.')

  const liveWorkers = snapshot.agents.filter(agent => agent.parentPaneKey === selection.paneKey && agent.paneKey !== selection.paneKey)
  const worktreeIds = new Set([...history.map(record => record.workspaceId), ...liveWorkers.map(agent => agent.workspaceId)].filter(Boolean))
  const snapshots = new Map(snapshot.worktrees.map(worktree => [worktree.workspaceId, worktree]))
  const worktrees = [...worktreeIds].map(workspaceId => {
    const current = snapshots.get(workspaceId)
    const records = history.filter(record => record.workspaceId === workspaceId).sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0))
    const relatedAgents = snapshot.agents.filter(agent => agent.workspaceId === workspaceId && (
      agent.parentPaneKey === selection.paneKey ||
      (agent.sessionId && records.some(record => record.sessionId === agent.sessionId && record.paneKey === agent.paneKey))
    ))
    const uniqueAgents = [...new Map(relatedAgents.map(agent => [agent.paneKey, agent])).values()]
    const active = uniqueAgents.filter(agent => agent.state === 'working' || agent.state === 'waiting' || agent.state === 'blocked')
    const relatedSession = active.length === 1 ? active[0] : uniqueAgents.length === 1 ? uniqueAgents[0] : null
    const last = records[0]
    const fallbackPath = workspaceId.split('::')[1] || workspaceId
    const { issues, prs } = references(current)
    return {
      workspaceId, available: !!current, name: shortText(current?.workspaceName || fallbackPath.split('/').pop() || 'Worktree', 100),
      branch: shortText(current?.branch || '', 160).replace(/^refs\/heads\//, ''),
      state: current?.archived ? 'archived' : current?.state || (current ? 'unknown' : 'unavailable'),
      workflowStatus: current?.workflowStatus || null,
      dispatchStatus: last?.dispatchStatus || null,
      activity: shortText(active[0]?.activity || relatedSession?.activity || last?.taskTitle),
      sessionPaneKey: relatedSession?.paneKey || null,
      relatedSessions: uniqueAgents.length,
      path: current?.path || null,
      issues, prs
    }
  })
  const rank = state => ({ permission: 0, waiting: 0, working: 1, active: 2, done: 3, inactive: 4, archived: 5, unavailable: 6 }[state] ?? 7)
  worktrees.sort((a, b) => rank(a.state) - rank(b.state) || a.name.localeCompare(b.name))
  return { kind: 'agent', name: matches[0].title || matches[0].workspaceName, worktrees, total: worktrees.length }
}
