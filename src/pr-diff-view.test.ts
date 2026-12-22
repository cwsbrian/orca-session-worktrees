import { assert, test } from 'orca/testing'
import { compactTree, describeSide, parsePointer } from './pr-diff-view'
import type { PrDiffEntry } from './protocol'

const entry = (path: string, status: PrDiffEntry['status'] = 'M'): PrDiffEntry => ({
  path, oldPath: null, status, additions: 1, deletions: 0, binary: false, submodule: false, oldSha: null, newSha: null
})

test('changed files form a folder tree with single-child folder chains joined', () => {
  const tree = compactTree([
    entry('src/app/screens/home/index.tsx'), entry('src/app/screens/home/Card.tsx', 'A'),
    entry('src/app/util.ts'), entry('README.md'), entry('docs/guide/setup.md', 'D')
  ])
  assert.deepEqual(tree.files.map(file => file.name), ['README.md'])
  assert.deepEqual(tree.folders.map(folder => [folder.name, folder.path]), [['docs/guide', 'docs/guide'], ['src/app', 'src/app']])
  const app = tree.folders[1]
  assert.deepEqual(app.files.map(file => file.name), ['util.ts'])
  assert.deepEqual(app.folders.map(folder => [folder.name, folder.path]), [['screens/home', 'src/app/screens/home']])
  assert.deepEqual(app.folders[0].files.map(file => [file.name, file.entry.status]), [['Card.tsx', 'A'], ['index.tsx', 'M']])
  assert.deepEqual(compactTree([]), { name: '', path: '', folders: [], files: [] })
})

test('only a well-formed pointer document is accepted', () => {
  assert.deepEqual(parsePointer('{"version":1,"workspaceId":"repo::/path","pr":137,"openedAt":5}'), { version: 1, workspaceId: 'repo::/path', pr: 137 })
  for (const text of ['', 'not json', '{"version":2,"workspaceId":"w","pr":1}', '{"version":1,"workspaceId":"","pr":1}', '{"version":1,"workspaceId":"w","pr":"1"}', '{"version":1,"workspaceId":"w","pr":0}', 'null']) {
    assert.equal(parsePointer(text), null)
  }
})

test('a side that cannot be shown as text says why', () => {
  assert.equal(describeSide('Old version', { kind: 'text', text: 'x' }), '')
  assert.equal(describeSide('Old version', { kind: 'none' }), '')
  assert.equal(describeSide('New version', { kind: 'binary', size: 20480 }), 'New version: binary file (20 KB), not shown.')
  assert.equal(describeSide('New version', { kind: 'too-large', size: 3 * 1048576 }), 'New version: too large to show (3.0 MB).')
  assert.ok(describeSide('Old version', { kind: 'unavailable' }).startsWith('Old version: not available'))
})
