import { assert, test } from 'orca/testing'
import { readFileSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
import { runInNewContext } from 'node:vm'
import { setImmediate as tick } from 'node:timers/promises'

// Minimal DOM for the HTML entry. Worker responses are delayed until explicitly settled.
class Element {
  children: Element[] = []
  parent?: Element
  textContent = ''
  className = ''
  disabled = false
  onclick?: () => void
  append(...children: (Element | string)[]) {
    for (const child of children) this.attach(child)
  }
  attach(child: Element | string) {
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
  click() { if (!this.disabled) this.onclick?.() }
  querySelector(selector: string) {
    assert.equal(selector, 'aside.confirm')
    return this.find(e => e.className === 'confirm')
  }
  find(match: (el: Element) => boolean): Element | undefined {
    if (match(this)) return this
    for (const child of this.children) {
      const found = child.find(match)
      if (found) return found
    }
  }
}

test('batch accept skips confirmation, locks until settled and recovers without replay', async () => {
  const body = new Element()
  const task = {
    id: 'current', rev: 2, root: '/demo', task: 'demo', pending: 1, events: [],
    files: [{ name: 'a', states: ['待审'], before: ['a'], after: ['b'], blocks: [[0,1,0,1]] }],
  }
  const decisions: unknown[] = []
  let finish!: (result: string) => void
  async function request(_: string, q: { op: string }) {
    if (_ === 'enrollment') {
      assert.equal(String(q), 'status')
      return { enabled: false, state: '已关闭' }
    }
    if (q.op === 'list') return JSON.stringify({ items: [task], total: 1 })
    if (q.op === 'get') return JSON.stringify(task)
    decisions.push(q)
    return new Promise<string>(resolve => { finish = resolve })
  }
  const source = readFileSync(new URL('./panel.ts', import.meta.url), 'utf8')
  runInNewContext(stripTypeScriptTypes(source), {
    document: { head: new Element(), body, createElement: () => new Element() },
    Option: Element, orca: { plugin: { request } },
  })
  const find = (label: string) => body.find(e => e.textContent === label)
  const all = () => find('接受全部待审')!
  await tick()
  assert.equal(!!find('开启本次监听'), true)
  find('demo')!.click()
  await tick()
  for (const label of ['接受本段', '接受本文件', '拒绝本段', '拒绝本文件', '拒绝全部待审']) {
    find(label)!.click()
    assert.equal(!!find('确认'), true)
    find('取消')!.click()
    assert.equal(decisions.length, 0)
  }
  find('拒绝全部待审')!.click()
  all().click()
  assert.equal(find('取消'), undefined)
  assert.equal(find('确认'), undefined)
  assert.equal(body.querySelector('aside.confirm'), undefined)
  assert.equal(all().disabled, true)
  all().click()
  assert.equal(decisions.length, 1)
  finish(JSON.stringify({ error: '基线冲突' }))
  await tick()
  assert.equal(!!find('Error: 基线冲突'), true)
  find('重新加载审查')!.click()
  await tick()
  assert.equal(all().disabled, false)
  assert.equal(decisions.length, 1)
  all().click()
  assert.equal(find('确认'), undefined)
  assert.equal(find('取消'), undefined)
  assert.equal(decisions.length, 2)
  for (const q of decisions)
    assert.equal(JSON.stringify(q), JSON.stringify({ op: 'accept', id: task.id, rev: 2 }))
  task.files[0].states[0] = '接受'
  task.rev++
  finish(JSON.stringify({ id: task.id, accepted: 1, pending: 0 }))
  await tick()
  assert.equal(all().disabled, true)
  all().click()
  assert.equal(decisions.length, 2)
  assert.equal(find('拒绝全部待审'), undefined)
  find('创建回滚审查')!.click()
  assert.equal(!!find('确认'), true)
  assert.equal(!!find('取消'), true)
})
