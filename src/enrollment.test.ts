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
  function scan() {
    const code = [
      'import json,runpy,sys,pathlib',
      "enroll=runpy.run_path(sys.argv[1])['reconcile']",
      'print(enroll(pathlib.Path(sys.argv[2]),lambda:json.loads(sys.argv[3])))',
    ].join('\n')
    return execFileSync('/usr/bin/python3',
      ['-I', '-c', code, script, home, JSON.stringify(roster)], { encoding: 'utf8' }).trim() === 'True'
  }
  return { home, root, create, scan, roster }
}

test('startup, real file event, first read race and restart without a panel', async () => {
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
    assert.equal(scan(), true)
    assert.equal(readFileSync(path, 'utf8'), 'user removed')
    assert.equal(readFileSync(offline, 'utf8').includes('项目文件变更审查'), true)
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
  for (const app of ['orca', 'Orca']) for (const key of ['local.change-review', 'fuxiaoxin89.change-review']) {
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
      const program = `
        import { startEnrollment } from './src/enrollment.ts'
        const stop = startEnrollment(ok => {
          if (!ok) process.exitCode = 1
          queueMicrotask(() => stop?.())
        })
      `
      execFileSync(process.execPath, ['--experimental-strip-types', '--input-type=module', '-e', program],
        { cwd: dir, env: { ...process.env, HOME: home }, timeout: 10000 })
      assert.equal(existsSync(join(home, '.orca-bot-review')), true)
    } finally {
      rmSync(home, { recursive: true, force: true })
    }
  }
})
