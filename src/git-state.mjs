import { execFile } from 'node:child_process'
import { lstat } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import { promisify } from 'node:util'

const exec = promisify(execFile)
const cacheMs = 5000
const pageBudgetMs = 1200
const batchSize = 8

export function parseGitStatus(output) {
  if (!output.endsWith('\0')) return null
  const records = output.slice(0, -1).split('\0')
  if (!records[0].startsWith('# branch.oid ') || !records[1]?.startsWith('# branch.head ')) return null

  const detached = records[1] === '# branch.head (detached)'
  let tracking = detached ? { kind: 'detached' } : { kind: 'no-upstream' }
  const changes = { files: 0, staged: 0, unstaged: 0, untracked: 0, conflicted: 0 }
  for (let index = 2; index < records.length; index++) {
    const record = records[index]
    if (record.startsWith('# branch.upstream ')) {
      tracking = { kind: 'unknown' }
    } else if (record.startsWith('# branch.ab ')) {
      const match = /^# branch\.ab \+(\d+) -(\d+)$/.exec(record)
      if (match) {
        const ahead = Number(match[1])
        const behind = Number(match[2])
        if (Number.isSafeInteger(ahead) && Number.isSafeInteger(behind)) tracking = { kind: 'tracked', ahead, behind }
      }
    } else if (record.startsWith('1 ') || record.startsWith('2 ')) {
      changes.files++
      if (record[2] !== '.') changes.staged++
      if (record[3] !== '.') changes.unstaged++
      if (record.startsWith('2 ')) {
        if (!records[++index]) return null
      }
    } else if (record.startsWith('? ')) {
      changes.files++
      changes.untracked++
    } else if (record.startsWith('u ')) {
      changes.files++
      changes.conflicted++
    } else if (!record.startsWith('# ')) {
      return null
    }
  }
  return { ...changes, tracking }
}

export async function readGitState(path, deadline = Date.now() + pageBudgetMs) {
  if (typeof path !== 'string' || !isAbsolute(path)) return null
  const gitDir = join(path, '.git')
  try {
    const marker = await lstat(gitDir)
    if (!marker.isDirectory() && !marker.isFile()) return null
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')))
    Object.assign(env, { GIT_OPTIONAL_LOCKS: '0', GIT_NO_LAZY_FETCH: '1', GIT_ALLOW_PROTOCOL: '', GIT_TERMINAL_PROMPT: '0' })
    const run = async args => {
      const timeout = Math.min(450, deadline - Date.now())
      if (timeout <= 0) throw new Error('Git status deadline reached.')
      return exec('/usr/bin/git', [
        '--no-optional-locks', '--git-dir=' + gitDir, '--work-tree=' + path,
        '-c', 'core.fsmonitor=false', '-c', 'core.hooksPath=/dev/null', ...args
      ], { cwd: path, env, timeout, maxBuffer: 1024 * 1024 })
    }

    // A clean filter can execute an external program while Git compares a file.
    try {
      await run(['config', '--name-only', '--get-regexp', '^filter\\..*\\.(clean|process)$'])
      return null
    } catch (error) {
      if (error.code !== 1 || error.stderr || error.stdout) return null
    }
    const { stdout } = await run([
      'status', '--porcelain=v2', '-z', '--branch', '--ahead-behind',
      '--untracked-files=all', '--renames', '--ignore-submodules=dirty'
    ])
    return parseGitStatus(stdout)
  } catch {
    return null
  }
}

export function createGitStateReader(read = readGitState) {
  const cache = new Map()
  return async function readPage(rows) {
    const now = Date.now()
    const deadline = now + pageBudgetMs
    for (const [key, entry] of cache) {
      if (entry.until <= now) cache.delete(key)
    }
    const paths = [...new Set(rows.map(row => row.gitPath).filter(Boolean))]
    const result = new Map()
    async function readPath(path) {
      let entry = cache.get(path)
      if (!entry && Date.now() < deadline) {
        entry = { until: Date.now() + cacheMs, request: read(path, deadline) }
        cache.set(path, entry)
      }
      if (entry) result.set(path, await entry.request)
    }
    for (let offset = 0; offset < paths.length; offset += batchSize) {
      await Promise.all(paths.slice(offset, offset + batchSize).map(readPath))
    }
    return result
  }
}
