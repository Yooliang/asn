import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const LOCK_CODES = new Set(['EBUSY', 'ENOTEMPTY', 'EPERM', 'EMFILE', 'ENFILE'])
export const REMOVE_WAIT_MS = 10000

const pause = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)

function* removing(dirs, { rm = fs.rmSync, now = () => performance.now(), waitMs = REMOVE_WAIT_MS }) {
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
    yield Math.min(delay, rest)
    left = again
  }
  return failed
}

export function removeDirs(dirs, { sleep = pause, ...deps } = {}) {
  const steps = removing(dirs, deps)
  for (let s = steps.next(); ; s = steps.next()) {
    if (s.done) return s.value
    sleep(s.value)
  }
}

export async function removeDirsAsync(dirs, { sleep = ms => new Promise(r => setTimeout(r, ms)), ...deps } = {}) {
  const steps = removing(dirs, deps)
  for (let s = steps.next(); ; s = steps.next()) {
    if (s.done) return s.value
    await sleep(s.value)
  }
}

const report = failed => {
  for (const [dir, e] of failed) {
    console.error(`測試開的暫存資料夾刪不掉，留在 ${dir}：${e?.code ?? ''} ${e?.message ?? e}`)
  }
}

export const removeOrReport = (dirs, deps) => report(removeDirs(dirs, deps))

export const removeOrReportAsync = async (dirs, deps) => report(await removeDirsAsync(dirs, deps))

const made = new Set()
process.on('exit', () => removeOrReport(made))

export function tmpDir(prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  made.add(dir)
  return dir
}
