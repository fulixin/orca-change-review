import { assert, test } from 'orca/testing'
import { readFileSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
import { runInNewContext } from 'node:vm'
import { setImmediate as tick } from 'node:timers/promises'

// Minimal DOM for the HTML entry. Worker responses are delayed until explicitly settled.
class Element {
  children: Element[] = []
  parent?: Element
  id = ''
  textContent = ''
  className = ''
  disabled = false
  onclick?: (event: { detail: number }) => void
  append(child: Element | string) {
    if (typeof child === 'string') return
    child.parent = this
    this.children.push(child)
  }
  replaceChildren() { this.children = [] }
  remove() {
    if (this.parent) this.parent.children = this.parent.children.filter(e => e !== this)
  }
  add() {}
  setAttribute() {}
  removeAttribute() {}
  scrollIntoView() {}
  click(detail = 1) { if (!this.disabled) this.onclick?.({ detail }) }
  find(match: (el: Element) => boolean): Element | undefined {
    if (match(this)) return this
    for (const child of this.children) {
      const found = child.find(match)
      if (found) return found
    }
  }
}

type Request = Record<string, unknown>
async function mount(editor: boolean, journal = false) {
  const body = new Element()
  const calls: Request[] = []
  const replies: ((r: object) => void)[] = []
  const handlers = new Map<string, (data: unknown) => void>()
  const on = (event: string, callback: (data: unknown) => void) => handlers.set(event, callback)
  const file = { kind: '修改', name: 'src/demo.ts', count: 2, add: 2, del: 1,
    accepted: 0, remaining: { count: 2, add: 2, del: 1 } }
  const completed = { ...file, name: 'closed.ts', count: 1, accepted: 1,
    remaining: { count: 0, add: 0, del: 0 } }
  const task = { id: 'current', rev: 2, root: '/demo', task: 'demo', pending: 2, journal, files: [file, completed] }
  const page = { ...file, root: task.root, id: task.id, file: 0, rev: 2, session: 'abc',
    count: 2, next: null, total: 2,
    blockOffsets: [{ block: 0, offset: 0, state: '待审' }, { block: 1, offset: 1, state: '待审' }],
    rows: [
      { state: '待审', block: 0, left: { number: 1, text: '<old>', continued: false },
        right: { number: 1, text: 'new', continued: false } },
      { state: '待审', block: 1, left: { number: 2, text: 'before', continued: false },
        right: { number: 2, text: 'after', continued: false } },
    ] }
  function request(_: string, q: Request) {
    if (q.op === 'list') return JSON.stringify({ items: [task], total: 1 })
    if (q.op === 'summary') return JSON.stringify(task)
    calls.push(q)
    return new Promise<string>(resolve => replies.push(r => resolve(JSON.stringify(r))))
  }
  const source = readFileSync(new URL(editor ? './editor.ts' : './panel.ts', import.meta.url), 'utf8')
  runInNewContext(stripTypeScriptTypes(source.replace(/^import type .*$/m, '')), {
    document: { head: new Element(), body, createElement: () => new Element(),
      getElementById: (id: string) => body.find(e => e.id === id) },
    Option: Element, orca: { on, plugin: { request, on },
      document: { onDidChange: (cb: () => void) => on('document', cb) } },
  })
  const emit = (name: string, data?: unknown) => handlers.get(name)?.(data)
  emit('workspace.changed', { context: { workspaceId: 'folder:bot' } })
  const find = (label: string) => body.find(e => e.textContent === label)
  await tick()
  if (editor) {
    emit('document', { content: { kind: 'text', text: 'a'.repeat(48) } })
    replies.shift()!(page)
    calls.length = 0
  } else find('demo')!.click()
  await tick()
  return { calls, find, replies, emit, page, body, file }
}

test('sidebar shows the pending-file summary and targets the current Bot', async () => {
  const { calls, find, body } = await mount(false)
  for (const label of ['demo.ts', 'src/demo.ts', '+2', '−1', '1 个文件待审',
    '全部撤销', '全部保留', '‹›']) assert.equal(!!find(label), true)
  assert.equal(find('closed.ts'), undefined)
  assert.equal(find('1 块'), undefined)
  body.find(e => e.className === 'file-row')!.click()
  assert.equal(calls[0].op, 'open')
  assert.equal(calls[0].workspaceId, 'folder:bot')
})

for (const { label, op, editor, journal = false, block } of [
  { label: '全部保留', op: 'accept', editor: false },
  { label: '全部撤销', op: 'reject', editor: false },
  { label: '恢复中断前的文件', op: 'recover', editor: false, journal: true },
  { label: '保留', op: 'accept', editor: true },
  { label: '撤销', op: 'reject', editor: true },
  { label: 'Y', op: 'accept', editor: true, block: 1 },
  { label: 'N', op: 'reject', editor: true, block: 0 },
]) {
  test(label + ' is single click and rejects repeat input', async () => {
    const { calls, find, replies, body } = await mount(editor, journal)
    const blockElement = block === undefined ? undefined : body.find(e => e.id === 'block-' + block)
    const control = blockElement ? blockElement.find(e => e.textContent === label)! : find(label)!
    control.click()
    control.click()
    control.click(2)
    assert.equal(calls.length, 1)
    assert.equal(calls[0].op, op)
    assert.equal(calls[0].block, block)
    assert.equal(calls[0].file, editor ? 0 : undefined)
    assert.equal(calls[0].rev, 2)
    replies.shift()!({ error: '基线冲突' })
    await tick()
    assert.equal(!!find('Error: 基线冲突'), true)
    assert.equal(!!find('重新加载审查'), true)
  })
}

test('editor shows the unified review and block navigation, then ignores late data after Bot switch', async () => {
  const { calls, find, replies, emit, page, body } = await mount(true)
  assert.equal(!!find('demo.ts'), true)
  assert.equal(!!find('src'), true)
  assert.equal(!!find('变更已完成，请确认是否采纳。'), true)
  assert.equal(!!body.find(e => e.className === 'deleted'), true)
  assert.equal(!!body.find(e => e.className === 'added'), true)
  assert.equal(body.find(e => e.className === 'row'), undefined)
  assert.equal(!!find('1 / 2'), true)
  assert.equal(find('↑ 上一处')?.disabled, true)
  assert.equal(find('下一处 ↓')?.disabled, false)
  assert.equal(!!find('<old>'), true)
  find('下一处 ↓')!.click()
  await tick()
  assert.equal(calls[0].op, 'page')
  assert.equal(calls[0].offset, 1)
  replies.shift()!({ ...page, rows: [page.rows[1]] })
  await tick()
  assert.equal(!!find('2 / 2'), true)
  assert.equal(find('↑ 上一处')?.disabled, false)
  find('Y')!.click()
  emit('reviewChanged', 'current')
  replies.shift()!({ rev: 3 })
  await tick()
  assert.equal(calls[1].op, 'accept')
  assert.equal(calls[1].block, 1)
  assert.equal(calls[2].op, 'page')
  replies.shift()!({ ...page, rev: 3, remaining: { count: 1, add: 1, del: 0 },
    blockOffsets: [{ block: 0, offset: 0, state: '待审' }], rows: [page.rows[0]], total: 1 })
  await tick()
  assert.equal(!!find('保留'), true)
  assert.equal(!!find('1 / 2'), true)
  emit('reviewChanged', 'current')
  await tick()
  assert.equal(calls[3].op, 'page')
  emit('workspace.changed', { context: null })
  replies.shift()!(page)
  await tick()
  assert.equal(find('<old>'), undefined)
  assert.equal(!!find('请在变更审查中选择文件'), true)
})

test('sidebar updates counts and opens a rollback proposal without applying it', async () => {
  const { emit, find, calls, replies, file } = await mount(false)
  file.accepted = 1
  file.remaining.count = 0
  file.remaining.add = 0
  file.remaining.del = 0
  emit('reviewChanged', 'current')
  await tick()
  assert.equal(!!find('0 个文件待审'), true)
  assert.equal(find('全部保留')?.disabled, true)
  assert.equal(find('src/demo.ts'), undefined)
  find('创建回滚审查')!.click()
  assert.equal(calls[0].op, 'rollback')
  replies.shift()!({ id: 'reverse' })
  await tick()
  assert.equal(calls.length, 1)
})
