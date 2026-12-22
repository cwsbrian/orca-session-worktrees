// DOM-free helpers of the PR diff tab, so they can be tested in Node.
import type { PrDiffEntry, PrDiffPointer, PrDiffSide } from './protocol'

export type TreeFolder = {
  /** One or more path segments: a chain of folders with a single child folder is shown as one row. */
  name: string
  path: string
  folders: TreeFolder[]
  files: { name: string; entry: PrDiffEntry }[]
}

export function parsePointer(text: string): PrDiffPointer | null {
  try {
    const value = JSON.parse(text)
    if (value?.version !== 1 || typeof value.workspaceId !== 'string' || !value.workspaceId) return null
    if (!Number.isSafeInteger(value.pr) || value.pr < 1) return null
    return { version: 1, workspaceId: value.workspaceId, pr: value.pr }
  } catch {
    return null
  }
}

/** Changed files as a folder tree: folders first, both sorted by name. */
export function compactTree(entries: readonly PrDiffEntry[]): TreeFolder {
  const root: TreeFolder = { name: '', path: '', folders: [], files: [] }
  const folders = new Map<string, TreeFolder>([['', root]])
  for (const entry of entries) {
    const parts = entry.path.split('/')
    const name = parts.pop() ?? entry.path
    let parent = root
    let path = ''
    for (const part of parts) {
      path = path ? path + '/' + part : part
      let folder = folders.get(path)
      if (!folder) {
        folder = { name: part, path, folders: [], files: [] }
        folders.set(path, folder)
        parent.folders.push(folder)
      }
      parent = folder
    }
    parent.files.push({ name, entry })
  }
  const byName = (a: { name: string }, b: { name: string }) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0
  const tidy = (folder: TreeFolder): TreeFolder => {
    let current = folder
    while (current !== root && current.files.length === 0 && current.folders.length === 1) {
      const only = current.folders[0]
      current = { ...only, name: current.name + '/' + only.name }
    }
    current.folders = current.folders.map(tidy).sort(byName)
    current.files.sort(byName)
    return current
  }
  return tidy(root)
}

function size(bytes: number) {
  return bytes >= 1048576 ? (bytes / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(bytes / 1024)) + ' KB'
}

/** Why one side of a file cannot be shown as text; an empty string when it can. */
export function describeSide(label: string, side: PrDiffSide): string {
  if (side.kind === 'binary') return label + ': binary file (' + size(side.size) + '), not shown.'
  if (side.kind === 'too-large') return label + ': too large to show (' + size(side.size) + ').'
  if (side.kind === 'unavailable') return label + ': not available in this worktree’s Git objects.'
  return ''
}
