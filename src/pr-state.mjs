import { execFile } from 'node:child_process'
import { homedir } from 'node:os'
import { isAbsolute } from 'node:path'
import { promisify } from 'node:util'

const execGh = promisify(execFile)
const callTimeoutMs = 5000
const freshMs = 120000
const maxAgeMs = 600000
const waitBudgetMs = 1200
const maxConcurrent = 4
const maxQueuedPerRefresh = 60

const states = new Map([['OPEN', 'open'], ['MERGED', 'merged'], ['CLOSED', 'closed']])
const failedResults = ['FAILURE', 'ERROR', 'TIMED_OUT', 'ACTION_REQUIRED', 'STARTUP_FAILURE']
const pendingResults = ['PENDING', 'EXPECTED']

// Describes how to ask GitHub about Orca's linked pull request, or null when it should not be asked.
export function pullRequestTarget(linkedPR, linkedItems = [], gitPath = null) {
  const number = linkedPR?.number
  if (!Number.isSafeInteger(number) || number <= 0) return null
  if (linkedPR.state === 'merged' || linkedPR.state === 'closed') return null
  if (typeof linkedPR.url === 'string' && linkedPR.url.length <= 2048) {
    let url
    try { url = new URL(linkedPR.url) } catch { return null }
    const match = /^\/([A-Za-z0-9][\w.-]*)\/([A-Za-z0-9_.][\w.-]*)\/pull\/(\d+)\/?$/.exec(url.pathname)
    if (url.protocol !== 'https:' || url.username || url.password || !match || Number(match[3]) !== number) return null
    const host = url.host.toLowerCase()
    const repo = (host === 'github.com' ? '' : host + '/') + match[1] + '/' + match[2]
    return { key: (host + '/' + match[1] + '/' + match[2] + '#' + number).toLowerCase(), number, repo, cwd: null }
  }
  // Orca can know only the number. The repository then comes from the worktree's own remotes.
  if (linkedPR.url != null || typeof gitPath !== 'string' || !isAbsolute(gitPath)) return null
  if (!linkedItems.some(item => item?.type === 'pr' && item.provider === 'github' && item.number === number)) return null
  return { key: gitPath + '#' + number, number, repo: null, cwd: gitPath }
}

function checksStatus(rollup) {
  let failed = false
  let pending = false
  let passed = false
  // A re-run check is listed once per run. Only its newest run counts, as in `gh pr checks`.
  const latest = new Map()
  for (const [index, check] of rollup.entries()) {
    const name = check?.name ?? check?.context
    const key = typeof name === 'string' ? JSON.stringify([check.workflowName ?? null, name]) : index
    const known = latest.get(key)
    if (!known || String(check?.startedAt ?? '') >= String(known?.startedAt ?? '')) latest.set(key, check)
  }
  for (const check of latest.values()) {
    const result = typeof check?.state === 'string' ? check.state
      : check?.status === 'COMPLETED' ? check.conclusion : 'PENDING'
    if (failedResults.includes(result)) failed = true
    else if (pendingResults.includes(result)) pending = true
    else if (result === 'SUCCESS') passed = true
  }
  return failed ? 'failure' : pending ? 'pending' : passed ? 'success' : 'neutral'
}

export function parsePullRequestState(output, number) {
  let data
  try { data = JSON.parse(output) } catch { return null }
  const state = states.get(data?.state)
  if (!state || data.number !== number || !Array.isArray(data.statusCheckRollup)) return null
  return { state, checks: checksStatus(data.statusCheckRollup) }
}

export async function readPullRequestState(target, exec = execGh) {
  if (!Number.isSafeInteger(target?.number) || target.number <= 0 || (!target.repo && !target.cwd)) return null
  try {
    const args = ['pr', 'view', String(target.number), '--json', 'number,state,statusCheckRollup']
    if (target.repo) args.push('--repo', target.repo)
    // Orca started from the Dock does not have the Homebrew directories on PATH.
    const PATH = [process.env.PATH, '/opt/homebrew/bin', '/usr/local/bin'].filter(Boolean).join(':')
    const { stdout } = await exec('gh', args, {
      cwd: target.cwd || homedir(), timeout: callTimeoutMs, maxBuffer: 1024 * 1024,
      env: { ...process.env, PATH, GH_PROMPT_DISABLED: '1', GH_NO_UPDATE_NOTIFIER: '1', GIT_TERMINAL_PROMPT: '0', NO_COLOR: '1' }
    })
    return parsePullRequestState(stdout, target.number)
  } catch {
    return null
  }
}

// Keeps the last GitHub answer per pull request. `fresh` never starts a process;
// `refresh` does, a few at a time, and waits only a short while for the answers.
export function createPullRequestReader(read = readPullRequestState, { now = Date.now, waitMs = waitBudgetMs } = {}) {
  const cache = new Map()
  const waiting = []
  let active = 0

  async function limited(task) {
    if (active >= maxConcurrent) await new Promise(resolve => waiting.push(resolve))
    else active++
    try { return await task() }
    finally {
      // A finished call hands its slot straight to the next waiting one.
      const next = waiting.shift()
      if (next) next()
      else active--
    }
  }

  function check(target, entry) {
    entry.request = limited(() => read(target)).catch(() => null).then(value => {
      // A failed check keeps the previous answer, and is not repeated until it is due again.
      entry.checkedAt = now()
      if (value) Object.assign(entry, { value, confirmedAt: entry.checkedAt })
      entry.request = null
    })
    return entry.request
  }

  return {
    fresh(key) {
      const entry = cache.get(key)
      // When gh stops answering, an old answer gives way to Orca's value again.
      if (!entry?.value || (entry.value.state !== 'merged' && entry.confirmedAt + maxAgeMs <= now())) return null
      return entry.value
    },
    // Starts every due check, and waits a short while for those in `awaited` only.
    async refresh(awaited, others = []) {
      const time = now()
      for (const [key, entry] of cache) {
        if (!entry.request && entry.seenAt + maxAgeMs <= time) cache.delete(key)
      }
      const requests = []
      let started = 0
      const wanted = new Map([...awaited, ...others].filter(Boolean).map(target => [target.key, target]))
      const awaitedKeys = new Set(awaited.filter(Boolean).map(target => target.key))
      for (const target of wanted.values()) {
        let entry = cache.get(target.key)
        if (!entry) cache.set(target.key, entry = { value: null, confirmedAt: null, checkedAt: null, request: null, seenAt: time })
        entry.seenAt = time
        if (entry.request) {
          if (awaitedKeys.has(target.key)) requests.push(entry.request)
          continue
        }
        // A merged pull request cannot change again.
        if (entry.value?.state !== 'merged' && (entry.checkedAt === null || entry.checkedAt + freshMs <= time) &&
          started < maxQueuedPerRefresh) {
          started++
          const request = check(target, entry)
          if (awaitedKeys.has(target.key)) requests.push(request)
        }
      }
      if (!requests.length) return
      let timer
      await Promise.race([Promise.all(requests), new Promise(resolve => { timer = setTimeout(resolve, waitMs) })])
      clearTimeout(timer)
    }
  }
}
