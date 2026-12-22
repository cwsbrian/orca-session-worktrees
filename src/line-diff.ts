// A small line diff for the pull request diff tab: Myers' algorithm in linear space, with a work
// budget so a huge rewrite degrades to "everything replaced" instead of freezing the tab.

/** One side-by-side row: indexes into the old and new lines, or -1 where that side has no line. */
export type DiffRow = { kind: 'same' | 'change' | 'del' | 'add'; left: number; right: number }

/** Lines without their terminators; a final newline does not make an extra empty line. */
export function splitLines(text: string): string[] {
  if (text === '') return []
  const lines = text.split('\n')
  if (lines[lines.length - 1] === '') lines.pop()
  return lines
}

const defaultBudget = 40_000_000

/**
 * The shortest edit script from `a` to `b` as one flag per line: `removed[i]` for lines of `a`,
 * `added[j]` for lines of `b`. Past `budget` steps the rest of that region counts as replaced.
 */
export function diffFlags(a: readonly string[], b: readonly string[], budget = defaultBudget) {
  const ids = new Map<string, number>()
  const intern = (lines: readonly string[]) => Int32Array.from(lines, line => {
    let id = ids.get(line)
    if (id === undefined) ids.set(line, id = ids.size)
    return id
  })
  const x = intern(a)
  const y = intern(b)
  const removed = new Uint8Array(x.length)
  const added = new Uint8Array(y.length)
  const size = x.length + y.length + 3
  const forward = new Int32Array(2 * size)
  const backward = new Int32Array(2 * size)
  let work = 0

  // Finds a snake in the middle of an optimal path; null when the budget ran out.
  function middle(aLo: number, aHi: number, bLo: number, bHi: number) {
    const n = aHi - aLo
    const m = bHi - bLo
    const delta = n - m
    const odd = (delta & 1) === 1
    const limit = Math.ceil((n + m) / 2)
    forward[size + 1] = 0
    backward[size + 1] = 0
    for (let d = 0; d <= limit; d++) {
      work += 2 * d + 2
      if (work > budget) return null
      for (let k = -d; k <= d; k += 2) {
        let i = k === -d || (k !== d && forward[size + k - 1] < forward[size + k + 1]) ? forward[size + k + 1] : forward[size + k - 1] + 1
        let j = i - k
        const startI = i
        const startJ = j
        while (i < n && j < m && x[aLo + i] === y[bLo + j]) { i++; j++ }
        work += i - startI
        forward[size + k] = i
        const reverse = delta - k
        if (odd && reverse >= 1 - d && reverse <= d - 1 && i + backward[size + reverse] >= n) {
          return { fromA: aLo + startI, fromB: bLo + startJ, toA: aLo + i, toB: bLo + j }
        }
      }
      for (let k = -d; k <= d; k += 2) {
        let i = k === -d || (k !== d && backward[size + k - 1] < backward[size + k + 1]) ? backward[size + k + 1] : backward[size + k - 1] + 1
        let j = i - k
        const startI = i
        const startJ = j
        while (i < n && j < m && x[aHi - 1 - i] === y[bHi - 1 - j]) { i++; j++ }
        work += i - startI
        backward[size + k] = i
        const ahead = delta - k
        if (!odd && ahead >= -d && ahead <= d && i + forward[size + ahead] >= n) {
          return { fromA: aHi - i, fromB: bHi - j, toA: aHi - startI, toB: bHi - startJ }
        }
      }
    }
    return null
  }

  const pending: number[] = [0, x.length, 0, y.length]
  while (pending.length) {
    let bHi = pending.pop()!
    let bLo = pending.pop()!
    let aHi = pending.pop()!
    let aLo = pending.pop()!
    while (aLo < aHi && bLo < bHi && x[aLo] === y[bLo]) { aLo++; bLo++ }
    while (aLo < aHi && bLo < bHi && x[aHi - 1] === y[bHi - 1]) { aHi--; bHi-- }
    const snake = aLo < aHi && bLo < bHi ? middle(aLo, aHi, bLo, bHi) : null
    if (!snake) {
      removed.fill(1, aLo, aHi)
      added.fill(1, bLo, bHi)
      continue
    }
    pending.push(aLo, snake.fromA, bLo, snake.fromB, snake.toA, aHi, snake.toB, bHi)
  }
  return { removed, added }
}

/**
 * Rows for a side-by-side view. Inside one block of changes the k-th removed line sits beside the
 * k-th added line; the longer side continues alone and the other side gets a filler row.
 */
export function diffLines(a: readonly string[], b: readonly string[], budget = defaultBudget): DiffRow[] {
  const { removed, added } = diffFlags(a, b, budget)
  const rows: DiffRow[] = []
  let i = 0
  let j = 0
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && !removed[i] && !added[j]) {
      rows.push({ kind: 'same', left: i++, right: j++ })
      continue
    }
    const fromI = i
    const fromJ = j
    while (i < a.length && removed[i]) i++
    while (j < b.length && added[j]) j++
    if (i === fromI && j === fromJ) throw new Error('The line diff is inconsistent.')
    const count = Math.max(i - fromI, j - fromJ)
    for (let k = 0; k < count; k++) {
      const left = fromI + k < i ? fromI + k : -1
      const right = fromJ + k < j ? fromJ + k : -1
      rows.push({ kind: left < 0 ? 'add' : right < 0 ? 'del' : 'change', left, right })
    }
  }
  return rows
}

/** Where two versions of one line differ: lengths of their common start and common end. */
export function commonEnds(before: string, after: string) {
  const max = Math.min(before.length, after.length)
  let start = 0
  while (start < max && before.charCodeAt(start) === after.charCodeAt(start)) start++
  let end = 0
  while (end < max - start && before.charCodeAt(before.length - 1 - end) === after.charCodeAt(after.length - 1 - end)) end++
  // Never cut a surrogate pair in half.
  const high = (code: number) => code >= 0xd800 && code <= 0xdbff
  if (start > 0 && high(before.charCodeAt(start - 1))) start--
  if (end > 0 && high(before.charCodeAt(before.length - end - 1))) end--
  return { start, end }
}
