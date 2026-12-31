// 開工前先搜（#2773 第 3 項）：用關鍵字找 app/ui/lib 底下「已經有的」匯出，印出名字、種類、檔案:行、註解第一句。
//   node app/test/tools/find-existing.mjs 關鍵字 [關鍵字 …] [--any] [--limit N]
// 關鍵字對名字、檔案路徑、註解不分大小寫比對，預設每個關鍵字都要中（--any＝任一個）；沒帶關鍵字就印全部；
// 最多印 40 筆（--limit 0 不限）；沒找到會明白印「沒有現成的」。不存索引檔，每次當場掃，所以不會過期。
// （--root <資料夾>：測試用，掃那個資料夾底下的 ui/lib 代替真的 app/ui/lib。）
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildIndex, formatResult, searchIndex, DEFAULT_LIMIT } from '../helpers/export-index.mjs'
import { findOutlets, formatOutlets, readOutlets } from '../helpers/outlet-map.mjs'
import { isMainScript } from '../../../build/lib/root.mjs'

export function parseArgs(argv) {
  const out = { keywords: [], any: false, limit: DEFAULT_LIMIT, root: null }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--any') out.any = true
    else if (a === '--limit') out.limit = Number.parseInt(argv[++i], 10)
    else if (a === '--root') out.root = argv[++i]
    else out.keywords.push(a)
  }
  if (!Number.isInteger(out.limit) || out.limit < 0) throw new Error('--limit 後面要接 0 或正整數（0＝全部印出）')
  return out
}

if (isMainScript(import.meta.url)) {
  try {
    const a = parseArgs(process.argv.slice(2))
    const appRoot = a.root ? path.resolve(a.root) : fileURLToPath(new URL('../../', import.meta.url))
    const entries = buildIndex(appRoot, { dirs: ['ui/lib'], prefix: a.root ? '' : 'app/' })
    const map = a.root || !a.keywords.length ? null : readOutlets(path.join(appRoot, '..'))
    const outlets = map ? findOutlets(map, a.keywords, a) : []
    console.log(formatResult(searchIndex(entries, a.keywords, a), a.keywords, a.root ? 'ui/lib' : 'app/ui/lib', outlets.length))
    if (map) process.stdout.write(formatOutlets(outlets, map.errors, a.limit))
  } catch (e) {
    console.error(`find-existing：${e.message}`)
    process.exitCode = 2
  }
}
