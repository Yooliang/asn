// 各腳本（release／build／ci／test/smoke）共用的「我在哪裡」：倉庫根、app、煙霧測試資料夾、畫面資料夾、這個檔是不是被直接執行。
// 這支放在 build/lib/（倉庫根的 build 底下），位置都從「這個檔自己」往上算：repoRoot＝往上兩層，app 在 repoRoot 底下；
// 之後 app 改名只改下面 root 這一行，各腳本不用動。
// 沒有 import 任何本機檔，誰都能放心 import。
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
export const repoRoot = path.join(here, '..', '..')
export const root = path.join(repoRoot, 'app')
export const smokeDir = path.join(root, 'test', 'smoke')
export const uiDir = path.join(root, 'ui')

const realPath = p => { try { return fs.realpathSync(p) } catch { return path.resolve(p) } }
export const isMainScript = metaUrl => !!process.argv[1] && realPath(process.argv[1]) === realPath(fileURLToPath(metaUrl))

export const exitFlushed = async code => {
  process.exitCode = code
  await Promise.all([process.stdout, process.stderr].map(s => new Promise(done => { s.on('error', done); s.write('', done) })))
  process.exit(code)
}
