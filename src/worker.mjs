import { createHash } from 'node:crypto'
import { readSelection, scanAgents, waitForSelection, readDelegatedWorktrees, openInConfiguredEditor } from './local.mjs'
import { selectDelegatedWorktrees, selectionIdentity, filterWorktrees } from './worker-list.mjs'
import { createSessionDetailsReader } from './session-details.mjs'
import { createGitStateReader } from './git-state.mjs'
import { createPrDiffReader, prNumber } from './pr-diff.mjs'

const metadataTicketLimit = 16
const metadataTicketAgeMs = 5000
const diffTargetAgeMs = 60000

export default function activate(orca) {
  registerPanelHandlers(orca)
}

export function registerPanelHandlers(orca, {
  selection = readSelection,
  scan = scanAgents,
  readHistory = readDelegatedWorktrees,
  readSessionDetails = createSessionDetailsReader(),
  readGitState = createGitStateReader(),
  prDiff = createPrDiffReader()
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
    return selectDelegatedWorktrees(selection, snapshot, history)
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
      const rows = pageRows.map(({ path, gitPath, chatSessionId, chatPaneKey, ...worktree }) => {
        const row = { ...worktree, sessionDetails: null, canDiff: !!gitPath, ...(!gitPath ? { gitState: null } : {}) }
        if (!gitPath && !chatSessionId) return row
        const metadataKey = createHash('sha256').update(JSON.stringify([
          worktree.workspaceId, gitPath, worktree.branch, chatSessionId, chatPaneKey
        ])).digest('hex')
        targets.push({ workspaceId: worktree.workspaceId, chatPaneKey, gitPath, chatSessionId, metadataKey })
        return { ...row, metadataKey }
      })
      const result = {
        ok: true, changed: false, identity, kind: list.kind, name: list.name ?? '', total: list.total,
        filter, page: safePage, filteredTotal: filtered.rows.length, counts: filtered.counts,
        rows
      }
      if (targets.length) {
        const token = ++nextMetadataToken
        if (metadataTickets.size >= metadataTicketLimit) metadataTickets.delete(metadataTickets.keys().next().value)
        metadataTickets.set(token, { identity, targets, expires: Date.now() + metadataTicketAgeMs })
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
      const [sessions, git] = await Promise.all([readSessionDetails(ticket.targets), readGitState(ticket.targets)])
      if (selectionIdentity(await selection()) !== identity) return { ok: true, changed: true }
      const details = ticket.targets.map(({ workspaceId, metadataKey, gitPath }) => ({
        metadataKey, sessionDetails: sessions.get(workspaceId) ?? null, gitState: git.get(gitPath) ?? null
      }))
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
  orca.panels.handle('probe.openPrDiff', async ({ workspaceId, identity, pr }) => {
    try {
      const number = prNumber(pr)
      const { worktree } = await checkedWorktree(identity, workspaceId)
      if (!worktree.gitPath) throw new Error('The pull request diff needs a local Git worktree.')
      if (!worktree.prs.some(item => item.key === '#' + number)) throw new Error('The pull request is not linked to this worktree.')
      const path = await prDiff.writePointer(worktree.gitPath, { version: 1, workspaceId, pr: number, openedAt: Date.now() })
      // The tab becomes the active tab of the pull request's worktree; showing that worktree makes it visible.
      await orca.host.call('editor.open', { workspaceId, path })
      await orca.host.call('workspace.open', { workspaceId })
      return { ok: true }
    } catch (error) { return errorResult(error) }
  })
  // The diff tab names a worktree only by its Orca id; the path always comes from Orca's own snapshot.
  const diffTargets = new Map()
  async function diffTarget(workspaceId, pr) {
    const number = prNumber(pr)
    if (typeof workspaceId !== 'string' || !workspaceId) throw new Error('The diff document names no worktree.')
    let target = diffTargets.get(workspaceId)
    if (!target || target.expires <= Date.now() || !target.prs.has(number)) {
      const current = (await sharedScan()).worktrees.find(worktree => worktree.workspaceId === workspaceId)
      if (!current || current.kind !== 'git' || current.hostId !== 'local' || !current.path) throw new Error('The worktree of this pull request is no longer available in Orca.')
      const numbers = [current.linkedPR?.number, ...(current.linkedItems || []).filter(item => item.type === 'pr').map(item => item.number)]
      target = { path: current.path, prs: new Set(numbers.filter(Number.isSafeInteger)), expires: Date.now() + diffTargetAgeMs }
      if (diffTargets.size >= metadataTicketLimit) diffTargets.delete(diffTargets.keys().next().value)
      diffTargets.set(workspaceId, target)
    }
    if (!target.prs.has(number)) throw new Error('PR #' + number + ' is not linked to this worktree.')
    return target.path
  }
  orca.panels.handle('probe.prDiffFiles', async ({ workspaceId, pr }) => {
    try {
      const result = { ok: true, ...(await prDiff.files(await diffTarget(workspaceId, pr), pr)) }
      if (Buffer.byteLength(JSON.stringify(result)) >= 1048576) throw new Error('The changed file list exceeds the Orca response limit.')
      return result
    } catch (error) { return errorResult(error) }
  })
  orca.panels.handle('probe.prDiffFile', async ({ workspaceId, pr, oldSha, newSha }) => {
    try {
      const result = { ok: true, ...(await prDiff.file(await diffTarget(workspaceId, pr), { oldSha, newSha })) }
      if (Buffer.byteLength(JSON.stringify(result)) >= 1048576) throw new Error('The file exceeds the Orca response limit.')
      return result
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
