import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createPrDiffReader, gitRunner, parseDiffTree, prNumber, readFileVersions } from './pr-diff.mjs'

const id = letter => letter.repeat(40)

test('parses raw and numstat records for changed, added, deleted, renamed, binary and submodule entries', () => {
  const output = [
    `:100644 100644 ${id('a')} ${id('b')} M`, 'src/changed file.txt',
    `:000000 100644 ${id('0')} ${id('c')} A`, 'added.txt',
    `:100644 000000 ${id('d')} ${id('0')} D`, 'removed.txt',
    `:100644 100644 ${id('e')} ${id('f')} R087`, 'old/name.txt', 'new/name.txt',
    `:100644 100644 ${id('1')} ${id('2')} M`, 'image.png',
    `:160000 160000 ${id('3')} ${id('4')} M`, 'vendor/module',
    '3\t1\tsrc/changed file.txt', '2\t0\tadded.txt', '0\t4\tremoved.txt', '1\t1\t', 'old/name.txt', 'new/name.txt',
    '-\t-\timage.png', '1\t1\tvendor/module', ''
  ].join('\0')
  const files = parseDiffTree(output)
  assert.deepEqual(files.map(file => [file.status, file.path, file.oldPath, file.additions, file.deletions]), [
    ['M', 'src/changed file.txt', null, 3, 1], ['A', 'added.txt', null, 2, 0], ['D', 'removed.txt', null, 0, 4],
    ['R', 'new/name.txt', 'old/name.txt', 1, 1], ['M', 'image.png', null, null, null], ['M', 'vendor/module', null, 1, 1]
  ])
  assert.deepEqual([files[1].oldSha, files[1].newSha, files[2].oldSha, files[2].newSha], [null, id('c'), id('d'), null])
  assert.equal(files[4].binary, true)
  assert.equal(files[5].submodule, true)
  assert.deepEqual(parseDiffTree(''), [])
  assert.equal(parseDiffTree('unexpected'), null)
  assert.equal(parseDiffTree(`:100644 100644 ${id('a')} ${id('b')} M\0`), null)
  assert.throws(() => prNumber('7'))
  assert.throws(() => prNumber(0))
})

async function repository(run) {
  const dir = await mkdtemp(join(tmpdir(), 'session-worktrees-pr-diff-'))
  const git = (...args) => execFileSync('/usr/bin/git', ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.com', ...args], { cwd: dir, encoding: 'utf8' }).trim()
  try {
    git('init', '-q', '-b', 'main')
    await mkdir(join(dir, 'src'))
    await writeFile(join(dir, 'src', 'keep.txt'), 'one\ntwo\nthree\n')
    await writeFile(join(dir, 'src', 'gone.txt'), 'bye\n')
    await writeFile(join(dir, 'src', 'moved.txt'), Array.from({ length: 30 }, (_, index) => 'line ' + index).join('\n') + '\n')
    git('add', '.')
    git('commit', '-q', '-m', 'base')
    const base = git('rev-parse', 'HEAD')
    git('checkout', '-q', '-b', 'feature')
    await writeFile(join(dir, 'src', 'keep.txt'), 'one\n2\nthree\nfour\n')
    await rm(join(dir, 'src', 'gone.txt'))
    git('mv', 'src/moved.txt', 'src/renamed.txt')
    await writeFile(join(dir, 'new file.txt'), 'hello\n')
    await writeFile(join(dir, 'blob.bin'), Buffer.from([1, 0, 2, 0, 3]))
    await writeFile(join(dir, 'huge.txt'), 'x'.repeat(500 * 1024))
    git('add', '-A')
    git('commit', '-q', '-m', 'feature work')
    await run({ dir, git, base, head: git('rev-parse', 'HEAD') })
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

test('compares the merge base of the pull request base with HEAD and reads each file on demand', () => repository(async ({ dir, git, base, head }) => {
  git('checkout', '-q', 'main')
  await writeFile(join(dir, 'later.txt'), 'main moved on\n')
  git('add', '.')
  git('commit', '-q', '-m', 'later on main')
  const mainTip = git('rev-parse', 'HEAD')
  git('checkout', '-q', 'feature')
  const asked = []
  const reader = createPrDiffReader({
    pullRequest: async (path, pr) => { asked.push([path, pr]); return { baseRefName: 'main', baseRefOid: mainTip, headRefOid: id('9'), state: 'OPEN', title: 'Fixture change' } }
  })
  const { comparison, files, totalFiles } = await reader.files(dir, 12)
  assert.deepEqual(asked, [[dir, 12]])
  assert.deepEqual({ ...comparison, notes: comparison.notes.length }, {
    pr: 12, title: 'Fixture change', state: 'open', branch: 'feature', head, mergeBase: base,
    baseName: 'main', baseLabel: 'main (base commit on GitHub)', baseSource: 'pr', notes: 1
  })
  assert.match(comparison.notes[0], /is not the pull request head 99999999/)
  assert.equal(totalFiles, 6)
  assert.deepEqual(files.map(file => [file.status, file.path, file.oldPath, file.binary]), [
    ['A', 'blob.bin', null, true], ['A', 'huge.txt', null, false], ['A', 'new file.txt', null, false],
    ['D', 'src/gone.txt', null, false], ['M', 'src/keep.txt', null, false], ['R', 'src/renamed.txt', 'src/moved.txt', false]
  ])
  const keep = files.find(file => file.path === 'src/keep.txt')
  assert.deepEqual([keep.additions, keep.deletions], [2, 1])
  assert.deepEqual(await reader.file(dir, keep), { old: { kind: 'text', text: 'one\ntwo\nthree\n' }, new: { kind: 'text', text: 'one\n2\nthree\nfour\n' } })
  assert.deepEqual(await reader.file(dir, files[3]), { old: { kind: 'text', text: 'bye\n' }, new: { kind: 'none' } })
  assert.deepEqual(await reader.file(dir, files[0]), { old: { kind: 'none' }, new: { kind: 'binary', size: 5 } })
  assert.deepEqual(await reader.file(dir, files[1]), { old: { kind: 'none' }, new: { kind: 'too-large', size: 512000 } })
  assert.deepEqual(await reader.file(dir, { oldSha: id('7'), newSha: null }), { old: { kind: 'unavailable' }, new: { kind: 'none' } })
  await assert.rejects(reader.file(dir, { oldSha: '--output=/tmp/x', newSha: null }), /invalid/)
  assert.equal(git('status', '--porcelain'), '')
}))

test('falls back to local refs and the default branch, and refuses to guess when no base is known', () => repository(async ({ dir, git, base, head }) => {
  const reader = pullRequest => createPrDiffReader({ pullRequest: async () => pullRequest })
  // The base commit GitHub names is not in this clone: the local branch of that name is used.
  const local = await reader({ baseRefName: 'main', baseRefOid: id('8'), headRefOid: head }).files(dir, 3)
  assert.equal(local.comparison.baseLabel, 'local branch main')
  assert.equal(local.comparison.mergeBase, base)
  assert.deepEqual(local.comparison.notes, [])
  await assert.rejects(reader({ baseRefName: 'release', baseRefOid: id('8') }).files(dir, 3), /base branch release of PR #3 is not available/)
  await assert.rejects(reader({ baseRefName: '--upload-pack=x' }).files(dir, 3), /Could not find the base branch of PR #3/)
  await assert.rejects(reader(null).files(dir, 3), /Could not find the base branch of PR #3/)

  git('update-ref', 'refs/remotes/origin/main', base)
  git('symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main')
  const fallback = await reader(null).files(dir, 3)
  assert.equal(fallback.comparison.baseSource, 'default-branch')
  assert.equal(fallback.comparison.baseLabel, 'origin/main')
  assert.match(fallback.comparison.notes[0], /did not report the base branch/)
  assert.equal(fallback.totalFiles, 6)

  // A merged pull request whose branch is already part of the base has nothing left to compare.
  const merged = await reader({ baseRefName: 'feature', headRefOid: head }).files(dir, 3)
  assert.deepEqual([merged.files, merged.totalFiles], [[], 0])
  assert.match(merged.comparison.notes[0], /nothing to compare/)
}))

test('long text that would overflow one response is replaced by a placeholder', async () => {
  const text = '\u0001'.repeat(300 * 1024)
  const run = async args => args[1] === '-s' ? String(text.length) : Buffer.from(text)
  const result = await readFileVersions(run, { oldSha: id('a'), newSha: id('b') })
  assert.equal(Buffer.byteLength(JSON.stringify(result)) < 1048576, true)
  assert.deepEqual([result.old.kind, result.new.kind].sort(), ['too-large', 'too-large'])
})

test('the pointer document is the only file written and Git never reports it', () => repository(async ({ dir, git }) => {
  const reader = createPrDiffReader()
  const pointer = { version: 1, workspaceId: 'repo::' + dir, pr: 12, openedAt: 1 }
  assert.equal(await reader.writePointer(dir, pointer), '.orca/pr-diff/PR-12.prdiff')
  assert.deepEqual(JSON.parse(await readFile(join(dir, '.orca/pr-diff/PR-12.prdiff'), 'utf8')), pointer)
  assert.equal(await readFile(join(dir, '.orca/.gitignore'), 'utf8'), '*\n')
  assert.equal(git('status', '--porcelain', '--untracked-files=all'), '')
  // Opening it again rewrites the same document and keeps the existing ignore file.
  assert.equal(await reader.writePointer(dir, { ...pointer, openedAt: 2 }), '.orca/pr-diff/PR-12.prdiff')
  assert.equal(JSON.parse(await readFile(join(dir, '.orca/pr-diff/PR-12.prdiff'), 'utf8')).openedAt, 2)
  assert.equal(git('status', '--porcelain', '--untracked-files=all'), '')
  await assert.rejects(reader.writePointer(dir, { ...pointer, pr: '12/../../x' }), /number is invalid/)
  await assert.rejects(gitRunner(join(dir, 'src')), /not a Git checkout/)
}))

test('a worktree that tracks or does not ignore .orca is left untouched', () => repository(async ({ dir, git }) => {
  const reader = createPrDiffReader()
  const pointer = { version: 1, workspaceId: 'repo::' + dir, pr: 12 }
  await mkdir(join(dir, '.orca'))
  await writeFile(join(dir, '.orca', 'orca.yaml'), 'tracked: true\n')
  git('add', '.orca/orca.yaml')
  git('commit', '-q', '-m', 'tracked orca settings')
  await assert.rejects(reader.writePointer(dir, pointer), /does not ignore \.orca/)
  assert.equal(git('status', '--porcelain', '--untracked-files=all'), '')

  git('rm', '-q', '.orca/orca.yaml')
  git('commit', '-q', '-m', 'untrack')
  await mkdir(join(dir, '.orca'), { recursive: true })
  await writeFile(join(dir, '.orca', '.gitignore'), 'types/\n')
  await assert.rejects(reader.writePointer(dir, pointer), /does not ignore \.orca/)
  assert.equal(await readFile(join(dir, '.orca', '.gitignore'), 'utf8'), 'types/\n')

  await rm(join(dir, '.orca'), { recursive: true })
  await symlink(tmpdir(), join(dir, '.orca'))
  await assert.rejects(reader.writePointer(dir, pointer), /not a plain directory/)
}))
