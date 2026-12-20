import { execFile } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { readFile, stat, lstat } from 'node:fs/promises'
import { createConnection } from 'node:net'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { promisify } from 'node:util'
import { pathToFileURL } from 'node:url'

const exec = promisify(execFile)
const root = process.env.ORCA_USER_DATA_PATH || join(homedir(), 'Library/Application Support/orca')
const orcaCli = '/Applications/Orca.app/Contents/Resources/bin/orca'
const verifiedOrcaVersions = new Set(['1.4.314', '1.4.315'])
const snapshotLimit = 1000
const snapshotMaxBytes = 16 * 1024 * 1024

const nonEmptyString = value => typeof value === 'string' && value.trim() !== ''
const optionalString = value => value == null || typeof value === 'string'
const isObject = value => value != null && typeof value === 'object' && !Array.isArray(value)

export function verifiedRuntimeId(status) {
  return verifiedOrcaVersions.has(status?.appVersion) && nonEmptyString(status.runtimeId) ? status.runtimeId : null
}

export function chatPaneKey(sessionId) {
  const d = createHash('sha256').update(sessionId).digest('hex')
  const leaf = d.slice(0, 8) + '-' + d.slice(8, 12) + '-4' + d.slice(13, 16) + '-a' + d.slice(17, 20) + '-' + d.slice(20, 32)
  return 'structured-agent-session-' + sessionId + ':' + leaf
}

async function exists(path) {
  try { await stat(path); return true }
  catch (error) { if (error.code === 'ENOENT') return false; throw error }
}

async function readSqliteSnapshot(db, query) {
  const options = { timeout: 3000, maxBuffer: 16 * 1024 * 1024 }
  const run = async path => (await exec('/usr/bin/sqlite3', ['-readonly', '-json', path, query], options)).stdout
  const hasSidecars = async () => (await exists(db + '-wal')) || (await exists(db + '-shm'))
  try { return await run(db) }
  catch {
    // A closed WAL database may have neither sidecar. An immutable read is valid only
    // if no sidecar appears and the checkpointed database stays unchanged throughout.
    if (await hasSidecars()) throw new Error('Could not read the live Orca profile database.')
    const before = await stat(db, { bigint: true })
    const uri = pathToFileURL(db)
    uri.searchParams.set('mode', 'ro')
    uri.searchParams.set('immutable', '1')
    const result = await run(uri.href)
    const after = await stat(db, { bigint: true })
    if (await hasSidecars() || before.ino !== after.ino || before.size !== after.size || before.mtimeNs !== after.mtimeNs || before.ctimeNs !== after.ctimeNs) {
      throw new Error('The Orca profile database changed while reading.')
    }
    return result
  }
}

export async function readSelection() {
  const index = JSON.parse(await readFile(join(root, 'orca-profile-index.json'), 'utf8'))
  if (!index.profiles?.some(p => p.id === index.activeProfileId)) throw new Error('Active Orca profile could not be identified.')
  const db = join(root, 'profiles', index.activeProfileId, 'profile-state.db')
  // Read the selection and revision in a single consistent SQLite snapshot.
  const query = "SELECT part_key, payload FROM profile_state_document_parts WHERE domain='workspaceSession' AND json_extract(part_key,'$[0]') IN ('activeWorktreeId','activeWorkspaceExecutionHostId','activeTabTypeByWorktree','activeGroupIdByWorktree','tabGroups','unifiedTabs','tabsByWorktree','terminalLayoutsByTabId') UNION ALL SELECT '[\"revision\"]', CAST(revision AS TEXT) FROM profile_state_document_parts_meta WHERE domain='workspaceSession' UNION ALL SELECT '[\"activeView\"]', json_quote(json_extract(payload,'$.activeView')) FROM profile_state_documents WHERE domain='ui';"
  let stdout
  try {
    stdout = await readSqliteSnapshot(db, query)
  } catch {
    throw new Error('Could not read the live profile database (including its WAL).')
  }
  const parts = new Map(JSON.parse(stdout).map(row => [row.part_key, JSON.parse(row.payload)]))
  const get = (...key) => parts.get(JSON.stringify(key))
  const workspaceId = get('activeWorktreeId')
  const revision = get('revision')
  if (!Number.isSafeInteger(revision)) throw new Error('Unsupported profile database format.')
  if (!workspaceId || get('activeView') !== 'terminal') return { kind: 'none', revision }
  const hostId = get('activeWorkspaceExecutionHostId')
  if (hostId && hostId !== 'local') return { kind: 'remote', revision }
  const groupId = get('activeGroupIdByWorktree', workspaceId)
  const group = get('tabGroups', workspaceId)?.find(group => group.id === groupId)
  const tab = get('unifiedTabs', workspaceId)?.find(tab => tab.id === group?.activeTabId && tab.groupId === groupId)
  if (!tab) throw new Error('Active tab could not be resolved.')
  if (tab.contentType !== get('activeTabTypeByWorktree', workspaceId)) throw new Error('Selection is changing.')
  if (tab.contentType === 'agent-session') return { workspaceId, kind: 'chat', paneKey: chatPaneKey(tab.entityId), sessionId: tab.entityId, revision }
  if (tab.contentType !== 'terminal') return { workspaceId, kind: 'none', revision }
  const terminal = get('tabsByWorktree', workspaceId)?.find(terminal => terminal.id === tab.entityId)
  const layout = get('terminalLayoutsByTabId', tab.entityId)
  if (!terminal || !layout?.activeLeafId) throw new Error('Active terminal pane could not be resolved.')
  const hasLeaf = node => node?.type === 'leaf' ? node.leafId === layout.activeLeafId : node?.type === 'split' && (hasLeaf(node.first) || hasLeaf(node.second))
  if (!hasLeaf(layout.root)) throw new Error('Active terminal leaf is missing from its layout.')
  return { workspaceId, kind: 'terminal', paneKey: tab.entityId + ':' + layout.activeLeafId, revision }
}

function validWorktreeSnapshot(result) {
  return typeof result?.truncated === 'boolean' && Array.isArray(result.worktrees) && result.worktrees.every(worktree =>
    nonEmptyString(worktree?.worktreeId) && optionalString(worktree.hostId) && optionalString(worktree.path) &&
    (worktree.linkedPR == null || isObject(worktree.linkedPR)) &&
    (worktree.linkedItems == null || Array.isArray(worktree.linkedItems) && worktree.linkedItems.every(isObject)) &&
    Array.isArray(worktree.agents) && worktree.agents.every(agent =>
      nonEmptyString(agent?.paneKey) && optionalString(agent.parentPaneKey) &&
      optionalString(agent.orcaSessionId) && optionalString(agent.address) &&
      (agent.hasLivePty == null || typeof agent.hasLivePty === 'boolean') &&
      (agent.structuredHostOwned == null || typeof agent.structuredHostOwned === 'boolean')))
}

async function readCliSnapshot() {
  try {
    const args = ['worktree', 'ps', '--environment', 'local', '--limit', String(snapshotLimit), '--json']
    const { stdout } = await exec(orcaCli, args, { timeout: 10000, maxBuffer: snapshotMaxBytes })
    const reply = JSON.parse(stdout)
    if (reply.ok) return reply.result
  } catch (error) {
    throw new Error('Orca worktree ps failed (' + (error.code || 'unknown') + ').')
  }
}

async function readSnapshot(rpc, readCli) {
  // The verified CLI builds add display and routing annotations to the same
  // snapshot. Use the CLI if the direct response does not match our contract.
  try {
    const runtimeId = verifiedRuntimeId(await rpc('status.get', {}, { timeout: 350 }))
    if (runtimeId) {
      const result = await rpc('worktree.ps', { limit: snapshotLimit }, { runtimeId, timeout: 750 })
      if (validWorktreeSnapshot(result)) return result
    }
  } catch {
    // Keep the CLI path when the local runtime contract is unavailable.
  }
  const result = await readCli()
  if (!validWorktreeSnapshot(result)) throw new Error('Orca worktree response is invalid.')
  return result
}

export async function scanAgents({ rpc = callLocalRuntime, readCli = readCliSnapshot } = {}) {
  const result = await readSnapshot(rpc, readCli)
  const localWorktrees = result.worktrees.filter(w => !w.hostId || w.hostId === 'local')
  const agents = localWorktrees.flatMap(w => (w.agents || []).map(a => ({
    workspaceId: w.worktreeId, workspaceName: w.displayName || w.branch || 'Workspace',
    branch: String(w.branch || w.displayName || 'Workspace').slice(0, 160),
    paneKey: a.paneKey, parentPaneKey: a.parentPaneKey, sessionId: a.orcaSessionId,
    address: a.address, live: a.hasLivePty === true,
    chatOwned: a.structuredHostOwned === true,
    kind: a.paneKey?.startsWith('structured-agent-session-') ? 'chat' : 'terminal',
    title: String(a.conversationName || a.taskTitle || a.displayName || a.agentType || 'Agent').slice(0, 80),
    activity: String(a.toolName || a.taskTitle || '').replace(/\s+/g, ' ').trim().slice(0, 64),
    state: a.state, outcome: a.mainAgent?.outcome, interrupted: a.interrupted === true
  })))
  const worktrees = localWorktrees.map(w => ({
    workspaceId: w.worktreeId, workspaceName: w.displayName || w.branch || 'Workspace',
    branch: String(w.branch || w.displayName || 'Workspace').slice(0, 160), path: w.path,
    kind: w.workspaceKind, hostId: w.hostId,
    state: w.sidebarStatus || w.status, workflowStatus: w.workspaceStatus, archived: w.isArchived === true,
    linkedItems: Array.isArray(w.linkedItems) ? w.linkedItems : [], linkedPR: w.linkedPR || null
  }))
  return { agents, worktrees, truncated: result.truncated === true, totalCount: result.totalCount, worktreeCount: result.worktrees.length }
}

const sqlString = value => "'" + String(value).replaceAll("'", "''") + "'"

export async function readDelegatedWorktrees(selection, sessionId) {
  if (!selection.paneKey) return []
  const matchingCreator = sessionId
    ? `(d.creator_orca_session_id = ${sqlString(sessionId)} OR (d.creator_orca_session_id IS NULL AND d.creator_pane_key = ${sqlString(selection.paneKey)}))`
    : `(d.creator_orca_session_id IS NULL AND d.creator_pane_key = ${sqlString(selection.paneKey)})`
  const query = `SELECT w.worktree_id AS workspaceId, d.assignee_pane_key AS paneKey,
    d.assignee_orca_session_id AS sessionId, d.status AS dispatchStatus
    FROM dispatch_contexts d JOIN worker_dispatches w ON w.dispatch_id=d.id
    WHERE ${matchingCreator} AND json_extract(d.host_scope,'$.kind')='local' AND w.worktree_id IS NOT NULL
    ORDER BY d.created_at DESC, d.rowid DESC`
  const output = await readSqliteSnapshot(join(root, 'orchestration.db'), query)
  return output.trim() ? JSON.parse(output) : []
}

export async function openInConfiguredEditor(worktreePath) {
  if (!worktreePath || !(await stat(worktreePath)).isDirectory()) throw new Error('The worktree directory is unavailable.')
  const index = JSON.parse(await readFile(join(root, 'orca-profile-index.json'), 'utf8'))
  if (!index.profiles?.some(p => p.id === index.activeProfileId)) throw new Error('Active Orca profile could not be identified.')
  const db = join(root, 'profiles', index.activeProfileId, 'profile-state.db')
  const output = await readSqliteSnapshot(db, "SELECT json_extract(payload,'$.openInApplications') AS editors FROM profile_state_documents WHERE domain='settings'")
  const editors = JSON.parse(JSON.parse(output)[0]?.editors || '[]')
  if (editors.length !== 1) throw new Error('Configure a single code editor in Orca to use this action.')
  const command = editors[0].command
  if (typeof command !== 'string' || (!command.startsWith('/') && !/^[\w.+-]+$/.test(command))) throw new Error('The configured editor command is unsupported.')
  const vscode = '/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code'
  const executable = command === 'code' && await exists(vscode) ? vscode : command
  try { await exec(executable, [worktreePath], { timeout: 10000, maxBuffer: 65536 }) }
  catch { throw new Error('Could not open the configured editor.') }
}

export async function callLocalRuntime(method, params, { runtimeId, timeout = 5000 } = {}) {
  if (!['status.get', 'worktree.ps', 'agentSession.options', 'session.tabs.list'].includes(method)) throw new Error('Unsupported local read RPC.')
  const maxBytes = method === 'worktree.ps' ? snapshotMaxBytes : 1048576
  const metadataPath = join(root, 'orca-runtime.json')
  const metadataStat = await lstat(metadataPath)
  const uid = process.getuid()
  if (!metadataStat.isFile() || metadataStat.uid !== uid || (metadataStat.mode & 0o077)) throw new Error('Orca runtime metadata is not private to the current user.')
  const metadata = JSON.parse(await readFile(metadataPath, 'utf8'))
  if (runtimeId && metadata.runtimeId !== runtimeId) throw new Error('The Orca runtime changed.')
  const endpoint = metadata.transports?.find(t => t.kind === 'unix')?.endpoint
  if (!endpoint || !metadata.authToken || !metadata.runtimeId) throw new Error('Local Orca runtime metadata is incomplete.')
  const socketStat = await lstat(endpoint)
  const parentStat = await stat(dirname(endpoint))
  if (!socketStat.isSocket() || socketStat.uid !== uid || parentStat.uid !== uid || (parentStat.mode & 0o077)) throw new Error('Orca runtime socket is not private to the current user.')
  return await new Promise((resolve, reject) => {
    const id = randomUUID()
    const socket = createConnection(endpoint)
    const chunks = []
    let bytes = 0
    function finish(error, result) {
      socket.destroy()
      if (error) reject(error)
      else resolve(result)
    }
    socket.setTimeout(timeout, () => finish(new Error('Orca local RPC timed out.')))
    socket.on('connect', () => socket.write(JSON.stringify({ id, authToken: metadata.authToken, method, params }) + '\n'))
    socket.on('error', error => finish(new Error('Orca local RPC connection failed (' + (error.code || 'unknown') + ').')))
    socket.on('end', () => finish(new Error('Orca RPC ended before a complete response.')))
    socket.on('data', chunk => {
      bytes += chunk.length
      if (bytes >= maxBytes) return finish(new Error('Orca RPC exceeded the response limit.'))
      chunks.push(chunk)
      if (!chunk.includes(10)) return
      try {
        const response = JSON.parse(Buffer.concat(chunks).toString('utf8').split('\n')[0])
        if (response.id !== id || response._meta?.runtimeId !== metadata.runtimeId) throw new Error('Orca RPC identity mismatch.')
        if (!response.ok) throw new Error('Orca RPC refused: ' + (response.error?.code || 'unknown') + '.')
        finish(null, response.result)
      } catch {
        finish(new Error('Orca RPC response was invalid or refused.'))
      }
    })
  })
}

export async function waitForSelection(predicate, read = readSelection) {
  const started = performance.now()
  do {
    try {
      const selection = await read()
      if (predicate(selection)) return { selection, elapsedMs: Math.round(performance.now() - started) }
    } catch {
      // The workspace can be between persisted states during a tab transition.
    }
    await new Promise(resolve => setTimeout(resolve, 150))
  } while (performance.now() - started < 4000)
  throw new Error('The requested selection was not observed before timeout.')
}
