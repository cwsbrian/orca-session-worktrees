import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createGitStateReader, parseGitStatus, readGitState } from './git-state.mjs'

const headers = ['# branch.oid fixture', '# branch.head feature']
const status = (...records) => parseGitStatus([...headers, ...records, ''].join('\0'))

test('counts status records, including a staged rename and a file changed on both sides of the index', () => {
  assert.deepEqual(status(
    '1 MM N... 100644 100644 100644 a b changed.txt',
    '2 R. N... 100644 100644 100644 a b R100 new.txt', '? old name.txt',
    '1 .M N... 100644 100644 100644 a b unstaged.txt',
    '? untracked\nname.txt',
    'u UU N... 100644 100644 100644 100644 a b c conflict.txt'
  ), { files: 5, staged: 2, unstaged: 2, untracked: 1, conflicted: 1, tracking: { kind: 'no-upstream' } })
  assert.equal(parseGitStatus(headers.join('\0')), null)
})

test('reports local ahead and behind counts separately from a clean checkout', () => {
  const clean = status('# branch.upstream origin/feature', '# branch.ab +2 -3')
  assert.equal(clean.files, 0)
  assert.deepEqual(clean.tracking, { kind: 'tracked', ahead: 2, behind: 3 })
  assert.deepEqual(status('# branch.upstream origin/missing').tracking, { kind: 'unknown' })
  assert.deepEqual(status().tracking, { kind: 'no-upstream' })
  assert.deepEqual(parseGitStatus('# branch.oid fixture\0# branch.head (detached)\0').tracking, { kind: 'detached' })
})

test('reads an exact Git root without refreshing its index or treating a nested folder as a worktree', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'session-worktrees-git-'))
  const git = (...args) => execFileSync('/usr/bin/git', args, { cwd: dir })
  try {
    assert.equal(await readGitState(dir), null)
    git('init', '-q')
    const clean = await readGitState(dir)
    assert.equal(clean.files, 0)
    assert.equal(clean.tracking.kind, 'no-upstream')
    await writeFile(join(dir, 'staged.txt'), 'staged\n')
    await writeFile(join(dir, 'untracked.txt'), 'untracked\n')
    git('add', 'staged.txt')
    await writeFile(join(dir, 'staged.txt'), 'new worktree contents\n')
    const indexPath = join(dir, '.git', 'index')
    const index = await readFile(indexPath)
    assert.deepEqual(await readGitState(dir), {
      files: 2, staged: 1, unstaged: 1, untracked: 1, conflicted: 0, tracking: { kind: 'no-upstream' }
    })
    assert.deepEqual(await readFile(indexPath), index)

    const nested = join(dir, 'nested')
    await mkdir(nested)
    assert.equal(await readGitState(nested), null)
    assert.equal(await readGitState(join(dir, 'missing')), null)
    git('config', 'filter.fixture.clean', 'false')
    assert.equal(await readGitState(dir), null)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('reads and caches only rows with exact Git paths, including rows with no live worker', async () => {
  const reads = []
  const state = status('# branch.upstream origin/feature', '# branch.ab +3 -0')
  const read = createGitStateReader(async path => {
    reads.push(path)
    return state
  })
  const rows = [{ gitPath: '/completed', dispatchStatus: 'completed', relatedSessions: 0 }, { gitPath: null }]
  assert.equal((await read(rows)).get('/completed'), state)
  assert.equal((await read(rows)).get('/completed'), state)
  assert.deepEqual(reads, ['/completed'])
})
