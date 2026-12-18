import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const made = new Set()
process.on('exit', () => {
  for (const dir of made) {
    try {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 })
    } catch (e) {
      console.error(`測試開的暫存資料夾刪不掉，留在 ${dir}：${e?.code ?? ''} ${e?.message ?? e}`)
    }
  }
})

export function tmpDir(prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  made.add(dir)
  return dir
}
