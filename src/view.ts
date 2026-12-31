export type Change = {
  name: string
  before: [string | null, number | null]
  after: [string | null, number | null]
  blocks: [number, number, number, number][]
  states: string[]
}
export type Review = { id: string; rev: number; root: string; files: Change[]; journal?: boolean }
export function summary(f: Change) {
  const pending = f.states.map(s => s === '待审')
  const totals = (remaining: boolean) => f.blocks.reduce((a, [i,j,k,l], n) => {
    if (!remaining || pending[n]) {
      a.count++
      a.add += l-k
      a.del += j-i
    }
    return a
  }, { count: 0, add: 0, del: 0 })
  return { name: f.name, kind: f.before[0] === null ? '新增' : f.after[0] === null ? '删除' : '修改',
    ...totals(false), remaining: totals(true), accepted: f.states.filter(s => s === '接受').length }
}

// Mirror str.splitlines(keepends=True) used for the immutable Python block indices.
const lines = (s: string | null) => s?.match(
  /[^\n\r\v\f\x1c-\x1e\x85\u2028\u2029]*(?:\r\n|[\n\r\v\f\x1c-\x1e\x85\u2028\u2029]|$)/g,
)?.filter(Boolean) ?? []
type Cell = { number: number; text: string; continued: boolean }
export type Row = { block: number; state: string; left?: Cell; right?: Cell }
export function page(f: Change, offset: number) {
  const a = lines(f.before[0]), b = lines(f.after[0])
  const rows: Row[] = []
  const blockOffsets: { block: number; offset: number; state: string }[] = []
  const pending = f.states.includes('待审')
  const parts = (s: string | undefined) => s?.match(/[\s\S]{1,1024}/gu) ?? []
  f.blocks.forEach(([i,j,k,l], block) => {
    const state = f.states[block]
    if (pending && state !== '待审') return
    blockOffsets.push({ block, offset: rows.length, state })
    for (let x = 0; x < Math.max(1, j-i, l-k); x++) {
      const old = parts(i+x < j ? a[i+x] : undefined)
      const next = parts(k+x < l ? b[k+x] : undefined)
      for (let p = 0; p < Math.max(1, old.length, next.length); p++) {
        const cell = (number: number, text?: string) =>
          text === undefined ? undefined : { number, text, continued: p > 0 }
        rows.push({ block, state, left: cell(i+x+1, old[p]), right: cell(k+x+1, next[p]) })
      }
    }
  })
  if (!Number.isSafeInteger(offset) || offset < 0 || offset >= rows.length) throw Error('分段已变化，请刷新')
  let cost = 0, end = offset
  while (end < rows.length && end-offset < 100 && cost < 18000) {
    const r = rows[end++]
    cost += (r.left?.text.length ?? 0) + (r.right?.text.length ?? 0)
  }
  return { ...summary(f), blockOffsets, rows: rows.slice(offset, end), next: end < rows.length ? end : null, total: rows.length }
}
export type Page = ReturnType<typeof page> & { id: string; file: number; rev: number; session: string }
