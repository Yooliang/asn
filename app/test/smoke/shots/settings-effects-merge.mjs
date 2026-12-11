import fs from 'node:fs'
import path from 'node:path'
import { eachFlag, outDirOf } from '../../../../build/lib/cli-flags.mjs'
import { crlfJson } from '../../../../build/lib/file-out.mjs'
import { root } from '../../../../build/lib/root.mjs'
import { INCOMPLETE_MARK, compareMergedShards, effectsReportLines, findSecrets } from './settings-effects-lib.mjs'
import { effectScenarios } from './settings-effects-scope.mjs'

const fatal = m => { console.error(`設定效果紀錄合併無法執行：${m}`); process.exit(2) }
const opts = { inDir: '', out: '' }
eachFlag(process.argv.slice(2), (a, val, raw) => {
  if (a === '--in') opts.inDir = val() ?? ''
  else if (a === '--out') opts.out = val() ?? ''
  else fatal(`不認得的參數：${raw}`)
})
if (!opts.inDir) fatal('要用 --in 指定放各片紀錄的資料夾')

const RAW_NAME = 'settings-effects-raw.json'
const rawFilesUnder = dir => fs.existsSync(dir)
  ? fs.readdirSync(dir, { withFileTypes: true }).flatMap(d => (d.isDirectory() ? rawFilesUnder(path.join(dir, d.name)) : d.name === RAW_NAME ? [path.join(dir, d.name)] : []))
  : []

const files = rawFilesUnder(path.resolve(opts.inDir))
console.log(`設定效果紀錄合併：找到 ${files.length} 份分片紀錄`)
const shards = files.map(f => JSON.parse(fs.readFileSync(f, 'utf8')))
const GOLDEN = path.join(root, 'test', 'golden', 'settings-effects.json')
if (!fs.existsSync(GOLDEN)) { console.error(`沒有 golden 檔 ${GOLDEN}`); process.exit(1) }
const golden = JSON.parse(fs.readFileSync(GOLDEN, 'utf8'))

const r = compareMergedShards({ golden, shards, expectedScenarios: effectScenarios.map(s => s.name) })
if (r.incomplete) {
  console.error(`🔴 ${INCOMPLETE_MARK}，略過跟 golden 的比對（不能當成沒有差異，也不是 golden 缺項）：\n  ${r.problems.join('\n  ')}`)
  process.exit(1)
}
const out = outDirOf(opts.out, 'asn-settings-effects-merged')
fs.mkdirSync(out, { recursive: true })
fs.writeFileSync(path.join(out, 'settings-effects.json'), crlfJson(r.latest))

const secrets = findSecrets(JSON.stringify(r.latest))
if (secrets.length) console.error(`🔴 紀錄裡出現疑似金鑰／真實帳號：\n  ${secrets.join('\n  ')}`)
for (const line of effectsReportLines(r.cmp, r.latest.entries.length)) console.log(line)
console.log(`設定效果紀錄合併：${r.latest.scenarios.length}/${effectScenarios.length} 個情境、結果 ${path.join(out, 'settings-effects.json')}`)
process.exit(r.ok && !secrets.length ? 0 : 1)
