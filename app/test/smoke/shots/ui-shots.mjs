// 畫面截圖比對（#1763 T2）：對「基準 ui」與「新 ui」各自跑同一組情境（既有 smoke 情境裡帶 shot 的子集），
// 取得截圖、結構快照，逐情境比對，產出報告。預設只報告、結束碼 0；加 --strict 才在有差異時結束碼 1。
//   node test/smoke/shots/ui-shots.mjs --base <ui 資料夾> --new <ui 資料夾> [--out <資料夾>] [--only 名稱片段,…] [--limit N] [--page m|list|chat…（只跑該頁面的情境）] [--shard i/n（分片並行，每份互不重疊）]
//                             [--strict] [--include-unstable] [--pixel-tolerance 0.001] [--color-tolerance 0] [--jobs 並行情境數，預設 1；大於 1 時畫面可能因計時器而不穩，只在探勘時用] [--timeout 毫秒] [--browser 路徑] [--list]
// 輸出（--out，預設暫存資料夾）：report.md；base/、new/（每情境的 .png 與 .txt 結構快照）；diff/（有差異的情境：差異圖、並排圖、結構差異 .diff）。
// 起瀏覽器、假 Tauri、視窗尺寸、等 Vue 掛上都沿用 smoke-ui／smoke-lib 的做法；只用系統已裝的 Chrome／Edge，不下載；伺服器只綁 127.0.0.1。
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { capturePng, closeTarget, emulateReproducible, evalValue, makeBrowserSession, openTarget, secondsSince, shotFixes, sleep } from '../lib/cdp-lib.mjs'
import { writeFileDeep } from '../../../../build/lib/file-out.mjs'
import { outDirOf } from '../../../../build/lib/cli-flags.mjs'
import { SCENARIOS, findBrowser, probeKind, probeSource } from '../smoke-lib.mjs'
import { applyScenarioViewport, loadScenarioPage, pagerSettleResult, scenarioSource, widenProbe } from '../lib/scenario-page.mjs'
import { enableSmokePage, listenSmokePage, makeSmokeFiles } from '../smoke-input.mjs'
import { shardScenarios, cjkProbeSource, cjkVerdict, toolBroken, compareImages, coverage, decodePng, diffLines, encodePng, formatReport, freezeSource, isMonochrome, parseShotArgs, rowStatus, sampleScenarios, scenarioSkin, scenarioWidth, shotScenarios, sideBySide, snapshotSource, strictFailed, UNSTABLE_SCENARIOS } from './ui-shots-lib.mjs'

const fatal = m => { console.error(`畫面截圖比對無法執行：${m}`); process.exit(2) }

let opts
try { opts = parseShotArgs(process.argv.slice(2)) } catch (e) { fatal(e.message) }

let scenarios = shotScenarios(SCENARIOS, opts.only, { includeUnstable: opts.includeUnstable, page: opts.page })
if (!scenarios.length) fatal(`沒有符合 --only ${opts.only.join(',')}${opts.page ? ` --page ${opts.page}` : ''} 的情境（只有帶 shot 的情境會參與比對）`)
scenarios = shardScenarios(sampleScenarios(scenarios, opts.limit), opts.shard)
if (!scenarios.length) fatal(`--shard ${opts.shard.index}/${opts.shard.total} 分到 0 個情境（分片數比情境多）`)
if (Number(process.env.ASN_SHOTS_REPEAT) > 1 && scenarios.length !== 1) fatal(`ASN_SHOTS_REPEAT 只能用在剛好選到一個情境（現在 ${scenarios.length} 個）`)
if (opts.list) {
  for (const s of scenarios) console.log(`${s.name}\t${s.page}\t${scenarioWidth(s)}\t${scenarioSkin(s)}`)
  const cov = coverage(scenarios)
  if (opts.page || opts.shard) cov.missing = []
  console.log(`共 ${scenarios.length} 個情境${cov.missing.length ? `；缺：${cov.missing.join('、')}` : ''}`)
  process.exit(0)
}

const out = outDirOf(opts.out, 'asn-ui-shots')
const baseUi = path.resolve(opts.base), newUi = path.resolve(opts.new)
const writeReport = md => writeFileDeep(path.join(out, 'report.md'), md)
const baseMeta = { base: baseUi, new: newUi }

// 找不到瀏覽器：清楚說明後提早結束（不讓 PR 紅）；--strict 才算失敗
let browserPath
try { browserPath = findBrowser({ explicit: opts.browser }) } catch (e) {
  console.log(`畫面截圖比對已略過（工具沒有跑，不是「沒有差異」）：${e.message}`)
  console.log(`::warning::畫面截圖比對沒有跑：${e.message}`)
  writeReport(formatReport({ rows: [], meta: { ...baseMeta, skipped: e.message }, opts }))
  process.exit(3)   // 工具壞了固定非 0（步驟是 continue-on-error，不擋 PR，但會顯示警告）
}
for (const [label, dir] of [['--base', baseUi], ['--new', newUi]]) {
  if (!fs.existsSync(path.join(dir, 'pages/m/m.html'))) fatal(`${label} ${dir} 不像 ui 資料夾（找不到 m.html）`)
  if (!fs.existsSync(path.join(dir, 'vendor', 'vue.global.prod.js'))) fatal(`${label} ${dir} 沒有 vendor/（先在那份程式碼裡執行 node ../release/prep.mjs）`)
}
for (const d of ['base', 'new', 'diff']) fs.rmSync(path.join(out, d), { recursive: true, force: true })

// ---- 靜態伺服器（每份 ui 一台，依序是基準、新版）----
const SMOKE_FILES = makeSmokeFiles('asn-shots-files-')
const session = makeBrowserSession({ dirs: [baseUi, newUi], files: () => [SMOKE_FILES] })

// 假後台表固定時間、每個情境只組一次，基準與新版用同一份：見 scenario-page.mjs 的 tableAt

// 跑一個情境（流程同 smoke-ui 的 runScenario：開頁→假 Tauri→等掛上→探測→widen→等滑頁停→截圖），再凍住畫面取結構快照
async function runShot(cdp, sc, base, { wantCjk = false } = {}) {
  const errors = []
  const { targetId, sessionId, S } = await openTarget(cdp)
  const chooserWaiters = []
  const off = listenSmokePage(cdp, sessionId, S, { errors, SMOKE_FILES, chooserWaiters })
  try {
    await enableSmokePage(S)
    await applyScenarioViewport(S, sc)
    await emulateReproducible(S)   // 固定時區、一律減少動態（可重現）
    const { evalCheck, check: mounted } = await loadScenarioPage(S, sc, { base, source: scenarioSource(sc), timeoutMs: opts.timeoutMs })
    let check = mounted
    if (check.ok) { await sleep(1000); check = await evalCheck() }
    const res = { problems: [], png: null, lines: null, cjk: null, notes: [] }
    if (!check.ok) { res.problems.push(`沒有掛上：${check.why}`); return res }
    let probeWhy = ''
    if (sc.probe) {
      try { const v = await evalValue(S, probeSource(sc.probe), true); if (!v?.ok) probeWhy = v?.why || '沒有回結果' } catch (e) { probeWhy = `執行失敗：${e.message}` }
    }
    if (!probeWhy && sc.widen) {
      probeWhy = await widenProbe(S, sc)
      await sleep(300)
    }
    if (probeWhy) res.notes.push(`${probeKind(sc.probe)}：${probeWhy}`)
    if (probeWhy && sc.probe?.setPage) res.problems.push(`設定頁沒有畫出來（${probeWhy}）`)   // 基準與新版同樣畫不出來也不能算「一致」（R9 假綠）
    const settled = await pagerSettleResult(S)
    if (!settled.ok) res.notes.push(`截圖前：${settled.thrown ? settled.thrown.message : (settled.why || '等滑頁停下來時沒有回結果')}`)
    const fz = await evalValue(S, freezeSource(), true)
    if (fz?.dpr !== 1 || (fz?.scale ?? 1) !== 1) res.notes.push(`縮放不是 1（dpr ${fz?.dpr}、scale ${fz?.scale}）`)
    if (wantCjk) res.cjk = cjkVerdict(await evalValue(S, cjkProbeSource()))
    res.lines = await evalValue(S, snapshotSource())
    // #3261 實驗（ASN_SHOTS_FIX 含 raf）：截圖前等所有圖片 decode 完成，再等兩格畫面；預設不做
    if (shotFixes().has('raf')) await evalValue(S, `(async () => { await Promise.all([...document.images].map(i => i.decode().catch(() => {}))); await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))); return true })()`, true)
    // #3261 根因探針（只在連跑模式 REPEAT>1）：候選 blur＝截圖前讓焦點離開；noring＝截圖前把所有 outline 關掉（只驗證用）
    if (REPEAT > 1 && shotFixes().has('blur')) await evalValue(S, `(() => { document.activeElement?.blur?.(); return true })()`, true)
    if (REPEAT > 1 && shotFixes().has('noring')) await evalValue(S, `(() => { const st = document.createElement('style'); st.textContent = '*{outline:none !important}'; document.head.appendChild(st); return true })()`, true)
    if (REPEAT > 1) res.probeBefore = await evalValue(S, plusProbeSource())
    res.png = await capturePng(S)
    if (REPEAT > 1) res.probeAfter = await evalValue(S, plusProbeSource())
    if (errors.length) res.notes.push(`頁面錯誤 ${errors.length} 筆：${errors[0].slice(0, 100)}`)
    return res
  } finally {
    off()
    await closeTarget(cdp, targetId)
  }
}

const rows = []
const t0 = Date.now()
let cjk = null

// #3261 實驗（ASN_SHOTS_REPEAT=N，N>1，且只選到一個情境）：同一情境重複 N 輪，每輪各自開新分頁重新載入、等待、截圖，基準與新版各 N 張。
// 逐輪配對（第 i 輪基準 vs 新版）與同邊穩定性（第 i 張 vs 第 1 張）都以容許值 0 逐像素比；只寫報告，不影響結束碼。預設（N=1）完全不走這條路。
const REPEAT = Math.floor(Number(process.env.ASN_SHOTS_REPEAT) || 1)
let repeatDone = false
// #3261 根因探針：量「＋」按鈕與祖先的位置（含小數）、動畫／轉場、焦點與懸停、合成相關樣式，回傳可 JSON 化的物件
const plusProbeSource = () => `(() => {
  const r = e => { const b = e.getBoundingClientRect(); return [b.x, b.y, b.width, b.height] }
  const props = ['transition', 'animation', 'transform', 'opacity', 'willChange', 'backdropFilter', 'filter', 'outline', 'outlineOffset', 'boxShadow', 'borderRadius', 'border', 'position', 'zIndex', 'overflow', 'contain', 'isolation', 'mixBlendMode', 'display', 'backgroundColor']
  const cs = e => { const c = getComputedStyle(e); const o = {}; for (const p of props) o[p] = c[p]; return o }
  const plus = document.querySelector('.m-chat .compose-main .mc-plus') || document.querySelector('.mc-plus')
  if (!plus) return { noPlus: true }
  const chain = []
  for (let e = plus; e && e !== document.documentElement; e = e.parentElement) chain.push({ tag: e.tagName.toLowerCase() + (e.className && typeof e.className === 'string' ? '.' + e.className.trim().split(/\\s+/).join('.') : ''), rect: r(e), cs: cs(e) })
  const ae = document.activeElement
  const anims = document.getAnimations().map(a => ({ type: a.constructor.name, state: a.playState, target: a.effect?.target ? (a.effect.target.tagName + '.' + (a.effect.target.className || '')) : null, name: a.animationName || a.transitionProperty || null }))
  const ta = document.querySelector('.m-chat .compose-main textarea')
  return {
    t: Math.round(performance.now()),
    dpr: devicePixelRatio, inner: [innerWidth, innerHeight],
    vv: visualViewport ? [visualViewport.width, visualViewport.height, visualViewport.scale, visualViewport.offsetLeft, visualViewport.offsetTop, visualViewport.pageLeft, visualViewport.pageTop] : null,
    scroll: [scrollX, scrollY, document.scrollingElement?.scrollTop, document.scrollingElement?.scrollLeft],
    active: ae ? ae.tagName.toLowerCase() + '.' + (ae.className || '') : null,
    plusFocus: plus.matches(':focus'), plusFocusVisible: plus.matches(':focus-visible'), plusHover: plus.matches(':hover'), plusActive: plus.matches(':active'),
    plusExpanded: plus.getAttribute('aria-expanded'),
    docFocus: document.hasFocus(),
    ta: ta ? { value: ta.value.length, focus: ta.matches(':focus'), selStart: ta.selectionStart, h: ta.getBoundingClientRect().height } : null,
    animCount: anims.length, anims,
    chain,
  }
})()`
const pixelDiffs = (a, b) => {
  if (a.width !== b.width || a.height !== b.height) return { sizeMismatch: `${a.width}x${a.height} vs ${b.width}x${b.height}`, count: -1, list: [], maxDelta: 0 }
  const list = []
  let count = 0, maxDelta = 0
  for (let p = 0; p < a.width * a.height; p++) {
    let d = 0
    for (let c = 0; c < 4; c++) d = Math.max(d, Math.abs(a.data[p * 4 + c] - b.data[p * 4 + c]))
    if (d > 0) { count++; maxDelta = Math.max(maxDelta, d); if (list.length < 8) list.push(`(${p % a.width},${Math.floor(p / a.width)}) 色差 ${d}`) }
  }
  return { count, list, maxDelta }
}
const describeDiff = d => d.sizeMismatch ? `尺寸不同 ${d.sizeMismatch}` : d.count === 0 ? '一致' : `${d.count} 個像素差異（最大色差 ${d.maxDelta}）：${d.list.join('、')}${d.count > d.list.length ? '…' : ''}`
async function repeatMode(cdp, bases) {
  const sc = scenarios[0]
  const imgs = { base: [], new: [] }
  const probs = []
  const probeRows = []
  for (let i = 0; i < REPEAT; i++) {
    const a = await runShot(cdp, sc, bases[0], { wantCjk: !cjk })
    const b = await runShot(cdp, sc, bases[1])
    if (a.cjk) cjk = a.cjk
    for (const [side, r] of [['base', a], ['new', b]]) {
      if (r.problems.length || !r.png) { probs.push(`第 ${i + 1} 輪 ${side}：${r.problems.join('；') || '沒有截圖'}`); imgs[side].push(null) } else imgs[side].push(decodePng(r.png))
      probeRows.push({ round: i + 1, side, sha: r.png ? crypto.createHash('sha1').update(r.png).digest('hex') : null, before: r.probeBefore ?? null, after: r.probeAfter ?? null })
      if (r.png && i === 0) { fs.mkdirSync(path.join(out, 'diff'), { recursive: true }); fs.writeFileSync(path.join(out, 'diff', `${sc.name}.${side}.first.png`), r.png) }
    }
    console.log(`第 ${i + 1}/${REPEAT} 輪完成`)
  }
  const lines = [`# 單情境連跑 ${sc.name}（${REPEAT} 輪，容許值 0，ASN_SHOTS_FIX=${process.env.ASN_SHOTS_FIX || '（無）'}）`, '']
  const section = (title, pairs) => {
    let bad = 0
    const rowsMd = []
    for (const [label, x, y] of pairs) {
      if (!x || !y) { rowsMd.push(`| ${label} | 沒有截圖 |`); continue }
      const d = pixelDiffs(x, y)
      if (d.count !== 0) { bad++; rowsMd.push(`| ${label} | ${describeDiff(d)} |`) }
    }
    lines.push(`## ${title}：有差異輪數 ${bad}／${pairs.length}`, '', ...(rowsMd.length ? ['| 輪 | 結果 |', '|---|---|', ...rowsMd] : ['全部一致']), '')
  }
  section('基準 vs 新版（同輪配對）', imgs.base.map((x, i) => [`第 ${i + 1} 輪`, x, imgs.new[i]]))
  section('基準同邊穩定性（第 i 張 vs 第 1 張）', imgs.base.slice(1).map((x, i) => [`第 ${i + 2} 張`, x, imgs.base[0]]))
  section('新版同邊穩定性（第 i 張 vs 第 1 張）', imgs.new.slice(1).map((x, i) => [`第 ${i + 2} 張`, x, imgs.new[0]]))
  if (probs.length) lines.push('## 出錯', '', ...probs.map(p => `- ${p}`), '')
  // 每輪一行 JSON（探針資料＋該張與同邊第 1 張是否有差異、差異像素），放進 diff/ 隨報告上傳
  for (const row of probeRows) {
    const first = imgs[row.side][0], cur = imgs[row.side][row.round - 1]
    row.diffVsFirst = first && cur ? (row.round === 1 ? 0 : pixelDiffs(first, cur).count) : null
    row.diffList = first && cur && row.round > 1 ? pixelDiffs(first, cur).list : []
  }
  fs.mkdirSync(path.join(out, 'diff'), { recursive: true })
  fs.writeFileSync(path.join(out, 'diff', 'probe.jsonl'), probeRows.map(r => JSON.stringify(r)).join('\n') + '\n')
  writeReport(lines.join('\n'))
  console.log(lines.join('\n'))
  repeatDone = true
}
async function shootAll(cdp, bases) {
  if (REPEAT > 1) return repeatMode(cdp, bases)
  const save = (side, name, r) => {
    fs.mkdirSync(path.join(out, side), { recursive: true })
    if (r.png) fs.writeFileSync(path.join(out, side, `${name}.png`), r.png)
    if (r.lines) fs.writeFileSync(path.join(out, side, `${name}.txt`), r.lines.join('\n') + '\n')
  }
  let next = 0, done = 0
  const rowAt = new Array(scenarios.length)
  const work = async () => {
   for (let i = next++; i < scenarios.length; i = next++) {
    const sc = scenarios[i]
    const ts = Date.now()
    const row = { name: sc.name, page: sc.page.split('?')[0], width: scenarioWidth(sc), skin: scenarioSkin(sc) }
    try {
      // 基準與新版一個接一個跑（同時開兩頁會讓靠計時器的探測讀到不同時間點的畫面，同一份程式碼也會誤報差異）
      const a = await runShot(cdp, sc, bases[0], { wantCjk: !cjk })
      const b = await runShot(cdp, sc, bases[1])
      save('base', sc.name, a); save('new', sc.name, b)
      if (a.cjk) cjk = a.cjk
      const errs = [...a.problems.map(p => `基準 ${p}`), ...b.problems.map(p => `新版 ${p}`)]
      if (errs.length) row.error = errs.join('；')
      else {
        const sd = diffLines(a.lines, b.lines)
        row.structDiff = sd.removed.length + sd.added.length
        const ia = decodePng(a.png), ib = decodePng(b.png)
        row.pixel = compareImages(ia, ib, { colorTolerance: opts.colorTolerance })
        if (isMonochrome(ia) || isMonochrome(ib)) row.blank = true   // 空白頁不能算通過（R9）
        const notesA = a.notes.join('、'), notesB = b.notes.join('、')
        if (notesA || notesB) row.note = notesA === notesB ? notesB : `基準：${notesA || '無'}／新版：${notesB || '無'}`
        if (rowStatus(row, { pixelTolerance: opts.pixelTolerance }) !== 'ok') {
          fs.mkdirSync(path.join(out, 'diff'), { recursive: true })
          if (sd.text) fs.writeFileSync(path.join(out, 'diff', `${sc.name}.struct.diff`), sd.text)
          const d = row.pixel.diffImage ?? { width: ia.width, height: ia.height, data: new Uint8Array(ia.width * ia.height * 4).fill(128) }
          fs.writeFileSync(path.join(out, 'diff', `${sc.name}.png`), encodePng(d))
          fs.writeFileSync(path.join(out, 'diff', `${sc.name}.side.png`), encodePng(sideBySide([ia, ib, d])))
        }
        delete row.pixel.diffImage
      }
    } catch (e) { row.error = `測試程序出錯：${e.message}` }
    rowAt[i] = row
    const st = rowStatus(row, { pixelTolerance: opts.pixelTolerance })
    console.log(`${st === 'ok' ? '✓' : '✗'} [${++done}/${scenarios.length}] ${sc.name} 結構 ${row.structDiff ?? '—'} 像素 ${row.pixel ? (row.pixel.ratio * 100).toFixed(3) + '%' : '—'}${st === 'ok' ? '' : ` ${st}`} ${((Date.now() - ts) / 1000).toFixed(1)}s`)
   }
  }
  await Promise.all(Array.from({ length: Math.min(opts.jobs, scenarios.length) }, work))
  rows.push(...rowAt)
}
await session.run({
  browserPath, tmpPrefix: 'asn-shots-', fatal, launch: { fixedScale: true, detailed: true },
  onLaunch: child => console.log(`畫面截圖比對：瀏覽器 ${browserPath}（PID ${child.pid}）；情境 ${scenarios.length} 個；輸出 ${out}`),
  body: shootAll,
  onError: e => {
    console.error(`畫面截圖比對出錯：${e.message}`)
    rows.push({ name: '(整體)', page: '', width: 0, skin: '', error: e.message })
  },
})

if (repeatDone) process.exit(0)
const seconds = secondsSince(t0)
const cov = coverage(scenarios)
if (opts.page || opts.shard) cov.missing = []   // 只跑某頁或某一片時，矩陣本來就不完整，不當成缺漏警告
const excluded = opts.includeUnstable ? [] : Object.entries(UNSTABLE_SCENARIOS).filter(([n]) => SCENARIOS.some(s => s.name === n && s.shot && (!opts.only.length || opts.only.some(f => n.includes(f)))))
const meta = { ...baseMeta, browser: browserPath, seconds, excluded }
// 中文字檢查一次都沒量到（第一個情境沒掛上、基準側出錯…）：不能當作通過，否則沒有 CJK 字型時全是方框也「一致」
if (!cjk && !rows.some(r => r.name === '(整體)') && scenarios.length) cjk = { ok: false, missing: true, why: '中文字檢查一次都沒量到（情境沒有掛上或基準側出錯）' }
const broken = toolBroken({ rows, meta, cjk })
writeReport(formatReport({ rows, meta, cjk, coverageMissing: cov.missing, opts }))
const failed = strictFailed({ rows, cjk, opts, countMismatch: rows.length !== scenarios.length && !rows.some(r => r.name === '(整體)') })
console.log(`畫面截圖比對：${rows.length} 個情境、耗時 ${seconds} 秒、報告 ${path.join(out, 'report.md')}${cjk && !cjk.ok ? `\n🔴 中文字檢查失敗：${cjk.why}` : ''}`)
if (broken) console.log(`::warning::畫面截圖比對工具自己壞了：${broken}`)
process.exit(broken ? 3 : opts.strict && failed ? 1 : 0)
