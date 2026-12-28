import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { kindOf, pushScope, scopeOf } from '../../../ci/scope.mjs'
import { parseTriggerPaths } from '../../../ci/premerge-check.mjs'
import { loadWorkflow, stepsOf } from '../helpers/workflow-model.mjs'
import { importSpecs } from '../helpers/import-specs.mjs'
import { SKINS } from '../../ui/lib/settings/skin.mjs'

const repo = new URL('../../../', import.meta.url)
const exists = f => fs.existsSync(new URL(f, repo))
const smokeFiles = () => {
  const out = []
  const walk = d => { for (const e of fs.readdirSync(new URL(d, repo), { withFileTypes: true })) { const p = `${d}${e.name}`; if (e.isDirectory()) walk(`${p}/`); else if (e.name.endsWith('.mjs')) out.push(p) } }
  walk('app/test/smoke/')
  return out
}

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
  ['只動 Rust、手機專案、設定檔：畫面工具不讀，不跑', ['app/src-tauri/src/foo.rs', 'app/src-tauri/src/bridge/core.rs', 'app/src-tauri/gen/android/app/x.kt', 'app/src-tauri/Cargo.toml', 'app/src-tauri/tauri.conf.json'], { shots: false, effects: false }],
  ['只動其他 Rust 測試資料：不跑', ['app/src-tauri/tests/fixtures/term-screens/a.txt', 'app/src-tauri/tests/fixtures/grok-models/a.json', 'app/src-tauri/tests/it.rs'], { shots: false, effects: false }],
  ['Rust 加畫面檔：畫面檔照跑', ['app/src-tauri/src/foo.rs', 'app/ui/lib/x.mjs'], { shots: true, effects: true }],
  ['Rust 加探測讀的檔：照跑', ['app/src-tauri/src/foo.rs', 'app/src-tauri/src/lib.rs'], { shots: true, effects: true }],
  ['同名樣式不誤判：lib.rs 只認 src 底下那支', ['app/src-tauri/src/bridge/lib.rs', 'app/src-tauri/lib.rs'], { shots: false, effects: false }],
  ['只動 lib.rs', ['app/src-tauri/src/lib.rs'], { shots: true, effects: true }],
  ['只動 agy 型號樣本', ['app/src-tauri/tests/fixtures/agy-models/sample.txt'], { shots: true, effects: true }],
  ['只動 codex 型號樣本', ['app/src-tauri/tests/fixtures/codex-models/debug-models.json'], { shots: true, effects: true }],
  ['只動節點測試', ['app/test/ui/x.test.mjs', 'app/test/tools/y.test.mjs', 'app/test/golden/css-orphans-baseline.json'], { shots: false, effects: false }],
  ['只動發版腳本', ['release/tag_check.mjs'], { shots: false, effects: false }],
  ['後端網址設定檔的原始檔：prep 會產進畫面，全跑（#4380）', ['shared/backend-config.mjs'], { shots: true, effects: true }],
  ['其他官網檔：不跑', ['site_official/public/index.html', 'site_official/public/link/other.mjs'], { shots: false, effects: false }],
  ['只動 console 站：畫面工具不讀，不跑（#4308）', ['site_console/collector/pack-rules.mjs', 'site_console/public/index.html'], { shots: false, effects: false }],
  ['console 站加畫面檔：畫面檔照跑', ['site_console/public/index.html', 'app/ui/lib/x.mjs'], { shots: true, effects: true }],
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

const PREVIEW_TABLE = [
  ['預覽站本身', ['site_demo/check.mjs'], true],
  ['預覽站的畫面清單', ['site_demo/lib/screens.mjs'], true],
  ['畫面', ['app/ui/pages/list/list.html'], true],
  ['冒煙零件', ['app/test/smoke/lib/cdp-lib.mjs'], true],
  ['prep 與相依清單', ['release/prep.mjs', 'app/package-lock.json'], true],
  ['更新記錄：預覽站的更新頁讀它（#5866）', ['app/CHANGELOG.md'], true],
  ['建置共用檔', ['build/lib/vendor-files.mjs'], true],
  ['後端網址設定檔的原始檔：prep 會產進畫面（#4380）', ['shared/backend-config.mjs'], true],
  ['打包入口', ['build/dicebear-entry.mjs'], true],
  ['實機樣本', ['app/src-tauri/tests/fixtures/agy-models/sample.txt'], true],
  ['只動文件', ['docs/開發紀律.md'], false],
  ['只動 console 站', ['site_console/public/index.html'], false],
  ['只動 Rust', ['app/src-tauri/src/bridge/core.rs'], false],
  ['只動節點測試', ['app/test/tools/web-preview-vendor-3486.test.mjs'], false],
  ['長得像但不是', ['webx/a.mjs', 'app/uix/a.js'], false],
  ['空清單預設跑', [], true],
]

test('#3486 預覽站瀏覽器檢查的範圍：動到 site_demo/、畫面與預覽站讀的檔才跑；site_demo/ 不連帶觸發畫面比對', () => {
  for (const [label, files, want] of PREVIEW_TABLE) assert.equal(scopeOf(files).preview, want, label)
  assert.deepEqual({ shots: scopeOf(['site_demo/check.mjs']).shots, effects: scopeOf(['site_demo/check.mjs']).effects }, { shots: false, effects: false })
})

test('#4379 預覽站建置帶入的每一項，改到底下的檔都要跑預覽站檢查', () => {
  const src = fs.readFileSync(new URL('build/lib/stage-source.mjs', repo), 'utf8')
  const needed = src.match(/const NEEDED = \[([^\]]+)\]/)[1].match(/'[^']+'/g).map(s => s.slice(1, -1))
  assert.ok(needed.length >= 5, '帶入清單讀不到')
  for (const entry of needed) {
    if (entry === 'app/test') {
      assert.equal(scopeOf(['app/test/smoke/lib/cdp-lib.mjs']).preview, true, entry)
      assert.equal(scopeOf(['app/test/fake-relay.mjs']).preview, true, entry)
      continue
    }
    const sample = entry.includes('.') ? entry : `${entry}/x.txt`
    assert.equal(scopeOf([sample]).preview, true, entry)
  }
})

test('#3398 畫面工具真的會匯入的檔，全部都判為全跑（匯入推導，改了匯入關係這條會紅）', () => {
  const entries = [...smokeFiles(), 'release/prep.mjs']
  assert.ok(entries.some(f => f.startsWith('app/test/smoke/probes/')), '入口要含 probes 底下的檔（冒煙登記用動態匯入載入它們）')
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

const DYNAMIC_READS = {
  'app/test/smoke/lib/cdp-lib.mjs': '讀 app/ui（全跑）',
  'app/test/smoke/lib/devtools-port.mjs': '讀呼叫端傳進來的暫存檔',
  'app/test/smoke/shots/hit-targets.mjs': '讀常數基準檔，路徑由資料檔測試逐一驗證',
  'app/test/smoke/shots/settings-effects.mjs': '讀常數 golden，路徑由資料檔測試逐一驗證',
  'app/test/smoke/shots/settings-effects-merge.mjs': '讀常數 golden 與下載的分片紀錄（暫存）',
  'app/test/smoke/shots/shot.mjs': '讀執行時的暫存資料夾',
  'app/test/smoke/shots/ui-shots-intended.mjs': '讀 golden/shots-intended，路徑由資料檔測試驗證',
  'app/test/smoke/probes/phoneShell.mjs': '讀 LIB 常數，來源是 new URL，由下面的掃描解析',
  'app/test/smoke/smoke-shard-gate.mjs': '讀 CI 的暫存資料夾',
  'app/test/smoke/smoke-registry.mjs': '讀 app/test/smoke/probes 資料夾（全跑）',
}
const READ_CALL = /\b(?:readFileSync|readFile|readdirSync|createReadStream)\(\s*([^,)\n]*)/g
const URL_LITERAL = /new URL\(\s*(['"`])(\.[^'"`$]*)\1\s*,\s*import\.meta\.url\s*\)/g
const HERE_LITERAL = /(?<![\w$.])here\(\s*(['"`])(\.[^'"`$]*)\1\s*\)/g

test('#3398 畫面工具讀的檔（new URL 與 readFile 的目標）解析出來，沒有一個落在略過名單（新增的讀檔也擋得到）', () => {
  const files = smokeFiles()
  assert.ok(files.length > 40 && files.some(f => f.includes('/probes/')), `掃描範圍失效：只有 ${files.length} 個檔`)
  const dynamicFound = new Set()
  const targets = new Set()
  for (const f of files) {
    const src = fs.readFileSync(new URL(f, repo), 'utf8')
    for (const m of [...src.matchAll(URL_LITERAL), ...src.matchAll(HERE_LITERAL)]) {
      const target = path.posix.normalize(path.posix.join(path.posix.dirname(f), m[2]))
      targets.add(target)
      for (const t of /\.\w+$/.test(target) ? [target] : [target, target.endsWith('/') ? target : `${target}/`]) assert.notEqual(kindOf(t), 'none', `${f}：讀 ${target}，卻在略過名單裡（kind=none）`)
    }
    for (const m of src.matchAll(READ_CALL)) {
      const arg = m[1].trim()
      if (/^(here\(\s*['"`]\.|fileURLToPath\(\s*new URL\(\s*['"`]\.)/.test(arg)) continue
      const lit = /^(['"`])(\.[^'"`$]*)\1$/.exec(arg)
      if (lit) {
        const target = path.posix.normalize(path.posix.join(path.posix.dirname(f), lit[2]))
        assert.notEqual(kindOf(target), 'none', `${f}：讀 ${target}，卻在略過名單裡`)
        continue
      }
      dynamicFound.add(f)
    }
  }
  for (const want of ['app/src-tauri/tests/fixtures/codex-models/debug-models.json', 'app/src-tauri/tests/fixtures/agy-models/sample.txt', 'app/src-tauri/src/lib.rs', 'app/test/fixtures/pi-list-models-30home.txt']) assert.ok(targets.has(want), `讀檔目標解析失效：沒解析到 ${want}`)
  for (const f of dynamicFound) assert.ok(DYNAMIC_READS[f], `${f}：有解析不出目標的讀檔，要寫進 DYNAMIC_READS 並說明讀的是什麼，或改成 new URL 寫法`)
  for (const f of Object.keys(DYNAMIC_READS)) assert.ok(dynamicFound.has(f), `${f}：DYNAMIC_READS 登記了但已沒有解析不出的讀檔，請拿掉這一筆`)
})

test('#3398 只改冒煙探測會讀的 src-tauri 檔也要跑比對（實際樣本）', () => {
  for (const f of ['app/src-tauri/src/lib.rs', 'app/src-tauri/tests/fixtures/agy-models/sample.txt', 'app/src-tauri/tests/fixtures/codex-models/debug-models.json']) {
    assert.ok(exists(f), `${f}：檔案不存在`)
    assert.equal(scopeOf([f]).shots, true, f)
  }
})

test('#3437 冒煙工具程式碼裡出現的 src-tauri 路徑，每一條都判為全跑（新增讀 Rust 檔的探測會紅）', () => {
  const found = new Set()
  const execPathFiles = []
  for (const f of smokeFiles()) {
    const code = fs.readFileSync(new URL(f, repo), 'utf8').split('\n').filter(l => !/^\s*(\/\/|\*|\/\*)/.test(l)).map(l => l.replace(/\s\/\/.*$/, '')).join('\n')
    for (const m of code.matchAll(/src-tauri\/[\w./-]+/g)) found.add(path.posix.normalize(`app/${m[0]}`))
    if (/['"`]src-tauri['"`]/.test(code)) execPathFiles.push(f)
  }
  for (const want of ['app/src-tauri/src/lib.rs', 'app/src-tauri/tests/fixtures/agy-models/sample.txt', 'app/src-tauri/tests/fixtures/codex-models/debug-models.json']) assert.ok(found.has(want), `${want}：掃描沒找到，掃描失效`)
  for (const t of found) assert.equal(kindOf(t), 'all', `${t}：畫面工具讀它，卻沒判成全跑`)
  assert.deepEqual(execPathFiles, ['app/test/smoke/shots/shot.mjs'], '以片段組路徑指向 src-tauri 的只能是 shot.mjs（執行檔路徑，畫面比對不啟動它）；新增的要先確認會不會讀到')
  const compare = ['ui-shots', 'hit-targets', 'settings-effects', 'settings-effects-merge', 'ui-shots-lib', 'ui-shots-repeat', 'ui-shots-intended', 'settings-effects-lib', 'settings-effects-scope', 'hit-targets-lib']
  for (const n of compare) assert.doesNotMatch(fs.readFileSync(new URL(`app/test/smoke/shots/${n}.mjs`, repo), 'utf8'), /\.\/shot\.mjs/, `${n}：比對工具不可匯入 shot.mjs（它會啟動 Rust 執行檔）`)
})

test('#3398 workflow 的 changes 工作用 ci/scope.mjs，不在 workflow 裡另寫路徑清單', () => {
  const wf = fs.readFileSync(new URL('.github/workflows/asn-ui-shots.yml', repo), 'utf8')
  assert.match(wf, /node ci\/scope\.mjs/)
  assert.doesNotMatch(wf, /app\/ui\/\*\|shared\/\*/)
})

test('#3486 預覽站檢查的工作：看 changes 的 preview、在 PR 與推 main 時跑、先建再檢查、不吞失敗', () => {
  const wf = fs.readFileSync(new URL('.github/workflows/asn-ui-shots.yml', repo), 'utf8').replace(/\r\n/g, '\n')
  const job = wf.match(/^  web-preview:\n([\s\S]*?)(?=^  \S|(?![\s\S]))/m)?.[1] ?? ''
  assert.ok(job, '找不到 web-preview 工作')
  assert.match(job, /needs: changes\n/)
  assert.match(job, /if: needs\.changes\.outputs\.preview == 'true'/)
  assert.match(job, /\bgithub\.event_name\b.*\bpull_request\b/)
  assert.ok(job.indexOf('node site_demo/build.mjs') > 0 && job.indexOf('node site_demo/build.mjs') < job.indexOf('node site_demo/check.mjs --skin ${{ matrix.skin }}'), '要先建再檢查')
  assert.ok(job.indexOf('node release/prep.mjs') < job.indexOf('node site_demo/build.mjs'), '建之前要先產 vendor')
  assert.doesNotMatch(job.replace(/^\s*#.*$/gm, ''), /continue-on-error|\|\| true/)
  assert.match(wf, /preview: \$\{\{ steps\.diff\.outputs\.preview \}\}/)
})

test('#4378 預覽站檢查三套外觀都跑：矩陣清單與 SKINS 全等，彙總守必過檢查名稱', () => {
  const wf = fs.readFileSync(new URL('.github/workflows/asn-ui-shots.yml', repo), 'utf8').replace(/\r\n/g, '\n')
  const bare = wf.replace(/^\s*#.*$/gm, '')
  const job = bare.match(/^  web-preview:\n([\s\S]*?)(?=^  \S|(?![\s\S]))/m)?.[1] ?? ''
  assert.ok(job, '找不到 web-preview 工作')
  const list = job.match(/^\s+skin: \[([^\]]*)\]/m)?.[1].split(',').map(x => x.trim()).filter(Boolean) ?? []
  assert.deepEqual([...list].sort(), [...SKINS].sort(), '矩陣外觀清單要與 SKINS 全等（無多、無少、無重複）')
  assert.match(job, /fail-fast: false/)
  assert.match(job, /^\s+name: 預覽站瀏覽器檢查（\$\{\{ matrix\.skin \}\}）$/m)
  assert.doesNotMatch(job, /check\.mjs --skin (?!\$\{\{ matrix\.skin \}\})/, '檢查指令不准寫死某一套外觀')
  const gate = bare.match(/^  web-preview-gate:\n([\s\S]*?)(?=^  \S|(?![\s\S]))/m)?.[1] ?? ''
  assert.ok(gate, '找不到 web-preview-gate 彙總工作')
  assert.match(gate, /^\s+name: 預覽站瀏覽器檢查$/m)
  assert.equal([...bare.matchAll(/^\s+name: 預覽站瀏覽器檢查$/gm)].length, 1, '必過檢查名稱只能有一個工作')
  assert.match(gate, /needs: \[changes, web-preview, web-app\]/)
  assert.match(gate, /if: always\(\)/); assert.match(gate, /\bgithub\.event_name\b.*\bpull_request\b/)
  assert.doesNotMatch(gate, /continue-on-error|\|\| true/)
  const problems = g => {
    const out = []
    for (const [name, expr] of [['CHANGES', 'needs.changes.result'], ['PREVIEW', 'needs.changes.outputs.preview'], ['CHECK', 'needs.web-preview.result'], ['APP_CHECK', 'needs.web-app.result']]) {
      if (!new RegExp(`^ {10}${name}: \\$\\{\\{ ${expr.replaceAll('.', '\\.')} \\}\\}$`, 'm').test(g)) out.push(`${name} 沒接到 ${expr}`)
    }
    if (!/\[ "\$CHANGES" != "success" \]/.test(g)) out.push('沒檢查 changes 成功')
    if (!/\[ "\$PREVIEW" = "true" \]/.test(g) || !/\[ "\$CHECK" = "success" \] \|\|/.test(g)) out.push('preview=true 時沒檢查預覽站結果 success')
    if (!/\[ "\$PREVIEW" = "false" \]/.test(g) || !/\[ "\$CHECK" = "skipped" \] \|\|/.test(g)) out.push('preview=false 時沒檢查預覽站結果 skipped')
    if (!/\[ "\$APP_CHECK" = "success" \] \|\|/.test(g) || !/\[ "\$APP_CHECK" = "skipped" \] \|\|/.test(g)) out.push('沒檢查網頁版結果 success／skipped')
    if (!/else\n\s+echo "無法辨識的判斷輸出：\$PREVIEW"\n\s+exit 1/.test(g)) out.push('其他輸出值不紅')
    return out
  }
  assert.deepEqual(problems(gate), [])
  const broken = (from, to) => { assert.ok(gate.includes(from), `找不到要改的段落：${from}`); return problems(gate.replace(from, to)).length }
  assert.ok(broken('[ "$CHECK" = "success" ] ||', 'true ||') > 0, '把預覽站結果的比較改成 true')
  assert.ok(broken('[ "$APP_CHECK" = "success" ] ||', 'true ||') > 0, '把網頁版結果的比較改成 true')
  assert.ok(broken('if [ "$PREVIEW" = "true" ]; then\n            [ "$CHECK" = "success" ] || { echo "預覽站檢查結果不是 success（$CHECK）"; exit 1; }', 'if [ "$PREVIEW" = "true" ]; then\n            true') > 0, 'PREVIEW=true 分支不比結果')
  assert.ok(broken('[ "$CHECK" = "skipped" ] ||', 'true ||') > 0, 'preview=false 時不檢查略過')
  assert.ok(broken('CHECK: ${{ needs.web-preview.result }}', 'CHECK: success') > 0, 'CHECK 寫死 success')
  assert.ok(broken('if [ "$CHANGES" != "success" ]; then', 'if false; then') > 0, '不檢查 changes 成功')
})

test('#4378 第 2 項：預覽站檢查推 main 也跑、其餘工作推 main 不跑、連續推送不互相取消、失敗有主線通知', () => {
  const shots = fs.readFileSync(new URL('.github/workflows/asn-ui-shots.yml', repo), 'utf8').replace(/\r\n/g, '\n')
  const alert = fs.readFileSync(new URL('.github/workflows/asn-main-alert.yml', repo), 'utf8').replace(/\r\n/g, '\n')
  const eventCond = kind => ['github.event_name', '==', `'${kind}'`].join(' ')
  const problems = (shotsRaw, alertRaw) => {
    const out = []
    const s = loadWorkflow(shotsRaw, 'asn-ui-shots.yml')
    const a = loadWorkflow(alertRaw, 'asn-main-alert.yml')
    if (s.error) out.push(`YAML 解析失敗：${s.error}`)
    if (a.error) out.push(`YAML 解析失敗：${a.error}`)
    if (out.length) return out
    const on = s.wf.on ?? {}
    if (!('pull_request' in on)) out.push('少了 pull_request 觸發')
    if (!('workflow_dispatch' in on)) out.push('少了 workflow_dispatch 觸發')
    const push = on.push ?? {}
    if (JSON.stringify(push.branches ?? null) !== JSON.stringify(['main'])) out.push(`push 觸發只准推 main，現在是 ${JSON.stringify(push.branches ?? null)}`)
    if ('paths' in push || 'paths-ignore' in push) out.push('push 觸發不准用路徑篩選，推 main 一律要跑預覽站檢查')
    const group = String(s.wf.doc.concurrency?.group ?? '')
    if (!group.includes('github.event.pull_request.number')) out.push('concurrency 群組沒有用 PR 編號，同一張 PR 的舊檢查不會被取消')
    if (!group.includes('github.sha')) out.push('concurrency 群組沒有帶提交，推 main 連續兩次會互相取消')
    if (group.includes('github.ref')) out.push('concurrency 群組用了 github.ref，推 main 共用同一個群組會互相取消')
    if (String(s.wf.doc.concurrency?.['cancel-in-progress']) !== 'true') out.push('concurrency 沒有 cancel-in-progress: true')
    const jobs = s.wf.jobs
    const ifOf = id => String(jobs[id]?.if ?? '')
    if (!jobs.changes) out.push('找不到 changes 工作')
    else if (jobs.changes.if !== undefined) out.push('changes 工作有 if，推 main 時可能不跑、preview 輸出就不存在')
    const diffRun = stepsOf(jobs.changes).find(step => step.id === 'diff')?.run ?? ''
    if (!diffRun.includes('if [ "$EVENT" != "pull_request" ]') || !/emit true "不是 pull_request/.test(diffRun)) out.push('changes 遇到不是 pull_request 的事件沒有一律輸出 true，推 main 時 preview 不保證是 true')
    if (!ifOf('web-preview').includes("needs.changes.outputs.preview == 'true'")) out.push('web-preview 沒有看 changes 的 preview 輸出')
    if (!ifOf('web-preview').includes(eventCond('pull_request'))) out.push('web-preview 在 PR 上不跑')
    if (!ifOf('web-preview').includes(eventCond('push'))) out.push('web-preview 推 main 時不跑')
    if (ifOf('web-preview').includes('workflow_dispatch')) out.push('web-preview 手動觸發也會跑，手動觸發只准跑單情境連跑')
    if (!ifOf('web-app').includes("needs.changes.outputs.preview == 'true'")) out.push('web-app 沒有看 changes 的 preview 輸出')
    if (!ifOf('web-app').includes(eventCond('pull_request')) || !ifOf('web-app').includes(eventCond('push'))) out.push('web-app 在 PR 或推 main 時不跑')
    if (!ifOf('web-preview-gate').includes('always()')) out.push('web-preview-gate 沒有 always()，web-preview 紅了彙總不會跑')
    if (!ifOf('web-preview-gate').includes(eventCond('pull_request'))) out.push('web-preview-gate 在 PR 上不跑')
    if (!ifOf('web-preview-gate').includes(eventCond('push'))) out.push('web-preview-gate 推 main 時不跑')
    if (ifOf('web-preview-gate').includes('workflow_dispatch')) out.push('web-preview-gate 手動觸發也會跑')
    for (const [id, job] of Object.entries(jobs)) {
      if (['changes', 'web-preview', 'web-app', 'web-preview-gate'].includes(id)) continue
      const cond = String(job?.if ?? '')
      if (!cond) out.push(`${id} 沒有 if，推 main 時也會跑`)
      else if (cond.includes("'push'")) out.push(`${id} 推 main 時會跑，推 main 只准跑預覽站檢查`)
      else if (!cond.includes('pull_request') && !cond.includes('workflow_dispatch')) out.push(`${id} 的 if 沒有把事件限在 pull_request 或 workflow_dispatch`)
    }
    const watched = a.wf.on?.workflow_run?.workflows ?? []
    if (!watched.includes(s.wf.doc.name)) out.push(`主線失敗通知沒有監看「${s.wf.doc.name}」，預覽站檢查在主線紅了沒人知道`)
    const types = a.wf.on?.workflow_run?.types ?? []
    if (!types.includes('completed')) out.push('主線失敗通知不是在 workflow 跑完時觸發')
    const alertIf = String(a.wf.jobs.alert?.if ?? '')
    if (!alertIf.includes("github.event.workflow_run.event == 'push'")) out.push('主線失敗通知沒有限 push 事件')
    if (!alertIf.includes("github.event.workflow_run.head_branch == 'main'")) out.push('主線失敗通知沒有限 main 分支')
    if (!alertIf.includes("conclusion == 'failure'") || !alertIf.includes("conclusion == 'timed_out'")) out.push('主線失敗通知沒有涵蓋失敗與逾時')
    return out
  }
  assert.deepEqual(problems(shots, alert), [])
  const diffRun = stepsOf(loadWorkflow(shots, 'asn-ui-shots.yml').wf.jobs.changes).find(step => step.id === 'diff').run
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shots-push-'))
  try {
    const outFile = path.join(dir, 'out')
    const r = spawnSync('bash', ['-c', diffRun], { encoding: 'utf8', env: { ...process.env, EVENT: 'push', BASE_SHA: '', GITHUB_OUTPUT: outFile } })
    if (!r.error) {
      assert.equal(r.status, 0, `changes 在 push 事件結束碼 ${r.status}：${r.stderr}`)
      const outputs = Object.fromEntries(fs.readFileSync(outFile, 'utf8').split('\n').filter(Boolean).map(l => l.split('=')))
      assert.deepEqual(outputs, { run: 'true', effects: 'true', preview: 'true' }, 'push 事件 changes 要輸出 preview=true')
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
  const brokenShots = (from, to, label) => { assert.ok(shots.includes(from), `找不到要改的段落：${label}`); return problems(shots.replace(from, to), alert).length }
  const brokenAlert = (from, to, label) => { assert.ok(alert.includes(from), `找不到要改的段落：${label}`); return problems(shots, alert.replace(from, to)).length }
  assert.ok(brokenShots('  push:\n    branches:\n      - main\n', '', '拿掉 push 觸發') > 0, '拿掉 push 觸發')
  assert.ok(brokenShots('      - main\n  workflow_dispatch:', '      - dev\n  workflow_dispatch:', 'push 改成只推 dev') > 0, 'push 改成只推 dev')
  assert.ok(brokenShots(`if: needs.changes.outputs.preview == 'true' && (${eventCond('pull_request')} || ${eventCond('push')})`, `if: needs.changes.outputs.preview == 'true' && ${eventCond('pull_request')}`, 'web-preview 拿掉 push') > 0, 'web-preview 拿掉 push')
  assert.ok(brokenShots(`if: always() && (${eventCond('pull_request')} || ${eventCond('push')})`, `if: always() && ${eventCond('pull_request')}`, 'web-preview-gate 拿掉 push') > 0, 'web-preview-gate 拿掉 push')
  assert.ok(brokenShots(`if: needs.changes.outputs.run == 'true' && ${eventCond('pull_request')}`, `if: needs.changes.outputs.run == 'true' && (${eventCond('pull_request')} || ${eventCond('push')})`, '非預覽工作放行 push') > 0, '非預覽工作放行 push')
  assert.ok(brokenShots('github.event.pull_request.number || github.sha', 'github.event.pull_request.number || github.ref', 'concurrency 改回 github.ref') > 0, 'concurrency 改回 github.ref')
  assert.ok(brokenShots('emit true "不是 pull_request 事件，一律跑"', 'emit false "不是 pull_request 事件，一律跑"', 'changes 非 PR 改輸出 false') > 0, 'changes 非 PR 改輸出 false')
  assert.ok(brokenAlert('      - ASN 畫面截圖比對\n', '', '主線通知拿掉監看名稱') > 0, '主線通知拿掉監看名稱')
  assert.ok(brokenAlert("conclusion == 'failure'", "conclusion == 'success'", '主線通知不看失敗') > 0, '主線通知不看失敗')
})

test('#3893 pushScope：照 workflow 推主線的路徑判斷要不要跑；清單空、沒有推主線的路徑都當要跑', () => {
  const linux = fs.readFileSync(new URL('.github/workflows/asn-linux-build.yml', repo), 'utf8')
  assert.deepEqual(pushScope(linux, ['docs/a.md', 'README.md']), { run: false, hits: [] })
  assert.deepEqual(pushScope(linux, ['docs/a.md', 'app/ui/a.mjs', '']), { run: true, hits: ['app/ui/a.mjs'] })
  assert.equal(pushScope(linux, ['', ' ']).run, true)
  assert.equal(pushScope('on:\n  pull_request:\n    paths:\n      - a/**\n', ['b/x']).run, true)
  assert.equal(pushScope('on:\n  push:\n    branches:\n      - main\n    paths:\n      - a/**\n      - \'!a/x\'\n  pull_request:\n    paths:\n      - b/**\n', ['b/y', 'a/x']).run, false)
  const cli = input => spawnSync(process.execPath, ['ci/scope.mjs', '--workflow', '.github/workflows/asn-linux-build.yml'], { cwd: repo, input, encoding: 'utf8' })
  assert.equal(cli('docs/a.md\n').stdout, 'run=false\n')
  assert.equal(cli('docs/a.md\napp/a.mjs\n').stdout, 'run=true\n')
  assert.notEqual(spawnSync(process.execPath, ['ci/scope.mjs', '--workflow', '沒有這個檔.yml'], { cwd: repo, input: 'a\n', encoding: 'utf8' }).status, 0)
})

test('#3893 沒有推主線觸發的 workflow（終端機自建）：照 scope.mjs 登記的路徑判斷；沒登記的當要跑', () => {
  const wez = fs.readFileSync(new URL('.github/workflows/wezterm-build.yml', repo), 'utf8')
  assert.equal(pushScope(wez, ['docs/a.md', 'app/ui/a.mjs'], 'wezterm-build.yml').run, false)
  for (const f of ['patches/wezterm/0001-a.patch', 'build/wezterm/wezterm-build-linux.sh', 'build/wezterm/wezterm-aarch64-release.mjs', '.github/workflows/wezterm-build.yml']) assert.deepEqual(pushScope(wez, ['docs/a.md', f], 'wezterm-build.yml'), { run: true, hits: [f] }, f)
  assert.equal(pushScope(wez, ['build/wezterm/README.md'], 'wezterm-build.yml').run, false)
  assert.equal(pushScope(wez, ['docs/a.md'], '別支.yml').run, true)
  const cli = input => spawnSync(process.execPath, ['ci/scope.mjs', '--workflow', '.github/workflows/wezterm-build.yml'], { cwd: repo, input, encoding: 'utf8' }).stdout
  assert.equal(cli('docs/a.md\n'), 'run=false\n')
  assert.equal(cli('docs/a.md\npatches/wezterm/x.patch\n'), 'run=true\n')
})

test('#4412 網頁版部署（沒有推主線觸發）：照 scope.mjs 登記的路徑判斷要不要演練；流程檔、site_webapp、固定版本檔與線上核對零件改了要跑，畫面與文件不跑', () => {
  const web = fs.readFileSync(new URL('.github/workflows/webapp-deploy.yml', repo), 'utf8')
  assert.ok(!parseTriggerPaths(web, 'push').paths, '這支沒有推主線的路徑，PR 範圍只看 scope.mjs 登記的')
  for (const f of ['.github/workflows/webapp-deploy.yml', 'site_webapp/firebase.json', 'site_webapp/html-signoff.json', 'site_webapp/deploy.mjs', 'release/FIREBASE_TOOLS_VERSION', 'release/online_checks.mjs']) assert.deepEqual(pushScope(web, ['docs/a.md', f], 'webapp-deploy.yml'), { run: true, hits: [f] }, f)
  for (const f of ['docs/a.md', 'app/ui/parts/roster-row.mjs', 'release/prep.mjs', '.github/workflows/site-deploy.yml', 'site_demo/build.mjs']) assert.equal(pushScope(web, [f], 'webapp-deploy.yml').run, false, f)
  const cli = input => spawnSync(process.execPath, ['ci/scope.mjs', '--workflow', '.github/workflows/webapp-deploy.yml'], { cwd: repo, input, encoding: 'utf8' }).stdout
  assert.equal(cli('docs/a.md\n'), 'run=false\n')
  assert.equal(cli('docs/a.md\nsite_webapp/README.md\n'), 'run=true\n')
})

test('#4411 LINE 入口部署（沒有推主線觸發）：流程檔、site_liff、共用的部署零件與固定版本檔改了要跑演練，畫面與文件不跑', () => {
  const liff = fs.readFileSync(new URL('.github/workflows/liff-deploy.yml', repo), 'utf8')
  assert.ok(!parseTriggerPaths(liff, 'push').paths, '這支沒有推主線的路徑，PR 範圍只看 scope.mjs 登記的')
  for (const f of ['.github/workflows/liff-deploy.yml', 'site_liff/firebase.json', 'site_liff/deploy.mjs', 'site_webapp/deploy.mjs', 'release/FIREBASE_TOOLS_VERSION', 'release/online_checks.mjs']) assert.deepEqual(pushScope(liff, ['docs/a.md', f], 'liff-deploy.yml'), { run: true, hits: [f] }, f)
  for (const f of ['docs/a.md', 'app/ui/pages/liff/liff.js', 'site_webapp/firebase.json', '.github/workflows/webapp-deploy.yml', 'site_demo/build.mjs']) assert.equal(pushScope(liff, [f], 'liff-deploy.yml').run, false, f)
  const cli = input => spawnSync(process.execPath, ['ci/scope.mjs', '--workflow', '.github/workflows/liff-deploy.yml'], { cwd: repo, input, encoding: 'utf8' }).stdout
  assert.equal(cli('docs/a.md\n'), 'run=false\n')
  assert.equal(cli('docs/a.md\nsite_liff/README.md\n'), 'run=true\n')
})

test('#3893 Linux 建置的 scope 用 ci/scope.mjs 判斷 core，只取出判斷要的三個資料夾，跑的時候不帶 token', () => {
  const steps = stepsOf(loadWorkflow(fs.readFileSync(new URL('.github/workflows/asn-linux-build.yml', repo), 'utf8'), 'asn-linux-build.yml').wf.jobs.scope)
  const co = steps.find(st => /^actions\/checkout@/.test(st.uses ?? ''))
  assert.ok(co, 'scope 要先取出 ci/scope.mjs 才能判斷')
  assert.equal(String(co.with['persist-credentials']), 'false')
  assert.equal(String(co['continue-on-error']), 'true', '取不出來時要讓下一步把 core 當成在範圍，不是整個 scope 紅')
  assert.deepEqual(co.with['sparse-checkout'].trim().split('\n').map(l => l.trim()), ['ci', 'build/lib', '.github/workflows'])
  const run = steps.find(st => st.id === 's').run
  assert.match(run, /env -u GH_TOKEN node ci\/scope\.mjs --linux-build \.github\/workflows\/asn-linux-build\.yml/)
  assert.doesNotMatch(run, /supabase\/\(migrations/, 'core 的路徑不在 workflow 裡另寫一份')
})
