type Entry = {
  id: string
  root: string
  task: string
  source: string
  time: number
  rev: number
}
type Item = Entry & {
  pending: number
  accepted: number
  rejected: number
  interrupted: boolean
}
type FileChange = {
  name: string
  before: [string | null, number | null]
  after: [string | null, number | null]
  blocks: [number, number, number, number][]
  states: string[]
}
type Detail = Entry & {
  files: FileChange[]
  journal?: unknown
  events: [number, string, [number, number][]][]
}
type Page = { items: Item[]; total: number }
const style = document.createElement('style')
style.textContent = `
*{box-sizing:border-box}
body{margin:0;font:13px/1.55 system-ui;color:var(--orca-foreground);background:var(--orca-background);overflow-wrap:anywhere}
main{padding:12px} header,nav{display:flex;gap:6px;align-items:center;flex-wrap:wrap;margin:7px 0}
h2{font-size:16px;margin:8px 0}h3{font-size:13px;margin:14px 0 6px}
small{display:block;opacity:.76;font-size:11px} strong{flex:1}
button,select,article,details{color:inherit;background:var(--orca-card);border:1px solid var(--orca-border,#8885);border-radius:7px;padding:5px 9px;max-width:100%}
button,select,summary{cursor:pointer;font:inherit}
button:disabled{opacity:.5;cursor:default}
button:enabled:hover,summary:hover{filter:brightness(1.12);text-decoration:underline}
button:focus-visible{outline:2px solid #539bf5}
button.card{text-align:left;width:100%;margin:4px 0;padding:10px}
button.yes{background:#176647;color:white}button.no{color:var(--red)}
body{--red:#b12632;--green:#126542}.dark body{--red:#ff9eaa;--green:#82dfac}
article,details{margin:10px 0;padding:9px}summary{font-weight:600}
section{margin:10px -5px;border-top:1px solid #8884}
.row{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr)}
pre{margin:0;white-space:pre-wrap;tab-size:2;font:12px/1.65 var(--orca-font-mono,monospace);padding:2px 5px;unicode-bidi:plaintext}
.minus{background:#ed455321;color:var(--red)}.plus{background:#22b67121;color:var(--green)}
mark{background:#ed45534a;color:inherit}.plus mark{background:#22b6714a}
aside{background:#d7941922;padding:10px;border-radius:8px;margin:8px 0}
main[aria-busy=true]{opacity:.6;pointer-events:none}
`
document.head.append(style)
const root = document.createElement('main')
const controls = document.createElement('main')
document.body.append(controls, root)
let changing = false
async function enrollment(action = 'status') {
  if (changing) return
  changing = true
  controls.replaceChildren()
  node(controls, 'small', '正在核对 Bot 追加状态…')
  try {
    const { enabled, state } = await orca.plugin.request('enrollment', action) as {
      enabled: boolean; state: string
    }
    controls.replaceChildren()
    if (state === '登记中') setTimeout(() => void enrollment(), 750)
    const bar = node(controls, 'header')
    node(bar, 'strong', 'Bot 追加' + state)
    button(bar, '刷新状态', () => void enrollment())
    if (enabled) button(bar, '关闭追加', () => void enrollment('disable'))
    else button(bar, '开启本次监听', () => {
      controls.replaceChildren()
      node(controls, 'aside', '允许监听本机 Bot 目录并向新 Bot 的 SOUL.md 追加审查规则？关闭面板后仍监听，重启插件后关闭。已写入的规则会保留。')
      button(controls, '取消', () => void enrollment())
      button(controls, '确认开启', () => void enrollment('enable'), 'yes')
    })
    if (state === '未启动' || state === '待检查')
      node(controls, 'small', '请检查正式安装路径、Bot 目录和权限。')
  } catch {
    controls.replaceChildren()
    node(controls, 'small', '无法确认 Bot 追加状态')
    button(controls, '重试', () => void enrollment())
  } finally {
    changing = false
  }
}
function node(parent: HTMLElement, tag: string, text = '', cls = '') {
  const e = document.createElement(tag)
  e.textContent = text
  e.className = cls
  parent.append(e)
  return e
}
function button(p: HTMLElement, label: string, act: () => void, cls = '') {
  const el = node(p, 'button', label, cls) as HTMLButtonElement
  el.onclick = () => {
    if (!busy && !el.disabled) act()
  }
  return el
}
let busy = false,
  historyTab = false,
  split = false,
  offset = 0,
  active = '',
  project = ''
const date = (t: number) =>
  new Date(t * 1000).toLocaleString('zh-CN', { hour12: false })
async function request<T>(
  op: string,
  data: Record<string, string | number> = {},
): Promise<T> {
  const value = JSON.parse(
    String(await orca.plugin.request('review', { op, ...data })),
  )
  if (value.error) throw Error(value.error)
  return value
}
async function refresh(id = '', run?: () => Promise<string>) {
  if (busy) return
  busy = true
  root.setAttribute('aria-busy', 'true')
  try {
    active = run ? await run() : id
    if (active) detail(await request<Detail>('get', { id: active }))
    else list(await request<Page>('list', { offset }))
  } catch (e) {
    root.replaceChildren()
    node(root, 'aside', String(e))
    if (id && run) button(root, '重新加载审查', () => refresh(id))
    button(root, '重新加载队列', () => refresh())
  } finally {
    busy = false
    root.removeAttribute('aria-busy')
  }
}
function list(page: Page) {
  root.replaceChildren()
  const top = node(root, 'header')
  node(top, 'strong', '变更审查')
  button(top, '刷新', () => refresh())
  const nav = node(root, 'nav')
  for (const tab of [false, true])
    button(
      nav,
      tab ? '历史' : '待审',
      () => {
        historyTab = tab
        list(page)
      },
      tab === historyTab ? 'yes' : '',
    )
  const select = document.createElement('select')
  nav.append(select)
  const projects = [...new Set(page.items.map((t) => t.root))]
  if (!projects.includes(project)) project = ''
  for (const p of ['', ...projects])
    select.add(new Option(p || '本页全部项目', p, false, p === project))
  select.onchange = () => {
    project = select.value
    list(page)
  }
  let count = 0
  for (const path of projects) {
    if (project && project !== path) continue
    const items = page.items.filter(
      (t) => t.root === path && (historyTab ? t.rev || !t.pending : t.pending),
    )
    if (!items.length) continue
    node(root, 'h3', path)
    for (const t of items) {
      count++
      const card = button(root, t.task, () => refresh(t.id), 'card')
      node(card, 'small', date(t.time) + ' · ' + t.source)
      node(
        card,
        'small',
        t.interrupted
          ? '写入中断 · 请恢复'
          : `待审 ${t.pending}　接受 ${t.accepted}　拒绝 ${t.rejected}`,
      )
    }
  }
  if (!count)
    node(
      root,
      'aside',
      historyTab ? '本页没有历史记录' : '本页暂无待审改动。提交后点击刷新。',
    )
  const foot = node(root, 'nav')
  if (offset)
    button(foot, '上一页', () => {
      offset -= 50
      refresh()
    })
  if (offset + 50 < page.total)
    button(foot, '下一页', () => {
      offset += 50
      refresh()
    })
  node(foot, 'small', `共 ${page.total} 项 · 每页 50 项`)
}
const lines = (s: string | null) =>
  s
    ?.match(
      /[^\n\r\v\f\x1c-\x1e\x85\u2028\u2029]*(?:\r\n|[\n\r\v\f\x1c-\x1e\x85\u2028\u2029]|$)/g,
    )
    ?.filter(Boolean) ?? []
function line(
  p: HTMLElement,
  s: string | undefined,
  other: string | undefined,
  num: number,
  plus: boolean,
) {
  if (s === undefined) {
    if (split) node(p, 'div')
    return
  }
  const a = Array.from(s),
    b = Array.from(other ?? '')
  let l = 0,
    r = 0
  while (l < a.length && a[l] === b[l]) l++
  while (r < Math.min(a.length, b.length) - l && a.at(-1 - r) === b.at(-1 - r))
    r++
  const el = node(
    p,
    'pre',
    num + (plus ? ' + ' : ' − '),
    plus ? 'plus' : 'minus',
  )
  const visible = (v: string[]) =>
    v.join('').replaceAll('\r', '␍').replaceAll('\n', '↵')
  el.append(visible(a.slice(0, l)))
  node(el, 'mark', visible(a.slice(l, a.length - r)))
  el.append(visible(a.slice(a.length - r)))
}
function detail(t: Detail) {
  root.replaceChildren()
  const top = node(root, 'header')
  button(top, '‹ 队列', () => refresh())
  button(top, split ? '切换统一视图' : '切换分栏', () => {
    split = !split
    detail(t)
  })
  button(top, '刷新', () => refresh(t.id))
  node(root, 'small', t.root)
  node(root, 'h2', t.task)
  node(root, 'small', date(t.time) + ' · ' + t.source)
  node(root, 'small', t.id)
  function action(
    p: HTMLElement,
    label: string,
    op: string,
    file?: number,
    block?: number,
  ) {
    button(
      p,
      label,
      () => {
        root.querySelector('aside.confirm')?.remove()
        const ask = node(
          p,
          'aside',
          label +
            '？' +
            (op === 'reject'
              ? '只更新记录。'
              : op === 'rollback'
                ? '生成新的待审任务。'
                : '将修改项目磁盘文件。'),
          'confirm',
        )
        button(ask, '取消', () => ask.remove())
        button(
          ask,
          '确认',
          () =>
            refresh('', async () => {
              const data: Record<string, string | number> = {
                id: t.id,
                rev: t.rev,
              }
              if (file !== undefined) data.file = file
              if (block !== undefined) data.block = block
              return (await request<Item>(op, data)).id
            }),
          'yes',
        )
      },
      op === 'accept' ? 'yes' : op === 'reject' ? 'no' : '',
    )
  }
  function choices(
    p: HTMLElement,
    scope: string,
    file?: number,
    block?: number,
  ) {
    const bar = node(p, 'nav')
    action(bar, '接受' + scope, 'accept', file, block)
    action(bar, '拒绝' + scope, 'reject', file, block)
  }
  if (t.journal) {
    action(root, '恢复中断前的文件', 'recover')
    return
  }
  const states = t.files.flatMap((f) => f.states)
  const pending = states.includes('待审')
  const batch = node(root, 'nav')
  const acceptAll = button(batch, '接受全部待审', () => {
    root.querySelector('aside.confirm')?.remove()
    acceptAll.disabled = true
    // Reload from the worker after a decision. Never replay a failed request.
    void refresh(t.id, async () =>
      (await request<Item>('accept', { id: t.id, rev: t.rev })).id,
    )
  }, 'yes')
  acceptAll.disabled = !pending
  if (pending) action(batch, '拒绝全部待审', 'reject')
  if (states.includes('接受')) action(root, '创建回滚审查', 'rollback')
  node(
    root,
    'h3',
    `${t.files.length} 个文件 · ${states.filter((s) => s === '待审').length} 段待审`,
  )
  t.files.forEach((f, n) => {
    const box = node(root, 'details') as HTMLDetailsElement
    box.open = n === 0
    const a = lines(f.before[0]),
      b = lines(f.after[0])
    const title = node(
      box,
      'summary',
      (f.before[0] === null ? '新增 ' : f.after[0] === null ? '删除 ' : '') +
        f.name,
    )
    node(
      title,
      'span',
      ' +' + f.blocks.reduce((sum, [, , k, l]) => sum + l - k, 0),
      'plus',
    )
    node(
      title,
      'span',
      ' −' + f.blocks.reduce((sum, [i, j]) => sum + j - i, 0),
      'minus',
    )
    if (f.states.includes('待审')) choices(box, '本文件', n)
    f.blocks.forEach(([i, j, k, l], m) => {
      const part = node(box, 'section')
      node(
        part,
        'small',
        `第 ${m + 1} 段 · ${f.states[m]}　原 ${i + 1} → 新 ${k + 1}`,
      )
      if (i === j && k === l) node(part, 'small', '空文件')
      for (let x = 0; x < Math.max(j - i, l - k); x++) {
        const p = split ? node(part, 'div', '', 'row') : part
        const left = i + x < j ? a[i + x] : undefined,
          right = k + x < l ? b[k + x] : undefined
        line(p, left, right, i + x + 1, false)
        line(p, right, left, k + x + 1, true)
      }
      if (f.states[m] === '待审') choices(part, '本段', n, m)
    })
  })
  if (t.events.length) node(root, 'h3', '操作记录')
  for (const [time, op, chosen] of t.events) {
    node(
      root,
      'small',
      date(time) +
        ' ' +
        (op === 'accept' ? '接受' : '拒绝') +
        ' ' +
        chosen.map(([n, m]) => t.files[n].name + ' #' + (m + 1)).join('、'),
    )
  }
}
void enrollment()
void refresh()
