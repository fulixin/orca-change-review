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
type Detail = Entry & {
  files: ReturnType<typeof import('./view').summary>[]
  journal?: boolean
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
.stats{font-variant-numeric:tabular-nums;display:flex;gap:10px;flex-wrap:wrap}
.plus{color:var(--green)}.minus{color:var(--red)}
aside{background:#d7941922;padding:10px;border-radius:8px;margin:8px 0}
main[aria-busy=true]{opacity:.6;pointer-events:none}
.file-row{display:grid;grid-template-columns:28px minmax(0,1fr) auto 14px;gap:9px;align-items:center;width:100%;margin:0;padding:11px 4px;text-align:left;border:0;border-bottom:1px solid var(--orca-border,#8884);border-radius:0;background:transparent}
.file-icon{width:25px;height:25px;display:grid;place-items:center;border-radius:6px;background:#d9822922;color:#d98229;font-size:12px;font-weight:700}
.file-main{min-width:0}.file-name{display:block;font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.file-path{display:block;opacity:.7;font-size:11px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.file-stats{display:flex;gap:8px;white-space:nowrap;font-variant-numeric:tabular-nums}.file-arrow{opacity:.6;font-size:18px}
.review-footer{display:flex;align-items:center;gap:8px;padding-top:12px;margin-top:5px;border-top:1px solid var(--orca-border,#8885)}.review-footer nav{margin:0}.review-footer strong{white-space:nowrap}
`
document.head.append(style)
const root = document.createElement('main')
document.body.append(root)
function node(parent: HTMLElement, tag: string, text = '', cls = '') {
  const e = document.createElement(tag)
  e.textContent = text
  e.className = cls
  parent.append(e)
  return e
}
function button(p: HTMLElement, label: string, act: (event: MouseEvent) => void, cls = '') {
  const el = node(p, 'button', label, cls) as HTMLButtonElement
  el.onclick = event => {
    if (!busy && !el.disabled) act(event)
  }
  return el
}
let busy = false,
  historyTab = false,
  dirty = false,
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
  let reloadId = id
  try {
    active = run ? await run() : id
    if (run) reloadId = active
    if (active) detail(await request<Detail>('summary', { id: active }))
    else list(await request<Page>('list', { offset }))
  } catch (e) {
    root.replaceChildren()
    node(root, 'aside', String(e))
    if (id && run) button(root, '重新加载审查', () => refresh(reloadId))
    button(root, '重新加载队列', () => refresh())
  } finally {
    busy = false
    root.removeAttribute('aria-busy')
    if (dirty) { dirty = false; void refresh(active) }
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
let workspaceId = ''
function detail(t: Detail) {
  root.replaceChildren()
  const top = node(root, 'header')
  button(top, '‹ 队列', () => refresh())
  button(top, '刷新', () => refresh(t.id))
  node(root, 'small', t.root)
  node(root, 'h2', t.task)
  node(root, 'small', date(t.time) + ' · ' + t.source)
  function action(p: HTMLElement, label: string, op: string, enabled = true) {
    const control = button(p, label, event => {
      if (event.detail > 1) return
      control.disabled = true
      void refresh(t.id, async () => (await request<Item>(op, { id: t.id, rev: t.rev })).id)
    }, op === 'accept' ? 'yes' : op === 'reject' ? 'no' : '')
    control.disabled = !enabled
  }
  if (t.journal) return action(root, '恢复中断前的文件', 'recover')
  const pending = t.files.reduce((sum, f) => sum + f.remaining.count, 0)
  const pendingFiles = t.files.filter(f => f.remaining.count > 0)
  t.files.forEach((f, file) => {
    if (!f.remaining.count) return
    const slash = f.name.lastIndexOf('/')
    const name = slash < 0 ? f.name : f.name.slice(slash + 1)
    const relative = f.name
    const card = button(root, '', event => {
      if (event.detail > 1) return
      card.disabled = true
      void refresh(t.id, async () => {
        await request('open', { workspaceId, id: t.id, rev: t.rev, file })
        return t.id
      })
    }, 'file-row')
    node(card, 'span', '‹›', 'file-icon')
    const info = node(card, 'span', '', 'file-main')
    node(info, 'span', name, 'file-name')
    node(info, 'small', relative, 'file-path')
    const stats = node(card, 'span', '', 'file-stats')
    node(stats, 'span', '+' + f.remaining.add, 'plus')
    node(stats, 'span', '−' + f.remaining.del, 'minus')
    node(card, 'span', '›', 'file-arrow')
  })
  if (!pendingFiles.length) node(root, 'aside', '本项没有待审文件')
  const foot = node(root, 'footer', '', 'review-footer')
  node(foot, 'strong', pendingFiles.length + ' 个文件待审')
  const actions = node(foot, 'nav')
  action(actions, '全部撤销', 'reject', !!pending)
  action(actions, '全部保留', 'accept', !!pending)
  if (t.files.some(f => f.accepted)) action(root, '创建回滚审查', 'rollback')
}
orca.on('workspace.changed', ({ context }) => { workspaceId = context?.workspaceId || '' })
orca.plugin.on('reviewChanged', id => {
  if (active && id !== active) return
  if (busy) dirty = true
  else void refresh(active)
})
void refresh()
