import { pullRequestTarget } from './pr-state.mjs'

export function selectionIdentity(selection) {
  return JSON.stringify([selection?.workspaceId ?? null, selection?.kind ?? null, selection?.paneKey ?? null])
}

const waitingStates = ['permission', 'waiting', 'blocked']
const failureStates = ['failed', 'failure', 'error']

const worktreeFilters = {
  all: () => true,
  working: worktree => worktree.state === 'working',
  waiting: worktree => worktree.state === 'waiting',
  done: worktree => worktree.state === 'done',
  review: worktree => worktree.inReview,
  openPr: worktree => worktree.prs.some(pr => pr.state === 'open'),
  merged: worktree => worktree.prs.some(pr => pr.state === 'merged'),
  failed: worktree => worktree.state === 'failed' || worktree.prs.some(pr => pr.checks === 'failure' || pr.checks === 'failed'),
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
    url: safeUrl(item.url) ?? null
  }))
  const primary = worktree?.linkedPR
  const prs = items.filter(item => item.type === 'pr' && item.number != null).map(item => {
    const same = primary && ((item.url && item.url === primary.url) || (item.number === primary.number && item.provider === 'github'))
    return {
      key: '#' + item.number, url: safeUrl(item.url || (same && primary.url)) ?? null,
      state: (same && primary.state) || item.state || 'unknown',
      checks: (same && primary.checksStatus) || null,
      same: !!same
    }
  })
  if (primary?.number && !prs.some(pr => (pr.url && pr.url === primary.url) || (!pr.url && pr.key === '#' + primary.number))) {
    prs.unshift({ key: '#' + primary.number, url: safeUrl(primary.url) ?? null, state: primary.state || 'unknown', checks: primary.checksStatus || null, same: true })
  }
  const index = prs.findIndex(pr => pr.same)
  const target = index < 0 ? null : pullRequestTarget(primary, items, localGitPath(worktree))
  return { issues, prs: prs.map(({ same, ...pr }) => pr), prTarget: target && { ...target, index } }
}

function localGitPath(worktree) {
  return worktree?.kind === 'git' && worktree.hostId === 'local' ? worktree.path || null : null
}

// Replaces Orca's stored pull request state with a newer GitHub answer and
// recomputes what depends on it, so cards, filters and counts cannot disagree.
export function applyPullRequestState(worktree, fresh) {
  if (!fresh || !worktree.prTarget) return worktree
  const prs = worktree.prs.map((pr, index) => index === worktree.prTarget.index ? { ...pr, state: fresh.state, checks: fresh.checks } : pr)
  return { ...worktree, prs, inReview: worktree.reviewTracked && prs.some(pr => pr.state === 'open') }
}

function lifecycleState(worktree, agents, activeWorkers, dispatchStatus) {
  if (!worktree) return 'unavailable'
  if (activeWorkers.some(agent => agent.state === 'working')) return 'working'
  if (activeWorkers.length) return 'waiting'
  if (failureStates.includes(dispatchStatus)) return 'failed'
  if (dispatchStatus === 'completed' || agents.some(agent => agent.state === 'done') || worktree.state === 'done') return 'done'
  if (worktree.archived) return 'archived'
  if (waitingStates.includes(worktree.state)) return 'waiting'
  if (failureStates.includes(worktree.state)) return 'failed'
  return ['active', 'working', 'inactive'].includes(worktree.state) ? worktree.state : 'unknown'
}

export function selectDelegatedWorktrees(selection, snapshot, history = [], freshPullRequest = () => null) {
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
    // The dispatch query returns newest records first.
    const records = history.filter(record => record.workspaceId === workspaceId)
    const relatedAgents = snapshot.agents.filter(agent => agent.workspaceId === workspaceId && (
      agent.parentPaneKey === selection.paneKey ||
      (agent.sessionId && records.some(record => record.sessionId === agent.sessionId && record.paneKey === agent.paneKey))
    ))
    const uniqueAgents = [...new Map(relatedAgents.map(agent => [JSON.stringify([agent.paneKey, agent.sessionId]), agent])).values()]
    const active = uniqueAgents.filter(agent => (agent.live || agent.chatOwned) &&
      (agent.state === 'working' || waitingStates.includes(agent.state)))
    const relatedSession = active.length === 1 ? active[0] : uniqueAgents.length === 1 ? uniqueAgents[0] : null
    const terminalPaneKey = relatedSession?.kind === 'terminal' && relatedSession.live && relatedSession.address?.startsWith('term_') &&
      snapshot.agents.filter(agent => agent.workspaceId === workspaceId && agent.paneKey === relatedSession.paneKey).length === 1
      ? relatedSession.paneKey : null
    const [session] = uniqueAgents
    const chatSessionId = uniqueAgents.length === 1 && session.kind === 'chat' && session.chatOwned
      ? session.sessionId ?? null
      : null
    const state = lifecycleState(current, uniqueAgents, active, records[0]?.dispatchStatus)
    const activeAgent = state === 'working' ? active.find(agent => agent.state === 'working') : active[0]
    const fallbackPath = workspaceId.split('::')[1] || workspaceId
    const { issues, prs, prTarget } = references(current)
    const reviewTracked = current?.workflowStatus === 'in-review'
    const row = {
      workspaceId, available: !!current, name: shortText(current?.workspaceName || fallbackPath.split('/').pop() || 'Worktree', 100),
      branch: shortText(current?.branch || '', 160).replace(/^refs\/heads\//, ''),
      state,
      inReview: reviewTracked && (prs.length === 0 || prs.some(pr => pr.state === 'open')),
      reviewTracked, prTarget,
      activity: shortText(activeAgent?.activity, 64),
      terminalPaneKey,
      chatSessionId, chatPaneKey: chatSessionId ? session.paneKey : null,
      relatedSessions: uniqueAgents.length,
      path: current?.path || null,
      gitPath: localGitPath(current),
      issues, prs
    }
    return applyPullRequestState(row, prTarget && freshPullRequest(prTarget.key))
  })
  const rank = state => ({ waiting: 0, working: 1, failed: 2, active: 3, done: 4, inactive: 5, archived: 6, unavailable: 7 }[state] ?? 8)
  worktrees.sort((a, b) => rank(a.state) - rank(b.state) || a.name.localeCompare(b.name))
  return { kind: 'agent', name: matches[0].title || matches[0].workspaceName, worktrees, total: worktrees.length }
}
