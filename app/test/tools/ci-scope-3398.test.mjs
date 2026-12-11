import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { kindOf, scopeOf } from '../../../ci/scope.mjs'
import { importSpecs } from '../helpers/import-specs.mjs'

const repo = new URL('../../../', import.meta.url)
const exists = f => fs.existsSync(new URL(f, repo))

const TABLE = [
  ['共用層雙端：app/ui/lib', ['app/ui/lib/chat/compose.mjs'], { shots: true, effects: true }],
  ['共用層雙端：app/ui/parts', ['app/ui/parts/setting-home.mjs'], { shots: true, effects: true }],
  ['共用層雙端：app/ui/themes', ['app/ui/themes/base/base.css'], { shots: true, effects: true }],
  ['共用層雙端：app/ui/shells', ['app/ui/shells/transports.mjs'], { shots: true, effects: true }],
  ['共用層雙端：shared', ['shared/test-vectors/a.json'], { shots: true, effects: true }],
  ['手機專屬頁面也不略過（共用層會匯入它）', ['app/ui/pages/m/boot.mjs'], { shots: true, effects: true }],
  ['workflow 一律全跑', ['.github/workflows/asn-backend-tests.yml'], { shots: true, effects: true }],
  ['共用 action 一律全跑', ['.github/actions/x/action.yml'], { shots: true, effects: true }],
  ['ci 一律全跑', ['ci/run-tests.mjs'], { shots: true, effects: true }],
  ['冒煙工具與測試資料一律全跑', ['app/test/smoke/lib/cdp-lib.mjs'], { shots: true, effects: true }],
  ['被畫面工具匯入的 build/lib', ['build/lib/cli-flags.mjs'], { shots: true, effects: true }],
  ['被畫面工具匯入的測試夾具', ['app/test/fake-relay.mjs'], { shots: true, effects: true }],
  ['prep 與打包入口', ['release/prep.mjs', 'build/dicebear-entry.mjs'], { shots: true, effects: true }],
  ['相依清單', ['app/package-lock.json'], { shots: true, effects: true }],
  ['表外路徑預設全跑', ['unknown-top/x.mjs'], { shots: true, effects: true }],
  ['app 底下的表外路徑預設全跑', ['app/unknown/x.bin'], { shots: true, effects: true }],
  ['空清單預設全跑', [], { shots: true, effects: true }],
  ['只動後台', ['supabase/functions/a/index.ts', 'supabase/migrations/1.sql'], { shots: false, effects: false }],
  ['只動文件', ['docs/開發紀律.md', 'README.md'], { shots: false, effects: false }],
  ['只動 Rust', ['app/src-tauri/src/foo.rs', 'app/src-tauri/gen/android/app/x.kt'], { shots: false, effects: false }],
  ['只動節點測試', ['app/test/ui/x.test.mjs', 'app/test/tools/y.test.mjs', 'app/test/golden/css-orphans-baseline.json'], { shots: false, effects: false }],
  ['只動發版腳本', ['release/tag_check.mjs'], { shots: false, effects: false }],
  ['只動圖片：跑截圖不跑設定效果', ['app/ui/img/logo.svg'], { shots: true, effects: false }],
  ['只動觸控目標基準：跑截圖不跑設定效果', ['app/test/golden/hit-targets-baseline.json'], { shots: true, effects: false }],
  ['只動故意改畫面登記：跑截圖不跑設定效果', ['app/test/golden/shots-intended/3281.json'], { shots: true, effects: false }],
  ['只動設定效果基準：跑設定效果不跑截圖', ['app/test/golden/settings-effects.json'], { shots: false, effects: true }],
  ['混合：文件加共用層就跑', ['docs/a.md', 'app/ui/lib/x.mjs'], { shots: true, effects: true }],
  ['混合：文件加表外路徑就跑', ['docs/a.md', 'mystery/x'], { shots: true, effects: true }],
]

test('#3398 範圍表：改到哪些路徑一定跑哪些畫面檢查', () => {
  for (const [label, files, want] of TABLE) {
    const { shots, effects } = scopeOf(files)
    assert.deepEqual({ shots, effects }, want, label)
  }
})

test('#3398 畫面工具真的會匯入的檔，全部都判為全跑（匯入推導，改了匯入關係這條會紅）', () => {
  const entries = ['app/test/smoke/shots/ui-shots.mjs', 'app/test/smoke/shots/hit-targets.mjs', 'app/test/smoke/shots/settings-effects.mjs', 'app/test/smoke/shots/settings-effects-merge.mjs', 'release/prep.mjs']
  const seen = new Set(entries)
  const walk = file => {
    const src = fs.readFileSync(new URL(file, repo), 'utf8')
    for (const spec of importSpecs(src).filter(s => s.startsWith('.'))) {
      const target = path.posix.join(path.posix.dirname(file), spec)
      if (!seen.has(target)) { seen.add(target); walk(target) }
    }
  }
  entries.forEach(walk)
  assert.ok(seen.size > 15, `匯入推導失效：只找到 ${seen.size} 個檔`)
  for (const f of seen) {
    assert.ok(exists(f), `${f}：檔案不存在`)
    const kind = kindOf(f)
    assert.ok(kind === 'all', `${f}：被畫面工具匯入，卻判成 ${kind}（改它可能改變畫面或紀錄，要跑全套）`)
  }
})

test('#3398 畫面工具讀的資料檔判得對：設定效果基準讀得到、觸控基準與故意改畫面登記讀得到', () => {
  const effects = fs.readFileSync(new URL('app/test/smoke/shots/settings-effects.mjs', repo), 'utf8')
  assert.match(effects, /'golden', 'settings-effects\.json'/)
  assert.equal(kindOf('app/test/golden/settings-effects.json'), 'effects')
  const intended = fs.readFileSync(new URL('app/test/smoke/shots/ui-shots-intended.mjs', repo), 'utf8')
  assert.match(intended, /test\/golden\/shots-intended/)
  assert.equal(kindOf('app/test/golden/shots-intended/x.json'), 'shots')
  const hit = fs.readFileSync(new URL('app/test/smoke/shots/hit-targets.mjs', repo), 'utf8')
  assert.match(hit, /hit-targets-baseline\.json/)
  assert.equal(kindOf('app/test/golden/hit-targets-baseline.json'), 'shots')
})

test('#3398 略過名單裡的資料夾，畫面工具的原始碼都沒有讀它（讀了就要從略過名單拿掉）', () => {
  const dir = new URL('app/test/smoke/', repo)
  const files = []
  const walk = d => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else if (/\.mjs$/.test(e.name)) files.push(p) } }
  walk(fileURLToPath(dir))
  const reads = /['"`](?:\.\.\/)+(?:docs|supabase|site|deploy|plugins|cloudflare|patches|archive)\//
  for (const f of files) assert.doesNotMatch(fs.readFileSync(f, 'utf8'), reads, `${f}：讀了略過名單裡的資料夾`)
})

test('#3398 workflow 的 changes 工作用 ci/scope.mjs，不在 workflow 裡另寫路徑清單', () => {
  const wf = fs.readFileSync(new URL('.github/workflows/asn-ui-shots.yml', repo), 'utf8')
  assert.match(wf, /node ci\/scope\.mjs/)
  assert.doesNotMatch(wf, /app\/ui\/\*\|shared\/\*/)
})
