// The read-only "PR diff" tab: changed files of a pull request as a folder tree, and the selected
// file side by side. The document is a small pointer; all Git data comes from this plugin's worker.
import { commonEnds, diffLines, splitLines, type DiffRow } from './line-diff'
import { compactTree, describeSide, parsePointer, type TreeFolder } from './pr-diff-view'
import type { PrDiffComparison, PrDiffEntry, PrDiffFileResult, PrDiffPointer } from './protocol'

const rowHeight = 18
const maxRows = 30000
const maxHighlightLength = 2000

const style = document.createElement('style')
style.textContent = `
:root{--add:rgba(46,160,67,.18);--add-strong:rgba(46,160,67,.4);--del:rgba(248,81,73,.18);--del-strong:rgba(248,81,73,.4);
  --added:#3fb950;--modified:#d29922;--deleted:#f85149;--renamed:#58a6ff;
  --hatch:color-mix(in srgb,var(--orca-foreground) 16%,transparent)}
:root.light{color-scheme:light;--added:#1a7f37;--modified:#9a6700;--deleted:#cf222e;--renamed:#0969da}
:root.dark{color-scheme:dark}
html,body{height:100%;margin:0}
body{display:flex;flex-direction:column;overflow:hidden;font:12px/1.45 var(--orca-font-sans,system-ui,sans-serif);
  color:var(--orca-foreground);background:var(--orca-background)}
button{font:inherit;color:inherit;background:none;border:0;padding:0;cursor:pointer}
button:focus-visible{outline:1px solid var(--orca-ring);outline-offset:-1px}
.top{flex:none;display:flex;gap:12px;align-items:flex-start;padding:8px 12px;border-bottom:1px solid var(--orca-border)}
.top .text{flex:1;min-width:0}
.title{font-weight:600;font-size:13px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.compare,.muted{color:var(--orca-muted-foreground)}
.compare code{font-family:var(--orca-font-mono,ui-monospace,monospace);color:var(--orca-foreground)}
.note{margin-top:4px;color:var(--modified)}
.action{flex:none;padding:2px 8px;border:1px solid var(--orca-border);border-radius:var(--orca-radius,4px);white-space:nowrap}
.action:hover:not(:disabled){background:var(--orca-accent);color:var(--orca-accent-foreground)}
.action:disabled{opacity:.5;cursor:default}
.body{flex:1;display:flex;min-height:0}
.tree{flex:none;width:280px;min-width:140px;max-width:60%;overflow:auto;resize:horizontal;border-right:1px solid var(--orca-border);padding:4px 0}
.tree button{display:flex;align-items:center;gap:6px;width:100%;box-sizing:border-box;height:22px;padding-right:8px;text-align:left;white-space:nowrap}
.tree button:hover{background:var(--orca-muted)}
.tree button.selected{background:var(--orca-accent);color:var(--orca-accent-foreground)}
.tree .name{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis}
.tree .folder .name{color:var(--orca-muted-foreground)}
.tree .twist{flex:none;width:10px;text-align:center;color:var(--orca-muted-foreground)}
.tree .gone .name{text-decoration:line-through}
.status{flex:none;width:12px;text-align:center;font-weight:600;font-family:var(--orca-font-mono,ui-monospace,monospace)}
.A{color:var(--added)}.M{color:var(--modified)}.D{color:var(--deleted)}.R{color:var(--renamed)}
.view{flex:1;min-width:0;display:flex;flex-direction:column;overflow:hidden}
.content{flex:1;display:flex;min-width:0;min-height:0}
.bar{flex:none;display:flex;gap:8px;align-items:center;padding:4px 12px;border-bottom:1px solid var(--orca-border);min-height:22px}
.bar .path{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-family:var(--orca-font-mono,ui-monospace,monospace)}
.plus{color:var(--added)}.minus{color:var(--deleted)}
.message{flex:1;min-width:0;display:flex;flex-direction:column;gap:6px;align-items:center;justify-content:center;padding:24px;text-align:center;color:var(--orca-muted-foreground)}
.message.error{color:var(--deleted)}
.panes{flex:1;display:flex;min-width:0;min-height:0}
.pane{flex:1 1 0;min-width:0;font:12px/${rowHeight}px var(--orca-font-mono,ui-monospace,monospace);tab-size:4}
.pane.old{overflow:hidden;border-right:1px solid var(--orca-border)}
.pane.new{overflow:auto}
.lines{min-width:100%;width:max-content;box-sizing:border-box}
.row{display:flex;height:${rowHeight}px}
.num{position:sticky;left:0;flex:none;box-sizing:border-box;width:var(--num,48px);padding:0 8px 0 4px;text-align:right;
  color:var(--orca-muted-foreground);background:var(--orca-background);border-right:1px solid var(--orca-border);user-select:none}
.code{flex:1 0 auto;white-space:pre;padding:0 16px 0 8px}
.row.del .code{background:var(--del)}.row.add .code{background:var(--add)}
.row.del .num{background:linear-gradient(var(--del),var(--del)),var(--orca-background)}
.row.add .num{background:linear-gradient(var(--add),var(--add)),var(--orca-background)}
.row.del mark{background:var(--del-strong);color:inherit}.row.add mark{background:var(--add-strong);color:inherit}
.row.void .code,.row.void .num{background:repeating-linear-gradient(135deg,transparent 0 5px,var(--hatch) 5px 6px),var(--orca-background)}
`
document.head.append(style)

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className = '', text = ''): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag)
  if (className) node.className = className
  if (text) node.textContent = text
  return node
}

const title = el('div', 'title', 'Pull request diff')
const compare = el('div', 'compare')
const notes = el('div')
const refresh = el('button', 'action', 'Refresh')
refresh.title = 'Read the pull request and the worktree again'
const headerText = el('div', 'text')
headerText.append(title, compare, notes)
const top = el('div', 'top')
top.append(headerText, refresh)
const tree = el('nav', 'tree')
const view = el('section', 'view')
const body = el('div', 'body')
body.append(tree, view)
document.body.append(top, body)

let pointer: PrDiffPointer | null = null
let files: PrDiffEntry[] = []
let selectedPath = ''
let generation = 0
const collapsed = new Set<string>()
const versions = new Map<string, PrDiffFileResult>()
let relayout = () => {}
new ResizeObserver(() => relayout()).observe(view)

function message(parent: HTMLElement, lines: string[], error = false) {
  const box = el('div', error ? 'message error' : 'message')
  for (const line of lines) box.append(el('div', '', line))
  parent.replaceChildren(box)
}

function showHeader(comparison: PrDiffComparison | null, totalFiles = 0) {
  notes.replaceChildren()
  if (!comparison) {
    title.textContent = pointer ? 'PR #' + pointer.pr : 'Pull request diff'
    compare.replaceChildren()
    return
  }
  title.textContent = 'PR #' + comparison.pr + (comparison.title ? ' · ' + comparison.title : '') + (comparison.state ? ' (' + comparison.state + ')' : '')
  const code = (text: string) => el('code', '', text)
  const additions = files.reduce((sum, file) => sum + (file.additions ?? 0), 0)
  const deletions = files.reduce((sum, file) => sum + (file.deletions ?? 0), 0)
  compare.replaceChildren(
    'Comparing merge base ', code(comparison.mergeBase.slice(0, 8)), ' of ', code(comparison.baseLabel),
    ' (old, left) with ', code((comparison.branch || 'HEAD') + ' ' + comparison.head.slice(0, 8)), ' (new, right) · ',
    totalFiles + (totalFiles === 1 ? ' file ' : ' files '), el('span', 'plus', '+' + additions), ' ', el('span', 'minus', '−' + deletions)
  )
  const all = [...comparison.notes]
  if (totalFiles > files.length) all.push('Showing the first ' + files.length + ' of ' + totalFiles + ' changed files.')
  for (const note of all) notes.append(el('div', 'note', note))
}

function renderTree() {
  const fragment = document.createDocumentFragment()
  const add = (folder: TreeFolder, depth: number) => {
    for (const child of folder.folders) {
      const button = el('button', 'folder')
      button.style.paddingLeft = 8 + depth * 12 + 'px'
      const closed = collapsed.has(child.path)
      button.append(el('span', 'twist', closed ? '▸' : '▾'), el('span', 'name', child.name))
      button.title = child.path
      button.setAttribute('aria-expanded', String(!closed))
      button.onclick = () => {
        if (closed) collapsed.delete(child.path)
        else collapsed.add(child.path)
        renderTree()
      }
      fragment.append(button)
      if (!closed) add(child, depth + 1)
    }
    for (const { name, entry } of folder.files) {
      const button = el('button', entry.status === 'D' ? 'file gone' : 'file')
      if (entry.path === selectedPath) button.classList.add('selected')
      button.style.paddingLeft = 8 + depth * 12 + 'px'
      button.append(el('span', 'twist'), el('span', 'name', name), el('span', 'status ' + entry.status, entry.status))
      button.title = entry.oldPath ? entry.oldPath + ' → ' + entry.path : entry.path
      button.onclick = () => { void showFile(entry) }
      fragment.append(button)
    }
  }
  add(compactTree(files), 0)
  tree.replaceChildren(fragment)
}

function codeCell(text: string, range: { start: number; end: number } | null) {
  const cell = el('span', 'code')
  if (!range || range.start + range.end >= text.length) {
    cell.textContent = text
  } else {
    cell.append(text.slice(0, range.start), el('mark', '', text.slice(range.start, text.length - range.end)), text.slice(text.length - range.end))
  }
  return cell
}

function renderDiff(parent: HTMLElement, before: string[], after: string[], rows: DiffRow[]) {
  const oldLines = el('div', 'lines')
  const newLines = el('div', 'lines')
  const changes: number[] = []
  rows.forEach((row, index) => {
    if (row.kind !== 'same' && (index === 0 || rows[index - 1].kind === 'same')) changes.push(index)
    const left = el('div', row.left < 0 ? 'row void' : row.kind === 'same' ? 'row' : 'row del')
    const right = el('div', row.right < 0 ? 'row void' : row.kind === 'same' ? 'row' : 'row add')
    const a = row.left < 0 ? '' : before[row.left]
    const b = row.right < 0 ? '' : after[row.right]
    const range = row.kind === 'change' && a.length <= maxHighlightLength && b.length <= maxHighlightLength ? commonEnds(a, b) : null
    // A pair with nothing in common is a plain replacement: tint the lines, mark nothing.
    const marked = range && range.start + range.end > 0 ? range : null
    left.append(el('span', 'num', row.left < 0 ? '' : String(row.left + 1)), codeCell(a, marked))
    right.append(el('span', 'num', row.right < 0 ? '' : String(row.right + 1)), codeCell(b, marked))
    oldLines.append(left)
    newLines.append(right)
  })
  const oldPane = el('div', 'pane old')
  const newPane = el('div', 'pane new')
  oldPane.append(oldLines)
  newPane.append(newLines)
  newPane.tabIndex = 0
  const panes = el('div', 'panes')
  panes.style.setProperty('--num', String(Math.max(before.length, after.length, 1)).length + 2 + 'ch')
  panes.append(oldPane, newPane)
  parent.append(panes)

  // The new side owns the scrollbars; the old side follows it, so both always show the same rows.
  newPane.addEventListener('scroll', () => {
    oldPane.scrollTop = newPane.scrollTop
    oldPane.scrollLeft = newPane.scrollLeft
  })
  oldPane.addEventListener('wheel', event => {
    newPane.scrollBy(event.deltaX, event.deltaY)
    event.preventDefault()
  }, { passive: false })
  relayout = () => {
    if (!panes.isConnected) return
    oldLines.style.minWidth = newLines.style.minWidth = ''
    oldLines.style.padding = ''
    const width = Math.max(oldLines.scrollWidth, newLines.scrollWidth)
    oldLines.style.minWidth = newLines.style.minWidth = width + 'px'
    // Leave room for the scrollbars only the new side has, so both sides scroll equally far.
    oldLines.style.padding = '0 ' + (newPane.offsetWidth - newPane.clientWidth) + 'px ' + (newPane.offsetHeight - newPane.clientHeight) + 'px 0'
    oldPane.scrollTop = newPane.scrollTop
    oldPane.scrollLeft = newPane.scrollLeft
  }
  relayout()
  const jump = (index: number) => { newPane.scrollTop = Math.max(0, (index - 3) * rowHeight) }
  if (changes.length) jump(changes[0])
  return {
    changes: changes.length,
    move(direction: 1 | -1) {
      const current = Math.round(newPane.scrollTop / rowHeight) + 3
      const next = direction > 0 ? changes.find(index => index > current) : [...changes].reverse().find(index => index < current)
      if (next !== undefined) jump(next)
    }
  }
}

async function showFile(entry: PrDiffEntry) {
  if (!pointer) return
  const current = generation
  selectedPath = entry.path
  renderTree()
  const bar = el('div', 'bar')
  const counts = el('span')
  if (entry.additions != null) counts.append(el('span', 'plus', '+' + entry.additions), ' ', el('span', 'minus', '−' + (entry.deletions ?? 0)))
  bar.append(el('span', 'status ' + entry.status, entry.status), el('span', 'path', entry.oldPath ? entry.oldPath + ' → ' + entry.path : entry.path), counts)
  const content = el('div', 'content')
  view.replaceChildren(bar, content)
  relayout = () => {}
  if (entry.submodule) return message(content, ['Submodule change', 'The submodule commit changed. Its files are not shown here.'])
  if (entry.status === 'R' && entry.oldSha === entry.newSha) return message(content, ['Renamed without content changes', entry.oldPath + ' → ' + entry.path])
  if (entry.binary) return message(content, ['Binary file', 'Binary contents are not shown.'])
  const key = entry.oldSha + ':' + entry.newSha
  let result = versions.get(key)
  if (!result) {
    message(content, ['Loading ' + entry.path + '…'])
    try {
      result = await orca.plugin.request('probe.prDiffFile', { workspaceId: pointer.workspaceId, pr: pointer.pr, oldSha: entry.oldSha, newSha: entry.newSha })
    } catch {
      result = { ok: false, error: 'Could not read this file from the plugin worker.' }
    }
    if (current !== generation) return
    if (result.ok) versions.set(key, result)
  }
  if (selectedPath !== entry.path) return
  if (!result.ok) return message(content, [result.error], true)
  const placeholders = [describeSide('Old version', result.old), describeSide('New version', result.new)].filter(Boolean)
  if (placeholders.length) return message(content, placeholders)
  const before = result.old.kind === 'text' ? splitLines(result.old.text) : []
  const after = result.new.kind === 'text' ? splitLines(result.new.text) : []
  if (before.length + after.length > maxRows) return message(content, ['Too many lines to show side by side', before.length + ' old and ' + after.length + ' new lines.'])
  const rows = diffLines(before, after)
  content.replaceChildren()
  const diff = renderDiff(content, before, after, rows)
  if (!diff.changes) {
    bar.append(el('span', 'muted', entry.status === 'M' ? 'Only the file mode or the final newline changed' : 'No line changes'))
    return
  }
  const previous = el('button', 'action', '↑')
  const next = el('button', 'action', '↓')
  previous.title = 'Previous change'
  next.title = 'Next change'
  previous.onclick = () => diff.move(-1)
  next.onclick = () => diff.move(1)
  bar.append(el('span', 'muted', diff.changes + (diff.changes === 1 ? ' change' : ' changes')), previous, next)
}

async function load() {
  const current = ++generation
  versions.clear()
  if (!pointer) {
    files = []
    showHeader(null)
    tree.replaceChildren()
    return message(view, ['This file is not a pull request diff document.', 'Open a diff from a pull request in the Session Worktrees panel.'], true)
  }
  refresh.disabled = true
  if (!files.length) {
    showHeader(null)
    message(view, ['Loading the changed files of PR #' + pointer.pr + '…'])
  }
  let result
  try {
    result = await orca.plugin.request('probe.prDiffFiles', { workspaceId: pointer.workspaceId, pr: pointer.pr })
  } catch {
    result = { ok: false as const, error: 'Could not reach the plugin worker.' }
  }
  if (current !== generation) return
  refresh.disabled = false
  if (!result.ok) {
    files = []
    showHeader(null)
    tree.replaceChildren()
    return message(view, ['The pull request diff is unavailable.', result.error], true)
  }
  files = result.files
  showHeader(result.comparison, result.totalFiles)
  const selected = files.find(file => file.path === selectedPath) ?? files[0]
  if (!selected) {
    selectedPath = ''
    renderTree()
    return message(view, ['No changed files', ...result.comparison.notes])
  }
  await showFile(selected)
}

refresh.onclick = () => { void load() }
const documents = orca.document
if (!documents) throw new Error('The PR diff view runs only as a custom editor.')
// Replays the current document, then every rewrite: opening the same pull request again refreshes the tab.
documents.onDidChange(next => {
  const parsed = parsePointer(next.content.kind === 'text' ? next.content.text : '')
  if (parsed?.workspaceId !== pointer?.workspaceId || parsed?.pr !== pointer?.pr) {
    files = []
    selectedPath = ''
    collapsed.clear()
  }
  pointer = parsed
  void load()
})
