import type { OrcaWorkerApi } from 'orca/worker'
import { execFile } from 'node:child_process'
import { fileURLToPath } from 'node:url'

import { homedir } from 'node:os'
import { randomUUID } from 'node:crypto'
import { promisify } from 'node:util'
import { startEnrollment } from './enrollment'
import { markers, markerName } from './marker'
import { page, summary, type Review } from './view'

let stop: (() => void) | undefined
export function deactivate() {
  stop?.()
  stop = undefined
}

export default function activate(orca: OrcaWorkerApi) {
  const halt = startEnrollment((ok) => {
    void orca.host.call('statusBar.update', {
      id: 'bot-review',
      text: ok ? 'Bot 审查监听中' : 'Bot 审查待检查',
      tone: ok ? 'neutral' : 'warning',
      tooltip: ok ? '按本机在册名单接入新 Bot，首轮可能早于接入'
        : '请检查本机 Orca CLI、Bot 目录、规则工具和权限，重新启用插件补查',
    }).catch(() => {})
  })
  bind(orca, homedir(), halt)
}

export function bind(orca: OrcaWorkerApi, home: string, halt?: () => void, cli = command) {
  const slots = markers(home)
  if (halt) slots.cleanup()
  const close = register(orca, halt ? slots.prepare : undefined, cli)
  stop = () => {
    try { close(); halt?.() } finally { if (halt) slots.cleanup() }
  }
}

async function command(args: string[], signal?: AbortSignal) {
  const { stdout } = await promisify(execFile)('/Applications/Orca.app/Contents/Resources/bin/orca',
    [...args, '--environment', 'local', '--json'], { signal, timeout: 9000, maxBuffer: 16 << 20 })
  const data = JSON.parse(stdout)
  if (!data.ok) throw Error('Orca 操作失败')
  return data.result
}
function review(input: object) {
  const script = fileURLToPath(new URL('../review.py', import.meta.url))
  return new Promise<string>((resolve, reject) => {
    const child = execFile('/usr/bin/python3', ['-I', script, '_panel'],
      { timeout: 20000, maxBuffer: 1024 * 1024 }, (error, stdout) =>
        error ? reject(Error('审查工具启动失败，请检查 Python 和安装路径')) : resolve(stdout))
    child.stdin?.on('error', () => {}).end(JSON.stringify(input))
  })
}
type Query = { op: string; id: string; rev: number; workspaceId: string; token: string;
  file: number; block?: number; session: string; offset?: number }
type Slot = Pick<Query, 'workspaceId' | 'token' | 'id' | 'file' | 'session'>
type Folder = { hostId: string; workspaceKind: string; botHome: boolean; isArchived: boolean;
  worktreeId: string; path: string }
async function get(id: string): Promise<Review> {
  const t = JSON.parse(await review({ op: 'get', id }))
  if (t.error) throw Error(t.error)
  return t
}
function register(orca: OrcaWorkerApi, prepare?: (folder: string) => string, cli = command) {
  let view: Slot | undefined
  let generation = 0, active = '', opening: AbortController | undefined
  function clear() {
    generation++
    opening?.abort()
    view = undefined
    orca.panels.post('viewChanged', null)
  }
  orca.events.on('workspace.changed', ({ context }) => {
    const id = context?.workspaceId || ''
    if (active !== id) clear()
    active = id
  })
  async function verify(id: string, epoch: number) {
    const context = await orca.host.call('workspace.readContext')
    if (!id || context?.workspaceId !== id || epoch !== generation)
      throw Error('当前 Bot 已变化，请重新选择')
  }
  async function open(q: Query, signal?: AbortSignal) {
    if (!prepare) throw Error('请检查插件安装与 Bot 目录')
    if (opening) throw Error('正在打开审阅')
    const action = new AbortController()
    opening = action
    const cancel = () => action.abort()
    signal?.addEventListener('abort', cancel)
    const { workspaceId, id, file } = q
    const epoch = ++generation
    try {
      await verify(workspaceId, epoch)
      const state = await cli(['worktree','ps','--limit','1000'], action.signal)
      const matches = state.worktrees.filter((w: Folder) => w.worktreeId === workspaceId &&
        w.botHome && !w.isArchived && w.hostId === 'local' && w.workspaceKind === 'folder-workspace')
      if (state.truncated || matches.length !== 1) throw Error('请在当前本机 Bot 中打开审阅')
      const t = await get(id)
      if (t.rev !== q.rev || !Number.isInteger(file) || !t.files[file] || t.journal)
        throw Error('审查已变化，请刷新')
      await verify(workspaceId, epoch)
      if (signal?.aborted) throw Error('已取消')
      const token = prepare(matches[0].path)
      view = { id, file, workspaceId, token, session: randomUUID() }
      const result = await cli(['file','open','--path',markerName,'--worktree',workspaceId,'--focus'], action.signal)
      await verify(workspaceId, epoch)
      if (!result.opened || result.worktree !== workspaceId || action.signal.aborted) throw Error('未能打开审阅')
      orca.panels.post('viewChanged', null)
      return '{}'
    } catch (e) {
      if (generation === epoch) clear()
      throw e
    } finally {
      signal?.removeEventListener('abort', cancel)
      opening = undefined
    }
  }
  const rollingBack = new Set<string>()
  orca.panels.handle('review', async (input, context) => {
    const q = input as Query
    try {
      if (q.op === 'open') return await open(q, context?.signal)
      if (q.op === 'summary') {
        const t = await get(q.id)
        return JSON.stringify({ ...t, files: t.files.map(summary), events: undefined })
      }
      if (q.op === 'page' || q.session !== undefined || q.file !== undefined) {
        const slot = view, epoch = generation
        if (!slot || slot.token !== q.token || slot.workspaceId !== q.workspaceId)
          throw Error('请在变更审查中选择文件')
        await verify(slot.workspaceId, epoch)
        if (view !== slot || (q.op !== 'page' || q.offset) &&
            (q.session !== slot.session || q.id !== slot.id || q.file !== slot.file))
          throw Error('审阅文件已切换')
        if (q.op === 'page') {
          const t = await get(slot.id)
          if (slot !== view || generation !== epoch || t.journal || (q.offset && q.rev !== t.rev))
            throw Error('审查已变化，请刷新')
          return JSON.stringify({ ...page(t.files[slot.file], q.offset ?? 0), root: t.root,
            session: slot.session, id: t.id, file: slot.file, rev: t.rev })
        }
        if (!['accept','reject'].includes(q.op) || context?.signal?.aborted) throw Error('操作失效')
      }
      if (!['list','accept','reject','rollback','recover'].includes(q.op) ||
          (q.block !== undefined && (!Number.isInteger(q.block) || !Number.isInteger(q.file))) ||
          (q.file !== undefined && !Number.isInteger(q.file))) throw Error('请求无效')
      if (q.op === 'rollback') {
        if (rollingBack.has(q.id)) throw Error('正在创建回滚审查')
        rollingBack.add(q.id)
      }
      try {
        const result = await review(q)
        if (q.op !== 'list' && !JSON.parse(result).error) orca.panels.post('reviewChanged', q.id)
        return result
      } finally {
        if (q.op === 'rollback') rollingBack.delete(q.id)
      }
    } catch (e) { return JSON.stringify({ error: e instanceof Error ? e.message : '审查失败' }) }
  })
  return () => { generation++; opening?.abort(); view = undefined }
}
