import { assert, test } from 'orca/testing'
import { commonEnds, diffFlags, diffLines, splitLines } from './line-diff'

function longestCommon(a: string[], b: string[]) {
  const table = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0))
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) table[i][j] = a[i] === b[j] ? table[i + 1][j + 1] + 1 : Math.max(table[i + 1][j], table[i][j + 1])
  }
  return table[0][0]
}

// A small deterministic generator, so a failure can be reproduced.
function random(seed: number) {
  return () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296
}

test('the line diff is a shortest edit script that rebuilds both sides', () => {
  const next = random(7)
  for (let round = 0; round < 400; round++) {
    const line = () => 'line ' + Math.floor(next() * 6)
    const a = Array.from({ length: Math.floor(next() * 14) }, line)
    const b = Array.from({ length: Math.floor(next() * 14) }, line)
    const rows = diffLines(a, b)
    assert.deepEqual(rows.filter(row => row.left >= 0).map(row => a[row.left]), a)
    assert.deepEqual(rows.filter(row => row.right >= 0).map(row => b[row.right]), b)
    const same = rows.filter(row => row.kind === 'same')
    assert.ok(same.every(row => a[row.left] === b[row.right]))
    assert.equal(same.length, longestCommon(a, b), JSON.stringify([a, b]))
  }
})

test('a block of changes pairs removed and added lines and fills the shorter side', () => {
  const rows = diffLines(['keep', 'old 1', 'old 2', 'old 3', 'end'], ['keep', 'new 1', 'end', 'tail'])
  assert.deepEqual(rows, [
    { kind: 'same', left: 0, right: 0 },
    { kind: 'change', left: 1, right: 1 },
    { kind: 'del', left: 2, right: -1 },
    { kind: 'del', left: 3, right: -1 },
    { kind: 'same', left: 4, right: 2 },
    { kind: 'add', left: -1, right: 3 }
  ])
  assert.deepEqual(diffLines([], ['a', 'b']).map(row => row.kind), ['add', 'add'])
  assert.deepEqual(diffLines(['a'], []).map(row => row.kind), ['del'])
  assert.deepEqual(diffLines([], []), [])
})

test('a file of several thousand lines stays fast, with scattered edits or rewritten completely', () => {
  const before = Array.from({ length: 6000 }, (_, index) => 'const value' + (index % 900) + ' = compute(' + index + ')')
  const after = before.flatMap((line, index) => index % 97 === 0 ? [line + ' // edited', 'inserted ' + index] : index % 211 === 0 ? [] : [line])
  let started = Date.now()
  const rows = diffLines(before, after)
  assert.ok(Date.now() - started < 1500, 'scattered edits took ' + (Date.now() - started) + ' ms')
  assert.equal(rows.filter(row => row.left >= 0).length, before.length)
  assert.equal(rows.filter(row => row.right >= 0).length, after.length)
  assert.ok(rows.filter(row => row.kind === 'same').length > 5800)

  const rewritten = Array.from({ length: 6000 }, (_, index) => 'entirely different ' + index)
  started = Date.now()
  const replaced = diffLines(before, rewritten)
  assert.ok(Date.now() - started < 3000, 'a full rewrite took ' + (Date.now() - started) + ' ms')
  assert.equal(replaced.length, 6000)
  assert.ok(replaced.every(row => row.kind === 'change'))
})

test('past the work budget the remaining region counts as replaced instead of blocking', () => {
  const a = Array.from({ length: 400 }, (_, index) => 'a' + (index % 7))
  const b = Array.from({ length: 400 }, (_, index) => 'b' + (index % 5 === 0 ? 'a' + (index % 7) : index))
  const { removed, added } = diffFlags(['first', ...a, 'last'], ['first', ...b, 'last'], 50)
  assert.equal(removed[0] + added[0] + removed[401] + added[401], 0)
  assert.ok(removed.subarray(1, 401).every(flag => flag === 1))
  assert.ok(added.subarray(1, 401).every(flag => flag === 1))
})

test('lines split without a trailing empty line, and changed text is located inside a line', () => {
  assert.deepEqual(splitLines(''), [])
  assert.deepEqual(splitLines('a\nb\n'), ['a', 'b'])
  assert.deepEqual(splitLines('a\n\nb'), ['a', '', 'b'])
  assert.deepEqual(splitLines('\n'), [''])
  assert.deepEqual(commonEnds('const a = 1;', 'const b = 1;'), { start: 6, end: 5 })
  assert.deepEqual(commonEnds('same', 'same'), { start: 4, end: 0 })
  assert.deepEqual(commonEnds('abc', 'abcabc'), { start: 3, end: 0 })
  assert.deepEqual(commonEnds('x😀y', 'x😁y'), { start: 1, end: 1 })
})
