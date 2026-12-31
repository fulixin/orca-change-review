import { test, assert } from 'orca/testing'
import { execFileSync } from 'node:child_process'
import { copyFileSync, existsSync, chmodSync, linkSync, mkdirSync, mkdtempSync, readFileSync, realpathSync,
  rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { listen } from './enrollment'

const script = fileURLToPath(new URL('../enroll.py', import.meta.url))
const fixture = () => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'bot-review-')))
  const root = join(home, '.orca', 'bots')
  mkdirSync(root, { recursive: true })
  const roster: object[] = []
  function create(id: string, parent = root) {
    const dir = join(parent, id)
    mkdirSync(dir)
    const bot = { id, name: id, agent: 'mock' }
    const path = join(dir, 'SOUL.md')
    writeFileSync(path, 'original\r\n')
    chmodSync(path, 0o640)
    writeFileSync(join(dir, 'bot.json'), JSON.stringify(bot))
    roster.push(bot)
    return path
  }
  let baseline = true
  function scan(reset = false) {
    const code = [
      'import json,runpy,sys,pathlib',
      "enroll=runpy.run_path(sys.argv[1])['reconcile']",
      'print(enroll(pathlib.Path(sys.argv[2]),lambda:json.loads(sys.argv[3]),sys.argv[4]=="baseline"))',
    ].join('\n')
    const ok = execFileSync('/usr/bin/python3',
      ['-I', '-c', code, script, home, JSON.stringify(roster), baseline || reset ? "baseline" : "scan"], { encoding: 'utf8' }).trim() === 'True'
    if (ok) baseline = false
    return ok
  }
  return { home, root, create, scan, roster }
}

test('opt-in, real event, stop and skip homes created while disabled', async () => {
  const { home, root, create, scan } = fixture()
  const old = create('existing1')
  let done!: () => void
  const result = new Promise<void>(resolve => { done = resolve })
  let path = ''
  const stop = listen(root, async () => scan(), ok => {
    if (ok && path && readFileSync(path, 'utf8').includes('项目文件变更审查')) done()
  })
  try {
    assert.equal(readFileSync(old, 'utf8'), 'original\r\n')
    path = create('new-bot-1')
    assert.equal(readFileSync(path, 'utf8'), 'original\r\n')
    await result
    stop()
    const text = readFileSync(path, 'utf8')
    assert.equal(text.startsWith('original\r\n'), true)
    assert.equal(statSync(path).mode & 0o777, 0o640)
    assert.equal(scan(), true)
    assert.equal(readFileSync(path, 'utf8'), text)
    writeFileSync(path, 'user removed')
    const offline = create('offline1')
    await new Promise(resolve => setTimeout(resolve, 80))
    assert.equal(readFileSync(offline, 'utf8'), 'original\r\n')
    assert.equal(scan(true), true)
    assert.equal(readFileSync(path, 'utf8'), 'user removed')
    assert.equal(readFileSync(offline, 'utf8'), 'original\r\n')
    const later = create('laterbot')
    assert.equal(scan(), true)
    assert.equal(readFileSync(offline, 'utf8'), 'original\r\n')
    assert.equal(readFileSync(later, 'utf8').includes('项目文件变更审查'), true)
  } finally {
    stop()
    rmSync(home, { recursive: true, force: true })
  }
})

test('skip stale, remote, baseline, linked and duplicate homes', () => {
  const { home, root, create, scan, roster } = fixture()
  try {
    const old = create('baseline')
    assert.equal(scan(), true)
    const stale = create('deleted1')
    roster.pop()
    const remote = create('paired01')
    Object.assign(roster.at(-1)!, { server: { on: 'remote' } })
    const outside = create('external', home)
    symlinkSync(join(home, 'external'), join(root, 'external'))
    const linked = create('symlink1')
    rmSync(linked)
    symlinkSync(outside, linked)
    const hard = create('hardlink')
    linkSync(hard, join(home, 'copy'))
    const duplicate = create('duplicate')
    mkdirSync(join(root, 'another'))
    writeFileSync(join(root, 'another', 'bot.json'), JSON.stringify(roster.at(-1)))
    const manual = create('manual01')
    writeFileSync(manual, '## 项目文件变更审查\n用户版本')
    assert.equal(scan(), false)
    for (const file of [old, stale, remote, outside, linked, hard, duplicate]) {
      assert.equal(readFileSync(file, 'utf8'), 'original\r\n')
    }
    assert.equal(readFileSync(manual, 'utf8'), '## 项目文件变更审查\n用户版本')
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

test('installed entry starts Python with either macOS data directory spelling', () => {
  if (process.platform !== 'darwin') return
  for (const app of ['orca', 'Orca']) for (const key of ['local.change-review', 'fuxiaoxin89.change-review', 'fulixin.change-review']) {
    const { home } = fixture()
    try {
      const dir = join(home, 'Library/Application Support', app,
        'plugins', key, 'a'.repeat(64))
      mkdirSync(join(dir, 'src'), { recursive: true })
      copyFileSync(script, join(dir, 'enroll.py'))
      copyFileSync(fileURLToPath(new URL('./enrollment.ts', import.meta.url)),
        join(dir, 'src/enrollment.ts'))
      const rule = execFileSync('/usr/bin/python3', ['-I', '-c',
        "import runpy,os; print(runpy.run_path(os.path.abspath('enroll.py'))['RULE'])"],
        { cwd: dir, env: { ...process.env, HOME: home }, encoding: 'utf8' })
      assert.equal(rule.includes('plugins/' + key + '/'), true)
      // Node's native TS loader needs an explicit extension for this fixture.
      writeFileSync(join(dir, 'src/worker.ts'),
        readFileSync(new URL('./worker.ts', import.meta.url), 'utf8')
          .replace("from './enrollment'", "from './enrollment.ts'"))
      const program = `
        import activate, { deactivate } from './src/worker.ts'
        import assert from 'node:assert/strict'
        import { existsSync } from 'node:fs'
        import { setTimeout as delay } from 'node:timers/promises'
        const handlers = {}
        const api = { host: { call: async () => {} },
          panels: { handle: (key, fn) => handlers[key] = fn } }
        activate(api)
        const request = action => handlers.enrollment(action)
        assert.equal((await request('status')).enabled, false)
        assert.equal(existsSync(process.env.HOME + '/.orca-bot-review'), false)
        assert.equal((await request('enable')).enabled, true)
        for (let i = 0; i < 100 && (await request('status')).state === '登记中'; i++) await delay(30)
        assert.equal((await request('status')).state, '监听中')
        assert.equal((await request('disable')).state, '已关闭')
        assert.equal((await request('status')).enabled, false)
        await request('enable')
        await deactivate()
        activate(api)
        assert.equal((await request('status')).enabled, false)
        await deactivate()
      `
      execFileSync(process.execPath, ['--experimental-strip-types', '--input-type=module', '-e', program],
        { cwd: dir, env: { ...process.env, HOME: home }, timeout: 10000 })
      assert.equal(existsSync(join(home, '.orca-bot-review')), true)
    } finally {
      rmSync(home, { recursive: true, force: true })
    }
  }
})
