import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const LOCK_CODES = new Set(['EBUSY', 'ENOTEMPTY', 'EPERM', 'EMFILE', 'ENFILE'])
export const REMOVE_WAIT_MS = 10000

const pause = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)

export function removeDirs(dirs, { rm = fs.rmSync, sleep = pause, now = () => performance.now(), waitMs = REMOVE_WAIT_MS } = {}) {
  const end = now() + waitMs
  const failed = new Map()
  let left = [...dirs]
  for (let delay = 100; left.length; delay = Math.min(delay * 2, 1000)) {
    const again = []
    for (const dir of left) {
      try {
        rm(dir, { recursive: true, force: true })
        failed.delete(dir)
      } catch (e) {
        failed.set(dir, e)
        if (LOCK_CODES.has(e?.code)) again.push(dir)
      }
    }
    const rest = end - now()
    if (!again.length || rest <= 0) break
    sleep(Math.min(delay, rest))
    left = again
  }
  return failed
}

export function removeOrReport(dirs, deps) {
  for (const [dir, e] of removeDirs(dirs, deps)) {
    console.error(`測試開的暫存資料夾刪不掉，留在 ${dir}：${e?.code ?? ''} ${e?.message ?? e}`)
  }
}

const made = new Set()
process.on('exit', () => removeOrReport(made))

export function tmpDir(prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  made.add(dir)
  return dir
}
