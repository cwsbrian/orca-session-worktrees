import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createPullRequestReader, parsePullRequestState, pullRequestTarget, readPullRequestState } from './pr-state.mjs'

const url = 'https://github.com/Example/Repo/pull/7'
const open = { number: 7, state: 'open', url }
const answer = (state, statusCheckRollup = [], number = 7) => JSON.stringify({ number, state, statusCheckRollup })
const run = (status, conclusion = '') => ({ __typename: 'CheckRun', status, conclusion })
const target = pullRequestTarget(open)

test('only an unsettled GitHub pull request with a valid number is re-checked', () => {
  assert.deepEqual(target, { key: 'github.com/example/repo#7', number: 7, repo: 'Example/Repo', cwd: null })
  assert.equal(pullRequestTarget({ ...open, state: 'unknown' }).repo, 'Example/Repo')
  assert.equal(pullRequestTarget({ ...open, url: 'https://github.example.com/a/b/pull/7' }).repo, 'github.example.com/a/b')
  for (const state of ['merged', 'closed']) assert.equal(pullRequestTarget({ ...open, state }), null)
  for (const number of ['7', 7.5, 0, -7, null, '7; rm -rf /']) assert.equal(pullRequestTarget({ ...open, number }), null)
  for (const other of [
    'https://gitlab.com/group/project/-/merge_requests/7', 'http://github.com/Example/Repo/pull/7',
    'https://github.com/Example/Repo/pull/8', 'https://github.com/-flag/Repo/pull/7', 'not a url'
  ]) assert.equal(pullRequestTarget({ ...open, url: other }), null)
  assert.equal(pullRequestTarget(null), null)
})

test('a pull request known only by number uses the local worktree, and only for a GitHub link', () => {
  const linked = { number: 7, state: 'unknown' }
  const github = [{ type: 'pr', provider: 'github', number: 7 }]
  assert.deepEqual(pullRequestTarget(linked, github, '/work/tree'), { key: '/work/tree#7', number: 7, repo: null, cwd: '/work/tree' })
  assert.equal(pullRequestTarget(linked, github, null), null)
  assert.equal(pullRequestTarget(linked, github, 'relative/tree'), null)
  assert.equal(pullRequestTarget(linked, [{ type: 'pr', provider: 'gitlab', number: 7 }], '/work/tree'), null)
  assert.equal(pullRequestTarget(linked, [], '/work/tree'), null)
})

test('GitHub state and checks are mapped to the values Orca uses', () => {
  assert.deepEqual(parsePullRequestState(answer('MERGED'), 7), { state: 'merged', checks: 'neutral' })
  assert.deepEqual(parsePullRequestState(answer('CLOSED', [run('COMPLETED', 'SKIPPED')]), 7), { state: 'closed', checks: 'neutral' })
  assert.equal(parsePullRequestState(answer('OPEN', [run('COMPLETED', 'SUCCESS'), run('COMPLETED', 'SKIPPED')]), 7).checks, 'success')
  assert.equal(parsePullRequestState(answer('OPEN', [run('COMPLETED', 'SUCCESS'), run('IN_PROGRESS')]), 7).checks, 'pending')
  assert.equal(parsePullRequestState(answer('OPEN', [run('IN_PROGRESS'), run('COMPLETED', 'FAILURE')]), 7).checks, 'failure')
  assert.equal(parsePullRequestState(answer('OPEN', [{ __typename: 'StatusContext', state: 'ERROR' }]), 7).checks, 'failure')
  assert.equal(parsePullRequestState(answer('OPEN', [{ __typename: 'StatusContext', state: 'PENDING' }]), 7).checks, 'pending')
  assert.equal(parsePullRequestState(answer('OPEN', [{ __typename: 'StatusContext', state: 'SUCCESS' }]), 7).checks, 'success')
  assert.equal(parsePullRequestState(answer('OPEN', [run('COMPLETED', 'CANCELLED'), run('COMPLETED', 'SUCCESS')]), 7).checks, 'success')
  const rerun = (conclusion, startedAt) => ({ ...run('COMPLETED', conclusion), workflowName: 'CI', name: 'test', startedAt })
  const older = rerun('FAILURE', '2026-01-01T10:00:00Z')
  assert.equal(parsePullRequestState(answer('OPEN', [older, rerun('SUCCESS', '2026-01-01T11:00:00Z')]), 7).checks, 'success')
  assert.equal(parsePullRequestState(answer('OPEN', [rerun('SUCCESS', '2026-01-01T09:00:00Z'), older]), 7).checks, 'failure')
  assert.equal(parsePullRequestState(answer('OPEN', [older, { ...rerun('SUCCESS', '2026-01-01T11:00:00Z'), name: 'lint' }]), 7).checks, 'failure')
})

test('unexpected output is rejected', () => {
  for (const output of ['', 'not json', 'null', '[]', answer('DRAFT'), answer('constructor'), answer('OPEN', null),
    answer('OPEN', [], 8), JSON.stringify({ number: 7, state: 'OPEN' })]) {
    assert.equal(parsePullRequestState(output, 7), null)
  }
})

test('gh is called with an argument list, a timeout and the repository from the link', async () => {
  const calls = []
  const exec = async (...args) => { calls.push(args); return { stdout: answer('MERGED') } }
  assert.deepEqual(await readPullRequestState(target, exec), { state: 'merged', checks: 'neutral' })
  const [file, args, options] = calls[0]
  assert.equal(file, 'gh')
  assert.deepEqual(args, ['pr', 'view', '7', '--json', 'number,state,statusCheckRollup', '--repo', 'Example/Repo'])
  assert.equal(options.timeout, 5000)
  assert.equal(options.shell, undefined)
  assert.equal(options.env.GH_PROMPT_DISABLED, '1')
  assert.ok(options.env.PATH.includes('/opt/homebrew/bin'))

  await readPullRequestState({ key: '/work/tree#7', number: 7, repo: null, cwd: '/work/tree' }, exec)
  assert.deepEqual(calls[1][1], ['pr', 'view', '7', '--json', 'number,state,statusCheckRollup'])
  assert.equal(calls[1][2].cwd, '/work/tree')
})

test('a missing, logged out, slow or confused gh gives no answer, and bad targets never reach it', async () => {
  const failing = error => async () => { throw Object.assign(new Error('gh failed'), error) }
  assert.equal(await readPullRequestState(target, failing({ code: 'ENOENT' })), null)
  assert.equal(await readPullRequestState(target, failing({ code: 1, stderr: 'gh auth login' })), null)
  assert.equal(await readPullRequestState(target, failing({ killed: true, signal: 'SIGTERM' })), null)
  assert.equal(await readPullRequestState(target, async () => ({ stdout: '<html>' })), null)
  const never = async () => { throw new Error('gh must not run') }
  const calls = []
  const counting = async (...args) => { calls.push(args); return { stdout: answer('OPEN') } }
  for (const bad of [null, { ...target, number: '7' }, { ...target, number: 7.5 }, { number: 7, repo: null, cwd: null }]) {
    assert.equal(await readPullRequestState(bad, counting), null)
  }
  assert.deepEqual(calls, [])
  assert.equal(await readPullRequestState(null, never), null)
})

test('answers are cached, a failure keeps the last answer, and merged is never asked again', async () => {
  let time = 1000
  let next = { state: 'open', checks: 'failure' }
  const reads = []
  const reader = createPullRequestReader(async asked => { reads.push(asked.key); return next }, { now: () => time })
  assert.equal(reader.fresh(target.key), null)
  await reader.refresh([target, target, null])
  assert.deepEqual(reader.fresh(target.key), { state: 'open', checks: 'failure' })
  await reader.refresh([target])
  assert.equal(reads.length, 1)

  time += 120000
  next = null
  await reader.refresh([target])
  assert.equal(reads.length, 2)
  assert.deepEqual(reader.fresh(target.key), { state: 'open', checks: 'failure' })
  await reader.refresh([target])
  assert.equal(reads.length, 2)

  // gh has now given no answer for ten minutes, so Orca's value is used again.
  time += 480000
  await reader.refresh([target])
  assert.equal(reads.length, 3)
  assert.equal(reader.fresh(target.key), null)

  time += 120000
  next = { state: 'merged', checks: 'success' }
  await reader.refresh([target])
  assert.deepEqual(reader.fresh(target.key), { state: 'merged', checks: 'success' })
  time += 300000
  await reader.refresh([target])
  assert.equal(reads.length, 4)
  assert.deepEqual(reader.fresh(target.key), { state: 'merged', checks: 'success' })
})

test('a reader that throws is treated as no answer', async () => {
  const reader = createPullRequestReader(async () => { throw new Error('unexpected') })
  await reader.refresh([target])
  assert.equal(reader.fresh(target.key), null)
})

test('checks run a few at a time and slow ones finish after the wait without being started twice', async () => {
  const targets = Array.from({ length: 11 }, (_, index) => pullRequestTarget({ ...open, number: index + 1, url: 'https://github.com/a/b/pull/' + (index + 1) }))
  const releases = []
  let active = 0
  let most = 0
  let started = 0
  const reader = createPullRequestReader(async () => {
    started++
    most = Math.max(most, ++active)
    await new Promise(resolve => releases.push(resolve))
    active--
    return { state: 'merged', checks: 'neutral' }
  }, { waitMs: 10 })
  await reader.refresh(targets)
  assert.equal(started, 4)
  assert.equal(reader.fresh(targets[0].key), null)
  await reader.refresh(targets)
  assert.equal(started, 4)
  while (started < targets.length || active) {
    releases.shift()?.()
    await new Promise(resolve => setImmediate(resolve))
  }
  assert.equal(most, 4)
  assert.equal(started, targets.length)
  await reader.refresh(targets)
  assert.ok(targets.every(asked => reader.fresh(asked.key)?.state === 'merged'))
  assert.equal(started, targets.length)
})

test('only the page\'s pull requests are waited for, the rest of the list is checked in the background', async () => {
  const [page, other] = [1, 2].map(number => pullRequestTarget({ ...open, number, url: 'https://github.com/a/b/pull/' + number }))
  let release
  const reader = createPullRequestReader(async asked => {
    if (asked === other) await new Promise(resolve => { release = resolve })
    return { state: 'merged', checks: 'neutral' }
  }, { waitMs: 60000 })
  await reader.refresh([page], [page, other])
  assert.equal(reader.fresh(page.key).state, 'merged')
  assert.equal(reader.fresh(other.key), null)
  release()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(reader.fresh(other.key).state, 'merged')
})
