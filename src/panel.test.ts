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
  onclick?: (event: { detail: number }) => void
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
  click(detail = 1) { if (!this.disabled) this.onclick?.({ detail }) }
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

async function mount(states = ['待审'], journal = false) {
  const body = new Element()
  const task = {
    id: 'current', rev: 2, root: '/demo', task: 'demo', pending: 1, events: [], journal,
    files: states.map((state, i) => ({
      name: String(i), states: [state], before: ['a'], after: ['b'], blocks: [[0,1,0,1]],
    })),
  }
  const decisions: unknown[] = []
  let finish!: (result: string) => void
  let failGet = false
  async function request(_: string, q: { op: string; id: string }) {
    if (_ === 'enrollment') {
      assert.equal(String(q), 'status')
      return { enabled: false, state: '已关闭' }
    }
    if (q.op === 'list') return JSON.stringify({ items: [task], total: 1 })
    if (q.op === 'get') {
      if (failGet) {
        failGet = false
        throw Error('读取失败')
      }
      return JSON.stringify(q.id === 'reverse'
        ? { ...task, id: q.id, task: '回滚 · demo', files: [task.files[0]] }
        : task)
    }
    decisions.push(q)
    return new Promise<string>(resolve => { finish = resolve })
  }
  const source = readFileSync(new URL('./panel.ts', import.meta.url), 'utf8')
  runInNewContext(stripTypeScriptTypes(source), {
    document: { head: new Element(), body, createElement: () => new Element() },
    Option: Element, orca: { plugin: { request } },
  })
  const find = (label: string) => body.find(e => e.textContent === label)
  await tick()
  assert.equal(!!find('开启本次监听'), true)
  find('demo')!.click()
  await tick()
  return {
    find, decisions, task, body,
    respond(value: object, loseRead = false) {
      failGet = loseRead
      finish(JSON.stringify(value))
    },
  }
}

for (const [label, op] of [
  ['接受全部待审', 'accept'], ['接受本段', 'accept'],
  ['拒绝全部待审', 'reject'], ['创建回滚审查', 'rollback'],
]) {
  test(label + ' submits once, can reload after failure, and clears stale prompts', async () => {
    const { find, decisions, task, respond, body } = await mount(['待审', '接受'])
    find('拒绝本段')!.click()
    const action = find(label)!
    action.click()
    assert.equal(body.querySelector('aside.confirm'), undefined)
    assert.equal(find('取消'), undefined)
    assert.equal(find('确认'), undefined)
    assert.equal(action.disabled, true)
    action.click()
    find('接受全部待审')!.click()
    assert.equal(decisions.length, 1)
    const scope = label === '接受本段' ? { file: 0, block: 0 } : {}
    assert.equal(JSON.stringify(decisions[0]), JSON.stringify({ op, id: 'current', rev: 2, ...scope }))
    respond({ error: '基线冲突' })
    await tick()
    assert.equal(!!find('Error: 基线冲突'), true)
    find('重新加载审查')!.click()
    await tick()
    assert.equal(find(label)!.disabled, false)
    assert.equal(decisions.length, 1)
    find(label)!.click()
    assert.equal(decisions.length, 2)
    if (op === 'rollback') {
      respond({ id: 'reverse' }, true)
      await tick()
      find('重新加载审查')!.click()
      await tick()
      assert.equal(!!find('回滚 · demo'), true)
      assert.equal(find('创建回滚审查')!.disabled, true)
      find('接受全部待审')!.click(2)
    } else {
      task.files[0].states[0] = op === 'reject' ? '拒绝' : '接受'
      task.rev++
      respond({ id: task.id, pending: 0 })
      await tick()
      for (const name of ['接受本段', '接受全部待审', '拒绝全部待审']) {
        assert.equal(find(name)!.disabled, true)
        find(name)!.click()
      }
    }
    assert.equal(decisions.length, 2)
  })
}

test('file decisions, hunk rejection and recovery still require confirmation', async () => {
  const { find, decisions } = await mount()
  assert.equal(find('创建回滚审查')!.disabled, true)
  for (const label of ['接受本文件', '拒绝本段', '拒绝本文件']) {
    find(label)!.click()
    assert.equal(!!find('确认'), true)
    find('取消')!.click()
    assert.equal(decisions.length, 0)
  }
  const interrupted = await mount(['待审'], true)
  interrupted.find('恢复中断前的文件')!.click()
  assert.equal(!!interrupted.find('确认'), true)
  assert.equal(interrupted.decisions.length, 0)
})
