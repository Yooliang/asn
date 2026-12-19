import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export function removeOwnTmpDir(dir, log = () => {}) {
  if (!dir) return
  try {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 })
  } catch (e) {
    try { log(`暫存資料夾刪不掉（${dir}）：${e?.message ?? e}`) } catch {}
  }
}

export async function withOwnTmpDir(prefix, given, log = () => {}, fn) {
  if (given) return fn(given)
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  try {
    return await fn(dir)
  } finally {
    removeOwnTmpDir(dir, log)
  }
}
