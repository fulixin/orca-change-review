import { test, assert } from 'orca/testing'
import { page, summary, type Change } from './view'
test('empty files, original indices and remaining counts', () => {
  const f: Change = { name: 'f', before: [null,null], after: ['',384], blocks: [[0,0,0,0]], states: ['待审'] }
  assert.equal(page(f,0).kind, '新增')
  assert.equal(page(f,0).rows.length, 1)
  const modified: Change = { ...f, before: ['a\r\nx\nb',384], after: ['x\nc',384],
    blocks: [[0,1,0,0],[2,3,1,2]], states: ['接受','待审'] }
  assert.equal(summary(modified).del, 2)
  assert.equal(summary(modified).remaining.del, 1)
  assert.equal(page(modified,0).rows[0].block, 1)
  assert.equal(page(modified,0).rows[0].left?.text, 'b')
})
test('paginated additions and deletions round trip long Unicode lines', () => {
  const text = '🐋'.repeat(22000) + '\r\n' + 'z\n'.repeat(400)
  for (const add of [true, false]) {
    const f: Change = { name: 'f', before: [add ? null : text,384], after: [add ? text : null,384],
      states: ['待审'], blocks: [add ? [0,0,0,401] : [0,401,0,0]] }
    let offset: number | null = 0, value = '', pages = 0
    do {
      const chunk: ReturnType<typeof page> = page(f, offset)
      for (const r of chunk.rows) {
        assert.equal(add ? r.left : r.right, undefined)
        value += (add ? r.right : r.left)!.text
      }
      pages++
      offset = chunk.next
    } while (offset !== null)
    assert.equal(pages > 4, true)
    assert.equal(value, text)
  }
})
