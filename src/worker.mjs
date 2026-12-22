import { createHash } from 'node:crypto'
import { readSelection, scanAgents, waitForSelection, readDelegatedWorktrees, openInConfiguredEditor } from './local.mjs'
import { selectDelegatedWorktrees, selectionIdentity, filterWorktrees, applyPullRequestState } from './worker-list.mjs'
import { createSessionDetailsReader } from './session-details.mjs'
import { createGitStateReader } from './git-state.mjs'
import { createPullRequestReader } from './pr-state.mjs'

const metadataTicketLimit = 16
const metadataTicketAgeMs = 5000

export default function activate(orca) {
  registerPanelHandlers(orca)
}

export function registerPanelHandlers(orca, {
  selection = readSelection,
  scan = scanAgents,
  readHistory = readDelegatedWorktrees,
  readSessionDetails = createSessionDetailsReader(),
  readGitState = createGitStateReader(),
  pullRequests = createPullRequestReader()
} = {}) {
  const metadataTickets = new Map()
  let nextMetadataToken = 0
  const errorResult = error => ({ ok: false, error: String(error.message || error).slice(0, 200) })
  orca.panels.handle('probe.selection', async () => {
    try { return { ok: true, selection: await selection() } }
    catch (error) { return errorResult(error) }
  })
  let inFlightScan = null
  function sharedScan() {
    if (!inFlightScan) inFlightScan = scan().finally(() => { inFlightScan = null })
    return inFlightScan
  }
  async function relatedWorktrees(selection, snapshot) {
    const selectedAgent = snapshot.agents.find(agent => agent.workspaceId === selection.workspaceId && agent.paneKey === selection.paneKey)
    const history = await readHistory(selection, selection.sessionId || selectedAgent?.sessionId)
    // Rows carry the last GitHub answer already known. Reading the list never starts gh.
    return selectDelegatedWorktrees(selection, snapshot, history, pullRequests.fresh)
  }
  orca.panels.handle('probe.scan', async ({ identity, page = 0, filter = 'all' }) => {
    try {
      const focused = await selection()
      if (selectionIdentity(focused) !== identity) return { ok: true, changed: true }
      const snapshot = await sharedScan()
      const list = await relatedWorktrees(focused, snapshot)
      if (selectionIdentity(await selection()) !== identity) return { ok: true, changed: true }
      const filtered = filterWorktrees(list.worktrees, filter)
      const safePage = Number.isInteger(page) && page >= 0 ? page : 0
      const offset = safePage * 40
      const pageRows = filtered.rows.slice(offset, offset + 40)
      const targets = []
      const rows = pageRows.map(internal => {
        const { path, gitPath, chatSessionId, chatPaneKey, prTarget, reviewTracked, ...worktree } = internal
        const row = { ...worktree, sessionDetails: null, ...(!gitPath ? { gitState: null } : {}) }
        if (!gitPath && !chatSessionId && !prTarget) return row
        const metadataKey = createHash('sha256').update(JSON.stringify([
          worktree.workspaceId, gitPath, worktree.branch, chatSessionId, chatPaneKey
        ])).digest('hex')
        targets.push({ workspaceId: worktree.workspaceId, chatPaneKey, gitPath, chatSessionId, metadataKey, worktree: internal })
        return { ...row, metadataKey }
      })
      const result = {
        ok: true, changed: false, identity, kind: list.kind, name: list.name ?? '', total: list.total,
        filter, page: safePage, filteredTotal: filtered.rows.length, counts: filtered.counts,
        rows
      }
      // Counts cover the whole list, so every unsettled pull request is re-checked, not only this page's.
      const prTargets = list.worktrees.map(worktree => worktree.prTarget).filter(Boolean)
      if (targets.length || prTargets.length) {
        const token = ++nextMetadataToken
        if (metadataTickets.size >= metadataTicketLimit) metadataTickets.delete(metadataTickets.keys().next().value)
        metadataTickets.set(token, { identity, targets, prTargets, expires: Date.now() + metadataTicketAgeMs })
        result.metadataToken = token
      }
      if (Buffer.byteLength(JSON.stringify(result)) >= 1048576) throw new Error('The worktree page exceeds the Orca response limit.')
      return result
    } catch (error) { return errorResult(error) }
  })
  orca.panels.handle('probe.metadata', async ({ identity, token }) => {
    try {
      const ticket = metadataTickets.get(token)
      if (!ticket || ticket.identity !== identity || ticket.expires <= Date.now()) throw new Error('The worktree page has expired.')
      metadataTickets.delete(token)
      const [sessions, git] = await Promise.all([
        readSessionDetails(ticket.targets), readGitState(ticket.targets), pullRequests.refresh(ticket.targets.map(target => target.worktree.prTarget), ticket.prTargets).catch(() => {})
      ])
      if (selectionIdentity(await selection()) !== identity) return { ok: true, changed: true }
      const details = ticket.targets.map(({ workspaceId, metadataKey, gitPath, worktree }) => {
        const fresh = worktree.prTarget && pullRequests.fresh(worktree.prTarget.key)
        const { prs, inReview } = applyPullRequestState(worktree, fresh)
        return {
          metadataKey, sessionDetails: sessions.get(workspaceId) ?? null, gitState: git.get(gitPath) ?? null,
          ...(fresh ? { prs, inReview } : {})
        }
      })
      return { ok: true, changed: false, details }
    } catch (error) { return errorResult(error) }
  })
  async function checkedWorktree(identity, workspaceId) {
    const focused = await selection()
    if (selectionIdentity(focused) !== identity) throw new Error('The selected session has changed.')
    const snapshot = await scan()
    const list = await relatedWorktrees(focused, snapshot)
    const worktree = list.worktrees.find(row => row.workspaceId === workspaceId)
    if (!worktree || !worktree.available) throw new Error('The delegated worktree is unavailable.')
    if (selectionIdentity(await selection()) !== identity) throw new Error('The selected session has changed.')
    return { snapshot, worktree }
  }
  orca.panels.handle('probe.openWorktree', async ({ workspaceId, identity, action }) => {
    try {
      const { worktree } = await checkedWorktree(identity, workspaceId)
      if (action === 'code') await openInConfiguredEditor(worktree.path)
      else if (action === 'open') await orca.host.call('workspace.open', { workspaceId })
      else throw new Error('Unsupported worktree action.')
      return { ok: true }
    } catch (error) { return errorResult(error) }
  })
  orca.panels.handle('probe.focus', async ({ paneKey, workspaceId, identity }) => {
    try {
      const { snapshot, worktree } = await checkedWorktree(identity, workspaceId)
      const matches = snapshot.agents.filter(agent => agent.workspaceId === workspaceId && agent.paneKey === paneKey)
      if (matches.length !== 1 || worktree.terminalPaneKey !== paneKey) throw new Error('The worker terminal is unavailable or ambiguous.')
      const [target] = matches
      if (target.kind !== 'terminal' || !target.live || !target.address?.startsWith('term_')) throw new Error('The worker terminal is unavailable.')
      const started = performance.now()
      const result = await orca.host.call('terminal.focus', { terminalId: target.address })
      if (!result.focused) throw new Error('Orca did not confirm terminal focus.')
      const observed = await waitForSelection(focused => focused.kind === 'terminal' && focused.workspaceId === target.workspaceId && focused.paneKey === paneKey, selection)
      return { ok: true, selection: observed.selection, elapsedMs: Math.round(performance.now() - started) }
    } catch (error) { return errorResult(error) }
  })
}
