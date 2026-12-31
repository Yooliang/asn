// 手機觸控目標棘輪（#1763 T3，hitTarget 探測）：在無頭 Chrome 開手機設定頁的每一個情境（m-set-*：每類內容頁 × 外觀 × 412／360、狀態類），
// 量所有可點元素（button、a、input、select…）的大小，列出寬或高小於 44px 的。純邏輯在 hit-targets-lib.mjs，守門測試在 test/tools/hit-targets.test.mjs。
//   node test/smoke/shots/hit-targets.mjs                     量一次，跟基準（test/golden/hit-targets-baseline.json）比，有新增或惡化就結束碼 1
//   node test/smoke/shots/hit-targets.mjs --update            量一次，把結果寫成新基準（只在確定違規變少、或情境有增減時用）
//   --only <名稱片段,…>   只量部分情境（只能比對、不能 --update）
//   --out <資料夾>        量測結果存這裡（hit-targets.json、report.md；預設系統暫存的 asn-hit-targets）。測試用 ASN_HIT_TARGETS_LATEST 指到那份 json 就會一起檢查
//   --timeout 毫秒、--browser 路徑
// 只用 --headless；不下載瀏覽器；伺服器只綁 127.0.0.1；瀏覽器程序只關自己記下 PID 的那一棵。
import fs from 'node:fs'
import path from 'node:path'
import { closeTarget, evalValue, makeBrowserSession, secondsSince } from '../lib/cdp-lib.mjs'
import { eachFlag, laneCount, outDirOf, takeDriverFlag } from '../../../../build/lib/cli-flags.mjs'
import { crlfJson, writeFileDeep } from '../../../../build/lib/file-out.mjs'
import { SCENARIOS, findBrowser, probeSource } from '../smoke-lib.mjs'
import { runLanes } from '../lib/lanes.mjs'
import { SHOT_QUIET_CAP_MS, SHOT_QUIET_MS, openReproduciblePage, pagerSettleResult, waitQuiet } from '../lib/scenario-page.mjs'
import { freezeSource } from './ui-shots-lib.mjs'
import { baselineProblems, compareHitTargets, hitTargetSource, lineOf, makeBaseline, sortViolations } from './hit-targets-lib.mjs'
import { exitFlushed, root, uiDir as ui } from '../../../../build/lib/root.mjs'

const BASELINE = path.join(root, 'test', 'golden', 'hit-targets-baseline.json')
const fatal = m => { console.error(`觸控目標量測無法執行：${m}`); process.exit(2) }

const opts = { update: false, only: [], out: '', timeoutMs: 15000, browser: '', lanes: 1 }
eachFlag(process.argv.slice(2), (a, val, raw) => {
  if (a === '--update') opts.update = true
  else if (a === '--lanes') opts.lanes = laneCount(val()) || fatal(`--lanes 要是 1 以上的整數，收到：${raw}`)
  else if (!takeDriverFlag(opts, a, val)) fatal(`不認得的參數：${raw}`)
})
if (opts.update && opts.only.length) fatal('--update 要量全部情境，不能搭配 --only')
if (!(opts.timeoutMs >= 1000)) fatal('--timeout 要是不小於 1000 的毫秒數')

const scenarios = SCENARIOS.filter(s => s.phone === true && s.probe?.setPage && (!opts.only.length || opts.only.some(f => s.name.includes(f))))
if (!scenarios.length) fatal('沒有符合的手機設定頁情境')

let browserPath
try { browserPath = findBrowser({ explicit: opts.browser }) } catch (e) { fatal(e.message) }
if (!fs.existsSync(path.join(ui, 'vendor', 'vue.global.prod.js'))) fatal('ui/vendor 不存在，先執行 node ../release/prep.mjs')

// 跑一個情境（流程同 ui-shots：開頁→假 Tauri→等掛上→設定頁探測打開該類→等滑頁停→凍住畫面）再量
async function measure(cdp, sc, base) {
  const { targetId, S, check: c } = await openReproduciblePage(cdp, sc, { base, timeoutMs: opts.timeoutMs })
  try {
    if (!c.ok) return { error: `沒有掛上：${c.why}` }
    await waitQuiet(S, SHOT_QUIET_MS, SHOT_QUIET_CAP_MS)
    const pv = await evalValue(S, probeSource(sc.probe), true)
    if (!pv?.ok) return { error: `設定頁沒有畫出來：${pv?.why || '沒有回結果'}` }
    await pagerSettleResult(S)
    await evalValue(S, freezeSource(), true)
    const r = await evalValue(S, hitTargetSource())
    if (!r?.ok) return { error: r?.why || '量測沒有回結果' }
    if (!(r.total > 0)) return { error: '量到 0 個可點元素（內頁是空的？）' }
    return { total: r.total, violations: r.violations.map(v => ({ scenario: sc.name, ...v })) }
  } finally { await closeTarget(cdp, targetId) }
}

const out = outDirOf(opts.out, 'asn-hit-targets')
const violations = [], measured = [], failed = []
let targets = 0
const t0 = Date.now()
async function measureOne({ cdp, base }, sc) {
  let r
  try { r = await measure(cdp, sc, base) } catch (e) { r = { error: `量測程序出錯：${e.message}` } }
  if (r.error) { failed.push(`${sc.name}：${r.error}`); console.log(`✗ ${sc.name} ${r.error}`); if (!cdp.alive()) throw new Error('有一個瀏覽器跑到一半不見了'); return }
  measured.push(sc.name); targets += r.total; violations.push(...r.violations)
  console.log(`✓ ${sc.name} 可點元素 ${r.total} 個、小於 44px 的 ${r.violations.length} 個`)
}
const openBrowser = body => {
  const session = makeBrowserSession({ dirs: [ui] })
  return session.run({ browserPath, tmpPrefix: 'asn-hit-', fatal, launch: { fixedScale: true }, onError: e => { throw e }, body: (cdp, [base]) => body({ cdp, base }) })
}
console.log(`觸控目標量測：瀏覽器 ${browserPath}，同時開 ${Math.min(opts.lanes, scenarios.length)} 個；情境 ${scenarios.length} 個`)
await runLanes({ lanes: opts.lanes, jobs: scenarios, open: openBrowser, work: measureOne, onError: e => failed.push(`整體：${e.message}`) })
measured.sort((a, b) => scenarios.findIndex(s => s.name === a) - scenarios.findIndex(s => s.name === b))

const sorted = sortViolations(violations)
fs.mkdirSync(out, { recursive: true })
const latest = { scenarios: measured, targets, violations: sorted }
fs.writeFileSync(path.join(out, 'hit-targets.json'), JSON.stringify(latest, null, 1))
const seconds = secondsSince(t0)
console.log(`觸控目標量測：${measured.length}/${scenarios.length} 個情境量到、可點元素 ${targets} 個、違規 ${sorted.length} 筆、耗時 ${seconds} 秒、結果 ${path.join(out, 'hit-targets.json')}`)
if (failed.length) { console.error(`🔴 有情境沒量到（不能當成沒有違規）：\n  ${failed.join('\n  ')}`); await exitFlushed(1) }

if (opts.update) {
  const b = makeBaseline({ scenarios: measured, violations: sorted })
  const bad = baselineProblems(b)
  if (bad.length) fatal(`產生的基準不一致：${bad.join('；')}`)
  writeFileDeep(BASELINE, crlfJson(b))
  console.log(`已更新基準 ${BASELINE}：${b.total} 筆違規、${Object.keys(b.scenarios).length} 個情境`)
  await exitFlushed(0)
}
if (!fs.existsSync(BASELINE)) { console.error(`沒有基準檔 ${BASELINE}（先用 --update 產生）`); await exitFlushed(1) }
const baseline = JSON.parse(fs.readFileSync(BASELINE, 'utf8'))
const part = opts.only.length ? { ...baseline, violations: baseline.violations.filter(v => measured.includes(v.scenario)), scenarios: Object.fromEntries(Object.entries(baseline.scenarios).filter(([n]) => measured.includes(n))) } : baseline
const cmp = compareHitTargets(part, latest)
const show = (title, list, fn = lineOf) => { if (list.length) console.log(`${title}（${list.length}）\n${list.slice(0, 40).map(v => '  ' + fn(v)).join('\n')}${list.length > 40 ? `\n  …另外 ${list.length - 40} 筆` : ''}`) }
show('🔴 新增的違規', cmp.added)
show('🔴 惡化的違規（最短邊縮短）', cmp.worsened, x => `${lineOf(x.now)}（原本 ${x.was.w}×${x.was.h}）`)
show('改善（可用 --update 更新基準）', cmp.improved)
if (cmp.unmeasured.length) console.log(`🔴 基準裡有、這次沒量到的情境：${cmp.unmeasured.join('、')}`)
console.log(cmp.ok ? `觸控目標棘輪：通過（違規 ${sorted.length} 筆，基準 ${part.violations.length} 筆）` : '觸控目標棘輪：失敗')
await exitFlushed(cmp.ok ? 0 : 1)
