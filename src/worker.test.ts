import { assert, mountWorker, test } from 'orca/testing'
import { execFileSync } from 'node:child_process'
import {
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import * as main from './worker'

test('worker reads a CLI proposal and applies only on acceptance', async () => {
  const old = process.env.HOME
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'review-')))
  const script = fileURLToPath(new URL('../review.py', import.meta.url))
  const cli = (...args: string[]) =>
    JSON.parse(
      execFileSync('/usr/bin/python3', ['-I', script, ...args], {
        encoding: 'utf8',
      }),
    )
  try {
    process.env.HOME = home
    const body = join(home, 'body.html')
    writeFileSync(body, '示例甲')
    const { id, work } = cli(
      'begin',
      '--root',
      home,
      '--source',
      'Bot',
      '--task',
      '校名',
      'body.html',
    )
    writeFileSync(join(work, 'body.html'), '示例乙')
    cli('submit', id)
    const worker = await mountWorker(main)
    const status = await worker.request('enrollment', 'status') as { enabled: boolean }
    assert.equal(status.enabled, false)
    const unsupported = await worker.request('enrollment', 'enable') as { state: string }
    assert.equal(unsupported.state, '未启动')
    await worker.request('enrollment', 'disable')
    const detail = JSON.parse(
      String(await worker.request('review', { op: 'get', id })),
    )
    assert.equal(detail.files[0].after[0], '示例乙')
    assert.equal(readFileSync(body, 'utf8'), '示例甲')
    const result = JSON.parse(
      String(await worker.request('review', { op: 'accept', id, rev: 0 })),
    )
    assert.equal(result.accepted, 1)
    assert.equal(readFileSync(body, 'utf8'), '示例乙')
    await worker.deactivate()
  } finally {
    if (old === undefined) delete process.env.HOME
    else process.env.HOME = old
    rmSync(home, { recursive: true, force: true })
  }
})
