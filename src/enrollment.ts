import { execFile } from 'node:child_process'
import { lstatSync, realpathSync, watch } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const script = fileURLToPath(new URL('../enroll.py', import.meta.url))

// Register before scanning so events during a scan trigger one more pass.
export function listen(root: string, scan: () => Promise<boolean>, report: (ok: boolean) => void) {
  let closed = false
  let running = false
  let dirty = false
  async function request() {
    if (closed) return
    dirty = true
    if (running) return
    running = true
    while (dirty && !closed) {
      dirty = false
      const ok = await scan().catch(() => false)
      if (!closed) report(ok)
    }
    running = false
  }
  const watcher = watch(root, { recursive: true }, (_, name) => {
    if (!name || /^[^/]+(?:\/(?:bot\.json|SOUL\.md))?$/.test(name)) void request()
  })
  function stop() {
    closed = true
    watcher.close()
  }
  watcher.on('error', () => { stop(); report(false) })
  void request()
  return stop
}

export function startEnrollment(report: (ok: boolean) => void) {
  try {
    const home = homedir()
    const root = join(home, '.orca', 'bots')
    // Only an installed, approved macOS plugin should touch the live homes.
    const version = dirname(script)
    const installed = ['orca', 'Orca'].some(app =>
      ['local.change-review', 'fuxiaoxin89.change-review', 'fulixin.change-review'].some(key =>
        dirname(version) === join(home, 'Library/Application Support', app, 'plugins', key)))
    if (process.platform !== 'darwin' || !installed || !/^[a-f0-9]{64}$/.test(basename(version)) ||
        realpathSync(script) !== script || realpathSync(root) !== root ||
        lstatSync(root).uid !== process.getuid?.()) {
      throw new Error('unavailable')
    }
    let baseline = true
    let child: ReturnType<typeof execFile> | undefined
    let pending = Promise.resolve(true)
    const stop = listen(root, () => {
      pending = new Promise<boolean>((resolve) => {
        child = execFile('/usr/bin/python3', ['-I', script, baseline ? 'baseline' : 'scan'],
          { timeout: 30000 }, (error) => {
            child = undefined
            if (!error) baseline = false
            resolve(!error)
          })
      })
      return pending
    }, report)
    return async () => {
      stop()
      child?.kill()
      await pending
    }
  } catch {
    console.warn('Bot review watcher unavailable: check installed path, home ownership and watch access')
    report(false)
    return undefined
  }
}
