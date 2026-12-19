import { callLocalRuntime, readSelection, scanAgents, waitForSelection, readDelegatedWorktrees, openInConfiguredEditor } from './local.mjs'
import { selectDelegatedWorktrees, selectionIdentity, filterWorktrees } from './worker-list.mjs'
import { createSessionDetailsReader } from './session-details.mjs'
import { createGitStateReader } from './git-state.mjs'

export default function activate(orca) {
  const readSessionDetails = createSessionDetailsReader()
  const readGitState = createGitStateReader()
  const errorResult = error => ({ ok: false, error: String(error.message || error).slice(0, 200) })
  orca.panels.handle('probe.selection', async () => {
    try { return { ok: true, selection: await readSelection() } }
    catch (error) { return errorResult(error) }
  })
  let inFlightScan = null
  function sharedScan() {
    if (!inFlightScan) inFlightScan = scanAgents().finally(() => { inFlightScan = null })
    return inFlightScan
  }
  async function relatedWorktrees(selection, snapshot) {
    const selectedAgent = snapshot.agents.find(agent => agent.workspaceId === selection.workspaceId && agent.paneKey === selection.paneKey)
    const history = await readDelegatedWorktrees(selection, selection.sessionId || selectedAgent?.sessionId)
    return selectDelegatedWorktrees(selection, snapshot, history)
  }
  orca.panels.handle('probe.scan', async ({ identity, page = 0, filter = 'all' }) => {
    try {
      const selection = await readSelection()
      if (selectionIdentity(selection) !== identity) return { ok: true, changed: true }
      const snapshot = await sharedScan()
      const list = await relatedWorktrees(selection, snapshot)
      if (selectionIdentity(await readSelection()) !== identity) return { ok: true, changed: true }
      const filtered = filterWorktrees(list.worktrees, filter)
      const safePage = Number.isInteger(page) && page >= 0 ? page : 0
      const offset = safePage * 40
      const pageRows = filtered.rows.slice(offset, offset + 40)
      const [details, gitStates] = await Promise.all([readSessionDetails(pageRows), readGitState(pageRows)])
      const after = await readSelection()
      if (selectionIdentity(after) !== identity) return { ok: true, changed: true }
      const rows = pageRows.map(({ path, gitPath, chatSessionId, ...worktree }) => ({
        ...worktree, sessionDetails: details.get(worktree.workspaceId) ?? null, gitState: gitStates.get(gitPath) ?? null
      }))
      const result = {
        ok: true, changed: false, identity, kind: list.kind, name: list.name ?? '', total: list.total,
        filter, page: safePage, filteredTotal: filtered.rows.length, counts: filtered.counts,
        rows
      }
      if (Buffer.byteLength(JSON.stringify(result)) >= 1048576) throw new Error('The worktree page exceeds the Orca response limit.')
      return result
    } catch (error) { return errorResult(error) }
  })
  async function checkedWorktree(identity, workspaceId) {
    const selection = await readSelection()
    if (selectionIdentity(selection) !== identity) throw new Error('The selected session has changed.')
    const snapshot = await scanAgents()
    const list = await relatedWorktrees(selection, snapshot)
    const worktree = list.worktrees.find(row => row.workspaceId === workspaceId)
    if (!worktree || !worktree.available) throw new Error('The delegated worktree is unavailable.')
    if (selectionIdentity(await readSelection()) !== identity) throw new Error('The selected session has changed.')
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
      if (matches.length !== 1 || worktree.sessionPaneKey !== paneKey) throw new Error('The worker session is unavailable or ambiguous.')
      const [target] = matches
      const started = performance.now()
      if (target.kind === 'terminal') {
        if (!target.live || !target.address?.startsWith('term_')) throw new Error('Target terminal is no longer live.')
        const result = await orca.host.call('terminal.focus', { terminalId: target.address })
        if (!result.focused) throw new Error('Orca did not confirm terminal focus.')
      } else {
        const sessionId = target.sessionId
        if (!sessionId) throw new Error('Target chat is missing an Orca session ID.')
        const worktree = 'id:' + target.workspaceId
        const existing = await callLocalRuntime('session.tabs.list', { worktree })
        const tabs = existing.tabs?.filter(tab => tab.type === 'agent-session' && tab.sessionId === sessionId) || []
        if (tabs.length !== 1) throw new Error('Target chat is closed or ambiguous.')
        const selected = await readSelection()
        if (selected.workspaceId !== target.workspaceId) {
          await orca.host.call('workspace.open', { workspaceId: target.workspaceId })
          await waitForSelection(selection => selection.workspaceId === target.workspaceId)
        }
        await callLocalRuntime('session.tabs.activate', { worktree, tabId: tabs[0].id, navigation: 'host' })
      }
      const observed = await waitForSelection(selection => selection.workspaceId === target.workspaceId && selection.paneKey === paneKey)
      return { ok: true, selection: observed.selection, elapsedMs: Math.round(performance.now() - started) }
    } catch (error) { return errorResult(error) }
  })
}
