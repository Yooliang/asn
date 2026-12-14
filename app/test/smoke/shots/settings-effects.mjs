// 設定項目效果紀錄（#1763 T4）：在無頭 Chrome 開電腦／手機設定頁的每一類，對每個控制項真的操作一次，
// 記下假 Tauri 收到的指令序列、設定檔（me）欄位差異、localStorage 差異，跟 test/golden/settings-effects.json 比。純邏輯在 settings-effects-lib.mjs。
//   node test/smoke/shots/settings-effects.mjs                 量一次，跟 golden 比，有差異結束碼 1
//   ASN_GOLDEN_UPDATE=1 node test/smoke/shots/settings-effects.mjs   重錄 golden（只在「使用者看得到的效果」確定要改時用；只能全量錄，不能搭配 --only）
//   --only <名稱片段,…>  只跑部分情境（例如 list-set-look,m-set-notify），只比對那幾類
//   --out <資料夾>       最新紀錄存這裡（settings-effects.json；預設系統暫存）
//   --timeout 毫秒、--browser 路徑
// 只用 --headless；不下載瀏覽器；伺服器只綁 127.0.0.1；瀏覽器程序只關自己記下 PID 的那一棵。
import fs from 'node:fs'
import path from 'node:path'
import { closeTarget, evalValue, makeBrowserSession, sleep } from '../lib/cdp-lib.mjs'
import { eachFlag, outDirOf, takeDriverFlag } from '../../../../build/lib/cli-flags.mjs'
import { crlfJson, writeFileDeep } from '../../../../build/lib/file-out.mjs'
import { SMOKE_NOW, findBrowser, probeSource } from '../smoke-lib.mjs'
import { openReproduciblePage, pagerSettleResult, reloadScenarioPage, tableAt } from '../lib/scenario-page.mjs'
import { GOLDEN_VERSION, MOUNT_QUIET_MAX_MS, MOUNT_QUIET_MS, SETTLE_AFTER_MS, SETTLE_STABLE_MS, buildEntry, compareEffects, effectsReportLines, entryId, findSecrets, finalizeEffects, fxHelperSource, parseShard, recorderSource, shardArgProblem, shardHasCat } from './settings-effects-lib.mjs'
import { catOf, deskCats, effectScenarios as all, phoneCats, platformOf } from './settings-effects-scope.mjs'
import { root, uiDir as ui } from '../../../../build/lib/root.mjs'

const GOLDEN = path.join(root, 'test', 'golden', 'settings-effects.json')
const fatal = m => { console.error(`設定效果紀錄無法執行：${m}`); process.exit(2) }

const opts = { only: [], out: '', timeoutMs: 15000, browser: '', shard: '' }
eachFlag(process.argv.slice(2), (a, val, raw) => {
  if (a === '--shard') { opts.shard = val() ?? ''; return }
  if (!takeDriverFlag(opts, a, val)) fatal(`不認得的參數：${raw}`)
})
const UPDATE = process.env.ASN_GOLDEN_UPDATE === '1'
if (UPDATE && opts.only.length) fatal('重錄 golden 不能搭配 --only（只能全量）')
const shardProblem = shardArgProblem({ shard: opts.shard, update: UPDATE, only: opts.only })
if (shardProblem) fatal(shardProblem)
const shard = opts.shard ? parseShard(opts.shard) : null

const scenarios = all.filter(s => (!opts.only.length || opts.only.some(f => s.name.includes(f))) && (!shard || shardHasCat(shard, catOf(s))))
if (!scenarios.length) fatal('沒有符合的情境')

let browserPath
try { browserPath = findBrowser({ explicit: opts.browser }) } catch (e) { console.log(`設定效果紀錄已略過（工具沒有跑，不是「沒有差異」）：${e.message}`); console.log(`::warning::設定效果紀錄沒有跑：${e.message}`); process.exit(3) }

const session = makeBrowserSession({ dirs: [ui] })

const SAVE_LABEL = /^(儲存|套用|送出|確認|核准|建立)/
const rootSel = sc => (platformOf(sc) === 'phone' ? '#app.m .m-fourth' : '#app.win .panel-pane')

// 開一頁、打開該類設定、裝上控制項輔助；fn(S) 做事；用完關掉
const live = { page: null, sc: null }
async function dropLive(cdp) {
  if (live.page) await closeTarget(cdp, live.page.targetId)
  live.page = null; live.sc = null
}
async function acquirePage(cdp, sc, base) {
  if (live.page && live.sc === sc) {
    try {
      const c = await reloadScenarioPage(live.page.S, sc, { timeoutMs: opts.timeoutMs })
      if (c.ok) return live.page
      console.warn(`設定效果紀錄：情境 ${sc.name} 重載沒有成功，改開新分頁（原因：${c.why || c.reason || '未提供'}）`)
    } catch (e) { console.warn(`設定效果紀錄：情境 ${sc.name} 重載失敗，改開新分頁（原文：${e && e.message ? e.message : e}）`) }
  }
  await dropLive(cdp)
  const page = await openReproduciblePage(cdp, sc, { base, extraSource: [recorderSource()], timeoutMs: opts.timeoutMs })
  if (!page.check.ok) { await closeTarget(cdp, page.targetId); throw new Error(`沒有掛上：${page.check.why}`) }
  live.page = page; live.sc = sc
  return page
}

async function withPage(cdp, sc, base, fn) {
  const { S } = await acquirePage(cdp, sc, base)
  await evalValue(S, `globalThis.__fxQuiet ? globalThis.__fxQuiet(${MOUNT_QUIET_MS}, ${MOUNT_QUIET_MAX_MS}) : true`, true)
  const pv = await evalValue(S, probeSource(sc.probe), true)
  if (!pv?.ok) throw new Error(`設定頁沒有畫出來：${pv?.why || '沒有回結果'}`)
  await pagerSettleResult(S)
  await evalValue(S, fxHelperSource(rootSel(sc)))
  return await fn(S)
}

const initialMeOf = sc => { try { return JSON.parse(tableAt(sc).store_load?.values?.me ?? '{}') } catch { return {} } }

async function recordScenario(cdp, sc, base) {
  const items = await withPage(cdp, sc, base, S => evalValue(S, '__fx.items()'))
  if (!items?.length) throw new Error('設定頁內沒有找到任何控制項')
  const entries = []
  // 先量一次「不操作」：背景輪詢的指令與頁面自己的預設存檔，之後扣掉
  const doRun = async steps => {
    const run = await withPage(cdp, sc, base, S => evalValue(S, `__fx.run(${JSON.stringify(steps)}, ${SETTLE_AFTER_MS}, ${SETTLE_STABLE_MS})`, true))
    if (!run?.ok) throw new Error(`操作「${steps.map(s => s.label).join('」→「')}」失敗：${run?.why}`)
    return run
  }
  const base0 = await doRun([])
  const idOf = s => `${s.kind}|${s.label}#${s.nth}`
  for (const item of items) {
    const run = await doRun([item])
    entries.push(buildEntry({ platform: platformOf(sc), cat: catOf(sc), item, run, base: base0, initialMe: initialMeOf(sc), nowMs: SMOKE_NOW }))
    // 第二層：這個操作讓畫面多出來的控制項（先按「詳情」才有的按鈕、確認框的按鈕…），各操作一次（再往下不追）
    for (const r2 of run.reveals ?? []) {
      const run2 = await doRun([item, r2])
      entries.push(buildEntry({ platform: platformOf(sc), cat: catOf(sc), item: r2, via: idOf(item), run: run2, base: base0, initialMe: initialMeOf(sc), nowMs: SMOKE_NOW }))
    }
    // 輸入類（文字、數字）單獨輸入不會存：再配「同一層」的儲存類按鈕做「輸入後按儲存」的整串流程（via＝先輸入的那個）
    if (item.kind === 'text' || item.kind === 'number') {
      for (const save of items.filter(x => x.kind === 'button' && SAVE_LABEL.test(x.label))) {
        const run3 = await doRun([item, save])
        entries.push(buildEntry({ platform: platformOf(sc), cat: catOf(sc), item: save, via: idOf(item), run: run3, base: base0, initialMe: initialMeOf(sc), nowMs: SMOKE_NOW }))
      }
    }
  }
  return entries
}

const out = outDirOf(opts.out, 'asn-settings-effects')
const entries = [], failed = []
const t0 = Date.now()
async function recordAll(cdp, [base]) {
  console.log(`設定效果紀錄：瀏覽器 ${browserPath}（PID ${session.pid()}）；情境 ${scenarios.length} 個`)
  for (const sc of scenarios) {
    try { const es = await recordScenario(cdp, sc, base); await dropLive(cdp); entries.push(...es); console.log(`✓ ${sc.name} 控制項 ${es.length} 個`) } catch (e) { failed.push(`${sc.name}：${e.message}`); await dropLive(cdp); console.log(`✗ ${sc.name} ${e.message}`) }
  }
}
await session.run({ browserPath, tmpPrefix: 'asn-fx-', fatal, launch: { fixedScale: true }, body: recordAll, onError: e => failed.push(`整體：${e.message}`) })

const NOTE = '設定項目效果紀錄（#1763 T4）。每筆＝一個控制項真的操作一次後：假 Tauri 收到的指令、設定檔 me 的欄位差異、localStorage 差異。在舊程式上錄，搬完用同一份驗收。重錄：ASN_GOLDEN_UPDATE=1 node test/smoke/shots/settings-effects.mjs'
if (shard) {
  const rawText = JSON.stringify({ version: GOLDEN_VERSION, note: NOTE, shard: opts.shard, deskCats, phoneCats, scenarios: scenarios.map(s => s.name), failed, entries }, null, 1)
  const rawSecrets = findSecrets(rawText)
  if (rawSecrets.length) { console.error(`🔴 紀錄裡出現疑似金鑰／真實帳號，不寫出成品：\n  ${rawSecrets.join('\n  ')}`); process.exit(1) }
  fs.mkdirSync(out, { recursive: true })
  const rawFile = path.join(out, 'settings-effects-raw.json')
  fs.writeFileSync(rawFile, rawText)
  console.log(`設定效果紀錄（分片 ${opts.shard}）：${scenarios.length - failed.length}/${scenarios.length} 個情境、原始控制項 ${entries.length} 個、耗時 ${Math.round((Date.now() - t0) / 1000)} 秒、結果 ${rawFile}（比對由合併步驟做）`)
  if (failed.length) { console.error(`🔴 有情境沒跑完（不能當成沒有差異）：\n  ${failed.join('\n  ')}`); process.exit(1) }
  process.exit(0)
}
const latest = {
  version: GOLDEN_VERSION,
  note: NOTE,
  scenarios: scenarios.map(s => s.name),
  entries: finalizeEffects(entries, { deskCats, phoneCats }),
}
fs.mkdirSync(out, { recursive: true })
fs.writeFileSync(path.join(out, 'settings-effects.json'), JSON.stringify(latest, null, 1))
console.log(`設定效果紀錄：${scenarios.length - failed.length}/${scenarios.length} 個情境、控制項 ${entries.length} 個、耗時 ${Math.round((Date.now() - t0) / 1000)} 秒、結果 ${path.join(out, 'settings-effects.json')}`)
if (failed.length) { console.error(`🔴 有情境沒跑完（不能當成沒有差異）：\n  ${failed.join('\n  ')}`); process.exit(1) }

const secrets = findSecrets(JSON.stringify(latest))
if (secrets.length) { console.error(`🔴 紀錄裡出現疑似金鑰／真實帳號：\n  ${secrets.join('\n  ')}`); process.exit(1) }

if (UPDATE) {
  writeFileDeep(GOLDEN, crlfJson(latest))
  console.log(`已重錄 ${GOLDEN}：${latest.entries.length} 筆`)
  process.exit(0)
}
if (!fs.existsSync(GOLDEN)) { console.error(`沒有 golden 檔 ${GOLDEN}（先用 ASN_GOLDEN_UPDATE=1 錄一份）`); process.exit(1) }
const golden = JSON.parse(fs.readFileSync(GOLDEN, 'utf8'))
const part = opts.only.length ? { ...golden, entries: golden.entries.filter(e => scenarios.some(s => platformOf(s) === e.platform && catOf(s) === e.cat)) } : golden
// 只跑部分情境時，另一個平台沒有一起量，「平台專屬」標記算不出來：沿用 golden 的標記，只比其他欄位
const gMark = new Map(golden.entries.map(e => [entryId(e), e.platformOnly]))
const cmp = compareEffects(part, opts.only.length ? { ...latest, entries: latest.entries.map(e => ({ ...e, platformOnly: gMark.has(entryId(e)) ? gMark.get(entryId(e)) : e.platformOnly })) } : latest)
for (const line of effectsReportLines(cmp, latest.entries.length)) console.log(line)
process.exit(cmp.ok ? 0 : 1)
