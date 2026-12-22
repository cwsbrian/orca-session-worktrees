import { execFile } from 'node:child_process'
import { lstat, mkdir, stat, writeFile } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import { promisify } from 'node:util'

const exec = promisify(execFile)
const objectId = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/
const branchName = /^(?!-)(?!.*\.\.)(?!.*\/\/)[A-Za-z0-9._/+@-]{1,200}$/
const ghCandidates = ['/opt/homebrew/bin/gh', '/usr/local/bin/gh', '/usr/bin/gh']
// Old and new text travel in one response that must stay under Orca's 1 MiB limit.
const sideLimitBytes = 384 * 1024
const responseLimitBytes = 960 * 1024
const fileListLimit = 3000

export const pointerDirectory = '.orca/pr-diff'
export const pointerExtension = '.prdiff'

export function prNumber(value) {
  if (!Number.isSafeInteger(value) || value < 1 || value > 999999999) throw new Error('The pull request number is invalid.')
  return value
}

const short = id => id.slice(0, 8)

/** Runs Git in exactly this worktree, without hooks, locks, fetches or prompts. */
export async function gitRunner(path) {
  if (typeof path !== 'string' || !isAbsolute(path)) throw new Error('The worktree path is invalid.')
  const gitDir = join(path, '.git')
  const marker = await lstat(gitDir).catch(() => null)
  if (!marker || (!marker.isDirectory() && !marker.isFile())) throw new Error('The worktree is not a Git checkout.')
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')))
  Object.assign(env, { GIT_OPTIONAL_LOCKS: '0', GIT_NO_LAZY_FETCH: '1', GIT_ALLOW_PROTOCOL: '', GIT_TERMINAL_PROMPT: '0' })
  return async (args, { maxBuffer = 1024 * 1024, encoding = 'utf8' } = {}) => (await exec('/usr/bin/git', [
    '--no-optional-locks', '--git-dir=' + gitDir, '--work-tree=' + path,
    '-c', 'core.fsmonitor=false', '-c', 'core.hooksPath=/dev/null', ...args
  ], { cwd: path, env, timeout: 8000, maxBuffer, encoding })).stdout
}

/** Asks GitHub for the pull request's base and head; null when gh is missing or fails. */
export async function readPullRequest(path, pr) {
  let executable = 'gh'
  for (const candidate of ghCandidates) {
    if (await stat(candidate).then(entry => entry.isFile(), () => false)) { executable = candidate; break }
  }
  try {
    const { stdout } = await exec(executable, [
      'pr', 'view', String(prNumber(pr)), '--json', 'baseRefName,baseRefOid,headRefOid,state,title'
    ], { cwd: path, timeout: 8000, maxBuffer: 262144, env: { ...process.env, GH_PROMPT_DISABLED: '1', NO_COLOR: '1' } })
    const value = JSON.parse(stdout)
    return value && typeof value === 'object' ? value : null
  } catch {
    return null
  }
}

/**
 * Chooses what to compare: the merge base of the pull request's base branch and HEAD, with HEAD.
 * The base comes from GitHub; the repository default branch is the fallback. Nothing is fetched.
 */
export async function resolveComparison(run, pullRequest, pr) {
  const resolve = async rev => {
    try {
      const id = (await run(['rev-parse', '--verify', '--quiet', '--end-of-options', rev + '^{commit}'])).trim()
      return objectId.test(id) ? id : null
    } catch { return null }
  }
  const head = await resolve('HEAD')
  if (!head) throw new Error('The worktree has no commit to compare.')
  const branch = await run(['symbolic-ref', '--short', '-q', 'HEAD']).then(value => value.trim(), () => '')
  const notes = []
  const candidates = []
  let baseName = ''
  let baseSource = 'pr'
  if (pullRequest && typeof pullRequest.baseRefName === 'string' && branchName.test(pullRequest.baseRefName)) {
    baseName = pullRequest.baseRefName
    if (typeof pullRequest.baseRefOid === 'string' && objectId.test(pullRequest.baseRefOid)) {
      candidates.push({ rev: pullRequest.baseRefOid, label: baseName + ' (base commit on GitHub)' })
    }
    candidates.push({ rev: 'refs/remotes/origin/' + baseName, label: 'origin/' + baseName })
    candidates.push({ rev: 'refs/heads/' + baseName, label: 'local branch ' + baseName })
  } else {
    const ref = await run(['symbolic-ref', '-q', 'refs/remotes/origin/HEAD']).then(value => value.trim(), () => '')
    const name = ref.startsWith('refs/remotes/origin/') ? ref.slice('refs/remotes/origin/'.length) : ''
    if (!branchName.test(name)) {
      throw new Error('Could not find the base branch of PR #' + pr + ': GitHub (gh) did not answer and the repository has no default branch (origin/HEAD).')
    }
    baseName = name
    baseSource = 'default-branch'
    candidates.push({ rev: ref, label: 'origin/' + name })
    notes.push('GitHub (gh) did not report the base branch of this pull request. Comparing with the repository default branch origin/' + name + ', which can differ from the real base.')
  }
  let base = null
  for (const candidate of candidates) {
    const id = await resolve(candidate.rev)
    if (id) { base = { id, label: candidate.label }; break }
  }
  if (!base) throw new Error('The base branch ' + baseName + ' of PR #' + pr + ' is not available in this worktree. Fetch it, then reopen the diff.')
  let mergeBase
  try { mergeBase = (await run(['merge-base', base.id, head])).trim() } catch { mergeBase = '' }
  if (!objectId.test(mergeBase)) throw new Error('HEAD and ' + base.label + ' have no common commit, so there is no merge base to compare with.')
  const prHead = pullRequest && typeof pullRequest.headRefOid === 'string' && objectId.test(pullRequest.headRefOid) ? pullRequest.headRefOid : null
  if (prHead && prHead !== head) {
    notes.push('Local HEAD ' + short(head) + ' is not the pull request head ' + short(prHead) + ' on GitHub (unpushed or unpulled commits). This diff shows local HEAD.')
  }
  if (mergeBase === head) notes.push('HEAD is already contained in ' + base.label + ', so there is nothing to compare.')
  return {
    pr, title: typeof pullRequest?.title === 'string' ? pullRequest.title.slice(0, 200) : '',
    state: typeof pullRequest?.state === 'string' ? pullRequest.state.toLowerCase().slice(0, 20) : '',
    branch: branch.slice(0, 200), head, mergeBase, baseName, baseLabel: base.label, baseSource, notes
  }
}

/** Parses `git diff-tree -r -z -M --raw --numstat` output; null when it is not that format. */
export function parseDiffTree(output) {
  const tokens = output.split('\0')
  if (tokens.pop() !== '') return output === '' ? [] : null
  const files = []
  const byPath = new Map()
  let index = 0
  while (index < tokens.length && tokens[index].startsWith(':')) {
    const match = /^:(\d{6}) (\d{6}) ([0-9a-f]+) ([0-9a-f]+) ([A-Z])\d*$/.exec(tokens[index++])
    if (!match) return null
    const [, oldMode, newMode, oldId, newId, letter] = match
    const moved = letter === 'R' || letter === 'C'
    const first = tokens[index++]
    const second = moved ? tokens[index++] : undefined
    if (first === undefined || (moved && second === undefined)) return null
    const file = {
      path: moved ? second : first, oldPath: letter === 'R' ? first : null,
      status: letter === 'A' || letter === 'C' ? 'A' : letter === 'D' ? 'D' : letter === 'R' ? 'R' : 'M',
      additions: null, deletions: null, binary: false,
      submodule: oldMode === '160000' || newMode === '160000',
      oldSha: letter === 'A' || letter === 'C' || /^0+$/.test(oldId) ? null : oldId,
      newSha: letter === 'D' || /^0+$/.test(newId) ? null : newId
    }
    files.push(file)
    byPath.set(file.path, file)
  }
  while (index < tokens.length) {
    const match = /^(-|\d+)\t(-|\d+)\t([\s\S]*)$/.exec(tokens[index++])
    if (!match) return null
    let path = match[3]
    if (path === '') {
      // A rename is written as an empty path followed by the old and the new one.
      path = tokens[index + 1]
      index += 2
    }
    const file = byPath.get(path)
    if (!file) return null
    if (match[1] === '-' || match[2] === '-') file.binary = true
    else { file.additions = Number(match[1]); file.deletions = Number(match[2]) }
  }
  return files
}

export async function listChangedFiles(run, comparison) {
  if (!objectId.test(comparison.mergeBase) || !objectId.test(comparison.head)) throw new Error('The comparison is invalid.')
  if (comparison.mergeBase === comparison.head) return { files: [], totalFiles: 0 }
  const output = await run([
    'diff-tree', '-r', '-z', '-M', '--raw', '--numstat', '--no-abbrev', '--no-ext-diff', '--no-textconv',
    '--end-of-options', comparison.mergeBase, comparison.head
  ], { maxBuffer: 32 * 1024 * 1024 })
  const all = parseDiffTree(output)
  if (!all) throw new Error('Git returned a file list in an unexpected format.')
  let files = all.slice(0, fileListLimit)
  while (files.length > 1 && Buffer.byteLength(JSON.stringify(files)) > responseLimitBytes) files = files.slice(0, Math.floor(files.length / 2))
  return { files, totalFiles: all.length }
}

async function readSide(run, id) {
  if (id == null) return { kind: 'none' }
  if (typeof id !== 'string' || !objectId.test(id)) throw new Error('The file version is invalid.')
  try {
    const size = Number((await run(['cat-file', '-s', id])).trim())
    if (!Number.isSafeInteger(size)) return { kind: 'unavailable' }
    if (size > sideLimitBytes) return { kind: 'too-large', size }
    const bytes = await run(['cat-file', 'blob', id], { encoding: 'buffer', maxBuffer: sideLimitBytes + 1024 })
    // Git's own rule: a NUL byte near the start means binary.
    if (bytes.subarray(0, 8000).includes(0)) return { kind: 'binary', size }
    return { kind: 'text', text: bytes.toString('utf8') }
  } catch {
    return { kind: 'unavailable' }
  }
}

/** Old and new contents of one changed file, each as text or as a placeholder that says why not. */
export async function readFileVersions(run, { oldSha = null, newSha = null }) {
  const result = { old: await readSide(run, oldSha), new: await readSide(run, newSha) }
  // Escaping can inflate text beyond the per-side limit; drop the larger side first.
  for (const side of [result.old.text?.length >= (result.new.text?.length ?? 0) ? 'old' : 'new', 'old', 'new']) {
    if (Buffer.byteLength(JSON.stringify(result)) <= responseLimitBytes) break
    if (result[side].kind === 'text') result[side] = { kind: 'too-large', size: Buffer.byteLength(result[side].text) }
  }
  return result
}

async function realDirectory(path) {
  const entry = await lstat(path).catch(error => { if (error.code === 'ENOENT') return null; throw error })
  if (!entry) await mkdir(path)
  else if (!entry.isDirectory()) throw new Error('The .orca folder of the worktree is not a plain directory.')
}

/**
 * Writes the small document the diff tab opens. It is the only file this plugin writes into a
 * worktree, and it is refused unless Git ignores it, so `git status` stays clean.
 */
export async function writePointer(run, path, pointer) {
  const relative = pointerDirectory + '/PR-' + prNumber(pointer.pr) + pointerExtension
  const ignored = () => run(['check-ignore', '-q', '--', relative]).then(() => true, error => {
    if (error.code === 1) return false
    throw new Error('Could not check whether Git ignores the diff pointer.')
  })
  await realDirectory(join(path, '.orca'))
  if (!(await ignored())) {
    const tracked = await run(['ls-files', '-z', '--', '.orca'])
    const ignoreFile = join(path, '.orca', '.gitignore')
    if (tracked || await lstat(ignoreFile).then(() => true, () => false)) {
      throw new Error('Git does not ignore .orca/ in this worktree, so the diff tab would leave git status dirty.')
    }
    await writeFile(ignoreFile, '*\n', { flag: 'wx' })
    if (!(await ignored())) throw new Error('Git does not ignore .orca/ in this worktree, so the diff tab would leave git status dirty.')
  }
  await realDirectory(join(path, pointerDirectory))
  const target = join(path, relative)
  const existing = await lstat(target).catch(() => null)
  if (existing && !existing.isFile()) throw new Error('The diff pointer path is not a plain file.')
  await writeFile(target, JSON.stringify(pointer, null, 2) + '\n')
  return relative
}

export function createPrDiffReader({ runner = gitRunner, pullRequest = readPullRequest } = {}) {
  return {
    async writePointer(path, pointer) {
      return writePointer(await runner(path), path, pointer)
    },
    async files(path, pr) {
      const run = await runner(path)
      const comparison = await resolveComparison(run, await pullRequest(path, pr), prNumber(pr))
      return { comparison, ...(await listChangedFiles(run, comparison)) }
    },
    async file(path, versions) {
      return readFileVersions(await runner(path), versions)
    }
  }
}
