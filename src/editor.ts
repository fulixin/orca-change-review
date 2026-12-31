import type { Page, Row } from './view'

type ReviewPage = Page & { root: string }

const style = document.createElement('style')
style.textContent = `
*{box-sizing:border-box}
body{margin:0;background:var(--orca-background);color:var(--orca-foreground);font:13px/1.55 system-ui}
main{padding-bottom:28px}
header{position:sticky;top:0;z-index:2;padding:10px 18px;background:var(--orca-background);border-bottom:1px solid #8885}
.breadcrumbs{display:flex;align-items:center;gap:8px;min-width:0;overflow:hidden;color:var(--orca-foreground)}
.crumb{white-space:nowrap;opacity:.72}.crumb:last-child{opacity:1;font-weight:600}.crumb-sep{opacity:.45}
.status{display:flex;align-items:center;gap:10px;margin:10px 18px 0;padding:10px 14px;border:1px solid #8884;border-radius:8px;background:var(--orca-card);font-size:14px;font-weight:600}
.spark{color:#20a875;font-size:17px}
nav{display:flex;align-items:center;gap:7px;flex-wrap:wrap}
.toolbar{margin:8px 18px 12px;justify-content:flex-end}
button{cursor:pointer;color:inherit;background:var(--orca-card);border:1px solid #8886;border-radius:6px;padding:5px 10px;font:inherit}
button:hover{border-color:#539bf5}button:disabled{opacity:.45;cursor:default}
button:focus-visible{outline:2px solid #539bf5}
.accept{background:#18734f;color:white}.reject{border-color:#d9576388}
.position{min-width:54px;text-align:center;font-variant-numeric:tabular-nums;font-weight:600}
section{margin:12px 18px;border:1px solid #8885;border-radius:8px;overflow:hidden;scroll-margin-top:92px}
.block-head{padding:7px 10px;background:#8881;border-bottom:1px solid #8884;justify-content:space-between}
.block-title{font-weight:600}.block-actions{gap:5px}.block-actions button{min-width:29px;padding:3px 8px;font-weight:700}
pre{display:flex;margin:0;white-space:pre-wrap;tab-size:4;overflow-wrap:anywhere;user-select:text;font:13px/1.7 ui-monospace,monospace}
pre span{padding:1px 10px;min-width:0;unicode-bidi:plaintext}
pre i{background:#8881;opacity:.75;user-select:none;text-align:right;flex:0 0 70px;padding:1px 9px;font-style:normal}
.deleted{background:#e5485526}.added{background:#27b56826}.unchanged{background:transparent}
mark{background:#d84c5944;color:inherit}.added mark{background:#27b56844}
.empty,footer{padding:14px;text-align:center;opacity:.8}
footer{opacity:1}
`
document.head.append(style)
const root = document.createElement('main')
document.body.append(root)
function add(parent: HTMLElement, tag: string, text = '', cls = '') {
  const el = document.createElement(tag)
  el.className = cls
  el.textContent = text
  parent.append(el)
  return el
}
let workspaceId = '', token = '', epoch = 0
let current: ReviewPage | undefined, busy = false, writing = false, dirty = false
let selectedBlock: number | undefined
function button(parent: HTMLElement, label: string, run: () => void, cls = '') {
  const el = add(parent, 'button', label, cls) as HTMLButtonElement
  const version = epoch
  el.onclick = e => {
    if (version !== epoch || busy || e.detail > 1) return
    run()
  }
  return el
}
function line(parent: HTMLElement, cell: Row['left'], kind: 'deleted' | 'added' | 'unchanged', other?: Row['left']) {
  if (!cell) return
  const pre = add(parent, 'pre', '', kind)
  const marker = kind === 'deleted' ? ' −' : kind === 'added' ? ' +' : ''
  add(pre, 'i', (cell.continued ? '…' : '') + cell.number + marker)
  const visible = (s: string) => s.replaceAll('\r','␍').replaceAll('\n','↵')
  const text = add(pre, 'span')
  if (!other || kind === 'unchanged') { text.textContent = visible(cell.text); return }
  const a = Array.from(cell.text), b = Array.from(other.text)
  let left = 0, right = 0
  while (left < a.length && a[left] === b[left]) left++
  while (right < Math.min(a.length, b.length)-left && a.at(-1-right) === b.at(-1-right)) right++
  text.append(visible(a.slice(0,left).join('')))
  add(text, 'mark', visible(a.slice(left,a.length-right).join('')))
  text.append(visible(a.slice(a.length-right).join('')))
}
function decideFile(parent: HTMLElement) {
  const undo = button(parent, '撤销', () => load('reject'), 'reject')
  undo.title = '撤销本文件的全部待审变更'
  const keep = button(parent, '保留', () => load('accept'), 'accept')
  keep.title = '保留本文件的全部待审变更'
}
function decideBlock(parent: HTMLElement, block: number) {
  const undo = button(parent, 'N', () => load('reject', block), 'reject')
  undo.title = '撤销此变更块 (N)'
  undo.setAttribute('aria-label', '撤销此变更块')
  const keep = button(parent, 'Y', () => load('accept', block), 'accept')
  keep.title = '保留此变更块 (Y)'
  keep.setAttribute('aria-label', '保留此变更块')
}
function moveBlock(delta: number) {
  if (!current || selectedBlock === undefined) return
  const blocks = current.blockOffsets
  const at = blocks.findIndex(item => item.block === selectedBlock)
  const target = blocks[at + delta]
  if (target) void load('seek', target.block, target.offset)
}
function draw(data: ReviewPage) {
  root.replaceChildren()
  const blockIds = data.blockOffsets.map(item => item.block)
  if (selectedBlock === undefined || !blockIds.includes(selectedBlock))
    selectedBlock = data.rows[0]?.block ?? blockIds[0]

  const top = add(root, 'header')
  const crumbs = add(top, 'nav', '', 'breadcrumbs')
  const project = data.root.replace(/\/$/, '').split('/').filter(Boolean).at(-1) || data.root
  const path = [project, ...data.name.split('/').filter(Boolean)]
  const extension = data.name.split('.').pop()?.toLowerCase()
  const language = extension === 'vue' ? '{} script setup' :
    extension === 'ts' || extension === 'tsx' ? '{} TypeScript' :
    extension === 'js' || extension === 'jsx' ? '{} JavaScript' :
    extension === 'py' ? '{} Python' : '{} ' + (extension || '文本')
  path.push(language)
  path.forEach((part, index) => {
    if (index) add(crumbs, 'span', '›', 'crumb-sep')
    add(crumbs, 'span', part, 'crumb')
  })

  const status = add(root, 'div', '', 'status')
  add(status, 'span', '✦', 'spark')
  add(status, 'span', data.remaining.count ? '变更已完成，请确认是否采纳。' : '该文件已审阅完成。')

  const toolbar = add(root, 'nav', '', 'toolbar')
  if (data.remaining.count) decideFile(toolbar)
  else add(toolbar, 'span', '审阅已结束 · 原始差异', 'position')
  const position = selectedBlock === undefined ? -1 : selectedBlock + 1
  const index = blockIds.indexOf(selectedBlock ?? -1)
  const previous = button(toolbar, '↑ 上一处', () => moveBlock(-1))
  previous.disabled = busy || index <= 0
  add(toolbar, 'span', `${position > 0 ? position : 0} / ${data.count}`, 'position')
  const next = button(toolbar, '下一处 ↓', () => moveBlock(1))
  next.disabled = busy || index < 0 || index >= blockIds.length - 1

  let indexRow = 0
  while (indexRow < data.rows.length) {
    const start = indexRow, { block, state } = data.rows[indexRow]
    while (data.rows[indexRow]?.block === block) indexRow++
    const rows = data.rows.slice(start, indexRow)
    const part = add(root, 'section')
    part.id = `block-${block}`
    const bar = add(part, 'nav', '', 'block-head')
    add(bar, 'span', '变更块 ' + (block + 1) + ' / ' + data.count + '　·　' + state, 'block-title')
    if (state === '待审') {
      const actions = add(bar, 'nav', '', 'block-actions')
      decideBlock(actions, block)
    }
    if (!rows[0].left && !rows[0].right) add(part, 'div', '空文件', 'empty')
    else for (const row of rows) {
      if (row.left && row.right && row.left.text === row.right.text) {
        line(part, row.left, 'unchanged')
      } else {
        if (row.left) line(part, row.left, 'deleted', row.right)
        if (row.right) line(part, row.right, 'added', row.left)
      }
    }
  }
  if (data.next !== null) button(add(root, 'footer'), '加载更多 · ' + data.next + ' / ' + data.total,
    () => load('more')).disabled = busy
}
async function load(op = 'page', block?: number, offset?: number) {
  const seq = ++epoch, old = current
  const write = op === 'accept' || op === 'reject'
  writing = write
  busy = true
  dirty = false
  if (op === 'page') {
    current = undefined
    root.replaceChildren()
    add(root, 'div', workspaceId && token ? '正在读取…' : '请在变更审查中选择文件', 'empty')
  } else if (old) draw(old)
  try {
    if (!workspaceId || !token) return
    const query = async (name: string, pageOffset?: number) => {
      const value = JSON.parse(String(await orca.plugin.request('review', {
        op: name, workspaceId, token, ...(old && (name !== 'page' || pageOffset) ? {
          id: old.id, rev: old.rev, file: old.file, session: old.session,
        } : {}), ...(pageOffset ? { offset: pageOffset } : {}),
        ...(name !== 'page' && block !== undefined ? { block } : {}),
      })))
      if (value.error) throw Error(value.error)
      return value
    }
    if (write) {
      await query(op)
      if (seq !== epoch) return
      writing = false
      dirty = false
    }
    const more = op === 'more' && old?.next
    const startAt = more || (op === 'seek' ? offset : 0) || 0
    const data: ReviewPage = await query('page', startAt)
    if (seq !== epoch) return
    if (more && old) {
      if (old.session !== data.session || old.rev !== data.rev) throw Error('审查已变化，请刷新')
      data.rows = old.rows.concat(data.rows)
    }
    if (op === 'seek' && block !== undefined) selectedBlock = block
    current = data
    busy = false
    draw(data)
    if (op === 'seek' && block !== undefined)
      document.getElementById(`block-${block}`)?.scrollIntoView({ block: 'start', behavior: 'smooth' })
  } catch (e) {
    if (seq !== epoch) return
    current = undefined
    root.replaceChildren()
    add(root, 'div', String(e), 'empty')
    button(root, '重新加载审查', () => load())
  } finally {
    if (seq === epoch) {
      busy = writing = false
      if (dirty) void load()
    }
  }
}
orca.plugin.on('viewChanged', () => { selectedBlock = undefined; void load() })
orca.plugin.on('reviewChanged', id => {
  if (current && current.id !== id) return
  if (writing) dirty = true
  else void load()
})
orca.on('workspace.changed', ({ context }) => {
  workspaceId = context?.workspaceId || ''
  selectedBlock = undefined
  void load()
})
orca.document!.onDidChange(({ content }) => {
  token = content.kind === 'text' && /^[a-f0-9]{48}$/.test(content.text) ? content.text : ''
  selectedBlock = undefined
  void load()
})
