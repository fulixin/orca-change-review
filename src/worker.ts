import type { OrcaWorkerApi } from 'orca/worker'
import { execFile } from 'node:child_process'
import { fileURLToPath } from 'node:url'

import { startEnrollment } from './enrollment'

let stop: (() => Promise<void>) | undefined
export async function deactivate() {
  const close = stop
  stop = undefined
  await close?.()
}

export default function activate(orca: OrcaWorkerApi) {
  let state = '已关闭'
  let stopping: Promise<void> | undefined
  function update(next: string) {
    state = next
    void orca.host.call('statusBar.update', {
      id: 'bot-review',
      text: 'Bot 追加' + state,
      tone: (state === '待检查' || state === '未启动') ? 'warning' : 'neutral',
      tooltip: state === '已关闭' ? '在变更审查面板手动开启本次监听'
        : (state === '待检查' || state === '未启动') ? '请检查正式安装路径、Bot 目录和权限，必要时关闭并重新开启'
        : '本次监听会向新 Bot 的 SOUL.md 追加规则，可在变更审查面板关闭',
    }).catch(() => {})
  }
  update('已关闭')
  orca.panels.handle('enrollment', async input => {
    if (input === 'enable' && !stop && !stopping) {
      update('登记中')
      stop = startEnrollment(ok => update(ok ? '监听中' : '待检查'))
      if (!stop) update('未启动')
    } else if (input === 'disable' && !stopping) {
      update('关闭中')
      stopping = deactivate().then(() => {
        stopping = undefined
        update('已关闭')
      })
    }
    await stopping
    return { enabled: !!stop, state }
  })
  orca.panels.handle('review', async (input) => {
    const script = fileURLToPath(new URL('../review.py', import.meta.url))
    return new Promise<string>((resolve, reject) => {
      const child = execFile(
        '/usr/bin/python3',
        ['-I', script, '_panel'],
        { timeout: 20000, maxBuffer: 1024 * 1024 },
        (error, stdout) =>
          error
            ? reject(new Error('审查工具启动失败，请检查 Python 和安装路径'))
            : resolve(stdout),
      )
      child.stdin?.on('error', () => {}).end(JSON.stringify(input))
    })
  })
}
