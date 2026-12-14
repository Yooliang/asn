// #2751 手機外殼（AsnBridge.kt）出錯不再空吞：匯出失敗、打不開「下載」清單，使用者看到白話、原因（代碼＋去掉路徑檔名的原文）進 ui.log。
// 這支分兩半：
//   前端那一半：用真的 androidBridge、savePhotoOnPhone、openDownloadsOnPhone、installUiLog、createPhoneSaved，外殼用假的（它回的 JSON 照 Kotlin 的 ExportedItem.failureJson）；
//   Kotlin 那一半：本機沒有 Java／Kotlin，單元測試（ExportedItemTest.kt）跑不了，所以這裡用「讀原文」的靜態守門：空的 catch、`return ""`、
//   代碼和前端對不上、引用不存在的常數，都會紅。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { androidBridge, openDownloadsOnPhone, savePhotoOnPhone } from '../../ui/lib/mobile/mobile.mjs'
import { BRIDGE_FAIL_CODES, EXPORT_FAIL_DEFAULT, OPEN_FAIL_TEXT, exportFailText, parseExportResult, parseOpenResult } from '../../ui/lib/mobile/mobile-saved.mjs'
import { installUiLog } from '../../ui/lib/core/ui-log.mjs'
import { plainMessage } from '../../ui/lib/notice/plain-errors.mjs'
import { phoneStack } from '../helpers/phone-shell.mjs'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '../..')
const ktDir = path.join(root, 'src-tauri/gen/android/app/src')
const readKt = (...p) => fs.readFileSync(path.join(ktDir, ...p), 'utf8').replace(/\r\n/g, '\n')
const bridgeKt = readKt('main/java/tw/yooliang/asn/AsnBridge.kt')
const itemKt = readKt('main/java/tw/yooliang/asn/ExportedItem.kt')
const itemTestKt = readKt('test/java/tw/yooliang/asn/ExportedItemTest.kt')
const readUi = (...p) => fs.readFileSync(path.join(root, 'ui', ...p), 'utf8').replace(/\r\n/g, '\n')

const stripComments = s => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')
// 每個 catch (…) { … } 的內容（大括號配對）
function catchBodies(src) {
  const out = []
  for (const m of src.matchAll(/catch \(\w+: [\w.]+\) \{/g)) {
    const from = m.index + m[0].length
    let depth = 1, i = from
    while (i < src.length && depth > 0) { const c = src[i++]; if (c === '{') depth++; else if (c === '}') depth-- }
    out.push(src.slice(from, i - 1))
  }
  return out
}
const fnSlice = (src, from, to) => src.slice(src.indexOf(from), src.indexOf(to))

// 真資料：手機上收到的檔案長這樣（App 私有資料夾底下），檔名是真的中文檔名
const PRIVATE_PATH = '/data/user/0/tw.yooliang.asn/files/.irori-asn/received/十二月電費單.pdf'
const FILE_NAME = '十二月電費單'
const A = '00000000-0000-4000-8000-000000000001'
// Kotlin safeDetail 實際會回的原文（路徑與檔名已拿掉）
const ENOSPC = 'IOException: write failed: ENOSPC (No space left on device)'
const failJson = (code, detail = '') => JSON.stringify({ error: code, detail })
const shellWith = methods => ({ AsnAndroid: { vibrate() {}, ...methods } })

// ---------- Kotlin 那一半：讀原文的靜態守門 ----------

test('#2751 AsnBridge.kt：每個 catch 都有內容，而且都留 log 或回報失敗（不空吞）', () => {
  const bodies = catchBodies(bridgeKt)
  assert.ok(bodies.length >= 6, `應該抓得到 exportFile、清理、顯示名稱、openDownloads、輸入解析等處的 catch，只抓到 ${bodies.length} 個`)
  for (const b of bodies) {
    const code = stripComments(b).trim()
    assert.ok(code, '不能有空的 catch')
    assert.match(code, /warn\(|Log\.w\(|failWith\(|fail\(|failureJson\(/, `catch 裡要留 log 或回報失敗：${code.slice(0, 80)}`)
  }
  assert.doesNotMatch(bridgeKt, /catch \(\w+: [\w.]+\) \{\s*\}/, '沒有 catch { } 這種寫法')
})

test('#2751 exportFile：失敗一律回帶原因代碼的 JSON，不再有 return ""；openDownloads 回字串、不再是沒有回傳值', () => {
  const fn = stripComments(fnSlice(bridgeKt, 'fun exportFile(', 'fun openDownloads('))
  assert.doesNotMatch(fn, /return ""/, 'exportFile 裡不能再有 return ""（失敗原因要分得出來）')
  for (const code of ['OLD_ANDROID', 'SOURCE_MISSING', 'SOURCE_CHANGED', 'NOT_CREATED', 'NO_OUTPUT', 'NOT_PUBLISHED']) assert.match(fn, new RegExp(`fail\\(ExportedItem\\.${code}`), `exportFile 要有 ${code} 這條失敗路徑`)
  assert.match(fn, /catch \(e: Exception\) \{[\s\S]*?return failWith\(e,/, '例外走 failWith：代碼加去掉路徑檔名的原文')
  assert.match(fn, /safeDetail|failWith/, '原文要經過 safeDetail 才出去')
  assert.match(bridgeKt, /fun openDownloads\(\): String/, 'openDownloads 要回成功與否')
  assert.doesNotMatch(bridgeKt, /fun openDownloads\(\) \{/, '不能退回沒有回傳值的寫法')
  const open = stripComments(fnSlice(bridgeKt, 'fun openDownloads(', 'fun exportedStillThere('))
  assert.match(open, /task\.get\(OPEN_WAIT_SECONDS, TimeUnit\.SECONDS\)/, '等主執行緒有時限，不無限等')
  assert.match(open, /catch \(e: Exception\) \{[\s\S]*?task\.cancel\(false\)[\s\S]*?failureJson\(ExportedItem\.FAILED/, '逾時回失敗，而且把還沒輪到的動作取消（不在說失敗之後才補開）')
  assert.doesNotMatch(stripComments(fnSlice(bridgeKt, 'fun exportedStillThere(', 'private fun itemState(')), /return "\[\]"/, '輸入壞掉不再靜靜回空陣列')
})

test('#2751 ExportedItem.stillThere：丟例外的項目仍是 unknown，但每個例外都交給 onError，AsnBridge 接上並留 log', () => {
  const still = fnSlice(itemKt, 'fun stillThere(', 'fun stillThereJson(')
  assert.match(still, /onError: \(Exception\) -> Unit/)
  assert.match(still, /catch \(e: Exception\) \{\s*onError\(e\)\s*UNKNOWN\s*\}/, '例外要先交給 onError 再回 unknown')
  assert.match(bridgeKt, /ExportedItem\.stillThereJson\(list, \{ e -> failed \+= 1;/, 'AsnBridge 要接 onError')
  assert.match(bridgeKt, /if \(firstError != null\) warn\(/, '整批結束後留一行 log')
})

test('#2751 失敗代碼：Kotlin 的常數、Kotlin 單元測試、前端的 BRIDGE_FAIL_CODES 三邊逐個對得上', () => {
  const region = itemKt.slice(itemKt.indexOf('// ---------- 失敗的回報（#2751）'), itemKt.indexOf('const val OK_JSON'))
  assert.ok(region.length > 200, '找得到失敗代碼那一段')
  const kotlinCodes = [...region.matchAll(/const val [A-Z_]+ = "([a-z_]+)"/g)].map(m => m[1])
  assert.deepEqual([...kotlinCodes].sort(), [...BRIDGE_FAIL_CODES].sort(), 'Kotlin 與前端的代碼要一模一樣')
  assert.equal(new Set(BRIDGE_FAIL_CODES).size, BRIDGE_FAIL_CODES.length, '代碼不重複')
  for (const c of BRIDGE_FAIL_CODES) assert.ok(itemTestKt.includes(`"${c}"`), `ExportedItemTest.kt 的代碼清單要有 ${c}`)
})

test('#2751 AsnBridge.kt 用到的 ExportedItem 成員都真的存在（本機編譯不了，先對名字）', () => {
  const declared = new Set([...itemKt.matchAll(/(?:const val|fun|val) (\w+)/g)].map(m => m[1]))
  const used = new Set([...stripComments(bridgeKt).matchAll(/ExportedItem\.(\w+)/g)].map(m => m[1]))
  assert.ok(used.size >= 10, '應該抓得到橋用到的成員')
  assert.deepEqual([...used].filter(n => !declared.has(n)), [], 'AsnBridge 引用了 ExportedItem 沒有的成員')
})

test('#2751 ExportedItem.kt 的失敗原文只留「類別＋去掉路徑的訊息」：safeDetail 有拿掉路徑、位址、傳進來的檔名的邏輯', () => {
  const fn = fnSlice(itemKt, 'fun safeDetail(', 'private val ERRNO')
  assert.match(fn, /hide\.sortedByDescending/, '傳進來的路徑與檔名要先拿掉')
  assert.match(fn, /firstPathStart\(msg\)/, '訊息裡的路徑要拿掉')
  assert.match(fn, /\.take\(DETAIL_MAX\)/, '限長')
  assert.match(bridgeKt, /listOfNotNull\(path, known\?\.path, known\?\.name\)/, '匯出出錯時，原路徑、解開後的路徑、檔名都要交給 safeDetail 拿掉')
})

// ---------- 前端那一半 ----------

test('#2751 匯出失敗：每一種原因代碼都出白話句（不出現代碼與原文），記錄有代碼與原文，沒有路徑與檔名', async () => {
  const texts = new Set()
  for (const code of BRIDGE_FAIL_CODES) {
    const logs = []
    const detail = code === 'no_space' ? ENOSPC : `IllegalStateException: ${code}`
    const b = androidBridge(shellWith({ exportFile: () => failJson(code, detail) }), { log: m => logs.push(m) })
    const err = await savePhotoOnPhone(PRIVATE_PATH, b).then(() => null, e => e)
    assert.ok(err, `${code}：要丟白話錯誤，不能假裝存好了`)
    assert.equal(err.message, exportFailText(code))
    assert.equal(plainMessage(err), err.message, '底部那一條（plainMessage）顯示的就是這句')
    assert.doesNotMatch(err.message, /[a-z]+_[a-z]+|ENOSPC|Exception|content:|\/data\//, `${code}：畫面上不出現代碼或原文`)
    assert.equal(logs.length, 1, `${code}：記錄一行`)
    assert.ok(logs[0].includes(code) && logs[0].includes(detail), `${code}：記錄有代碼與原文：${logs[0]}`)
    assert.ok(!logs[0].includes(PRIVATE_PATH) && !logs[0].includes(FILE_NAME), `${code}：記錄沒有路徑與檔名`)
    texts.add(err.message)
  }
  assert.ok(texts.has(EXPORT_FAIL_DEFAULT) && texts.size === 4, '沒特別寫的原因共用原本那一句；另有安卓版本太舊、找不到檔案、空間不夠三句')
})

test('#2751 匯出失敗的白話：系統版本太舊講得出版本、空間不夠講怎麼辦、找不到檔案講再下載', () => {
  assert.match(exportFailText('old_android'), /安卓.*10/)
  assert.match(exportFailText('no_space'), /空間/)
  assert.match(exportFailText('source_missing'), /再下載/)
  for (const c of ['denied', 'source_changed', 'not_created', 'no_output', 'not_published', 'failed', 'nonsense', undefined]) assert.equal(exportFailText(c), EXPORT_FAIL_DEFAULT, String(c))
})

test('#2751 外殼回報看不懂或沒回應：也是失敗並留記錄（不再靜默）；表外的代碼當 failed、記錄寫外殼原話', async () => {
  const logs = []
  for (const bad of [undefined, '', '不是 JSON', '{"label":', '{"uri":"x"}', '[]']) assert.equal(parseExportResult(bad, m => logs.push(m)), null, String(bad))
  assert.equal(logs.length, 6, '每一種都留一行')
  assert.deepEqual(parseExportResult(failJson('weird_code', 'x'), m => logs.push(m)), { error: 'failed' })
  assert.ok(logs.at(-1).includes('weird_code'), '記錄寫的是外殼原本給的代碼')
  const none = androidBridge(shellWith({}), { log: () => {} })
  await assert.rejects(() => savePhotoOnPhone(PRIVATE_PATH, none), e => e.message === EXPORT_FAIL_DEFAULT, '外殼沒有這個方法')
  await assert.rejects(() => savePhotoOnPhone(PRIVATE_PATH, null), e => e.message === EXPORT_FAIL_DEFAULT, '沒有外殼')
  assert.equal(await savePhotoOnPhone('', none), null, '沒有檔案＝使用者取消，不是失敗')
})

test('#2751 原文超長也限長；detail 不是字串就不印', () => {
  const logs = []
  parseExportResult(failJson('failed', 'x'.repeat(5000)), m => logs.push(m))
  parseExportResult(JSON.stringify({ error: 'failed', detail: { a: 1 } }), m => logs.push(m))
  assert.ok(logs[0].length < 300, '長度有限')
  assert.ok(!logs[1].includes('{'), 'detail 不是字串就不印')
})

test('#2751 打不開「下載」清單：外殼說失敗、沒有回應、看不懂、沒有外殼，都丟白話句並留記錄；成功才安靜', () => {
  const logs = []
  const mk = fn => androidBridge(shellWith(fn), { log: m => logs.push(m) })
  assert.doesNotThrow(() => openDownloadsOnPhone(mk({ openDownloads: () => '{"ok":true}' })))
  assert.deepEqual(logs, [], '成功不留失敗記錄')
  for (const [name, fn] of [['外殼說失敗', () => failJson('no_app', 'ActivityNotFoundException')], ['沒有回應', () => undefined], ['空字串', () => ''], ['看不懂', () => '開了']]) {
    logs.length = 0
    assert.throws(() => openDownloadsOnPhone(mk({ openDownloads: fn })), e => e.message === OPEN_FAIL_TEXT, name)
    assert.equal(logs.length, 1, `${name}：留一行記錄`)
  }
  assert.throws(() => openDownloadsOnPhone(mk({})), e => e.message === OPEN_FAIL_TEXT, '外殼沒有這個方法')
  assert.throws(() => openDownloadsOnPhone(null), e => e.message === OPEN_FAIL_TEXT, '沒有外殼')
  assert.throws(() => openDownloadsOnPhone(mk({ openDownloads: () => { throw new Error('boom') } })), e => e.message === OPEN_FAIL_TEXT, '呼叫丟例外')
  assert.deepEqual(parseOpenResult('{"ok":true}'), { ok: true })
  assert.deepEqual(parseOpenResult('{"ok":true,"error":"x"}', () => {}), { error: 'failed' }, '又說成功又說失敗：看成失敗')
  assert.match(OPEN_FAIL_TEXT, /「檔案」.*「下載\/ASN」/, '要給使用者能做的事：到哪裡找')
  assert.equal(plainMessage(new Error(OPEN_FAIL_TEXT)), OPEN_FAIL_TEXT, '底部那一條顯示的就是這句')
})

test('#2751 畫面上的白話句沒有代碼、例外名稱、路徑、位址', () => {
  const all = [EXPORT_FAIL_DEFAULT, OPEN_FAIL_TEXT, ...BRIDGE_FAIL_CODES.map(exportFailText)]
  for (const t of all) assert.doesNotMatch(t, /[a-z]+_[a-z]+|ENOSPC|EACCES|Exception|content:|\/data\/|\.pdf|IS_PENDING|MediaStore/, t)
})

test('#2751 整條路：外殼說失敗 → 前端記錄 → ui_log 指令收到的那一行有代碼與原文，沒有路徑與檔名', async () => {
  const sent = []
  const real = { info: console.info, warn: console.warn, error: console.error }
  console.info = () => {}   // 先換成靜音的：installUiLog 會包住它，測試輸出才不會被 [ASN] 行洗版
  const ul = installUiLog({ invoke: async (cmd, args) => { sent.push([cmd, args]) }, source: 'mobile', target: console, setTimer: () => 1, now: () => new Date('2026-12-06T10:00:00Z') })
  try {
    const bridge = androidBridge(shellWith({ exportFile: () => failJson('no_space', ENOSPC), openDownloads: () => failJson('no_app', 'ActivityNotFoundException') }))   // 用預設的記錄出口：console.info('[ASN]', …)，和手機頁（pages/m/boot.mjs）一樣
    await assert.rejects(() => savePhotoOnPhone(PRIVATE_PATH, bridge), e => e.message === exportFailText('no_space'))
    assert.throws(() => openDownloadsOnPhone(bridge), e => e.message === OPEN_FAIL_TEXT)
    await ul.flush()
  } finally { Object.assign(console, real) }
  assert.equal(sent.length, 1)
  assert.equal(sent[0][0], 'ui_log')
  const lines = sent[0][1].lines
  assert.equal(lines.length, 2)
  assert.match(lines[0], /^2026-12-06T10:00:00\.000Z info \[ASN\] \[mobile\] 外殼匯出到下載失敗：no_space（IOException: write failed: ENOSPC \(No space left on device\)）$/)
  assert.match(lines[1], /^2026-12-06T10:00:00\.000Z info \[ASN\] \[mobile\] 外殼打開系統「下載」清單失敗：no_app（ActivityNotFoundException）$/)
  for (const l of lines) assert.ok(!l.includes('/data/user') && !l.includes(FILE_NAME), `行裡不能有路徑與檔名：${l}`)
})

test('#2751 整條手機路線（真的 androidBridge＋createPhoneSaved，假外殼）：存不下去 → 白話錯誤與記錄、沒有留舊位址；打不開下載清單 → 白話錯誤', async () => {
  const s = phoneStack()
  s.mode.exportFail = 'no_space'; s.mode.exportDetail = ENOSPC
  await assert.rejects(() => s.api.save(A, '十二月電費單.pdf'), e => e.message === exportFailText('no_space'))
  assert.equal(s.logs.length, 1)
  assert.match(s.logs[0], /no_space.*ENOSPC/)
  assert.deepEqual(s.calls.rustRecord, [], '沒存成就不記位置')
  s.mode.exportFail = false
  assert.equal(await s.api.save(A, '十二月電費單.pdf'), '下載/ASN/十二月電費單.pdf', '空間夠了再存就成功')

  s.logs.length = 0
  s.mode.openFail = 'no_app'
  await assert.rejects(() => s.api.reveal(A), e => e.message === OPEN_FAIL_TEXT)
  assert.equal(s.calls.open, 1)
  assert.match(s.logs[0], /no_app/)
  s.mode.openFail = false
  await s.api.reveal(A)
  assert.equal(s.calls.open, 2)
  assert.equal(s.logs.length, 1, '成功不再多記一行')
  await assert.rejects(() => phoneStack({ shell: false }).api.reveal(A), e => e.message === OPEN_FAIL_TEXT, '沒有外殼：不再靜靜什麼都沒發生')
})

// ---------- 接線：手機頁真的走這條路 ----------

test('#2751 接線：手機頁的「開啟資料夾」走 openDownloadsOnPhone（失敗丟白話），對話區用底部那一條顯示；整個畫面層沒有人再直接叫 openDownloads', () => {
  assert.match(readUi('pages/m/boot.mjs'), /reveal: async \(\) => openDownloadsOnPhone\(bridge\),/)
  assert.doesNotMatch(readUi('pages/m/boot.mjs'), /bridge\?\.openDownloads\(\)/)
  const callers = []
  const walk = d => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else if (/\.(mjs|js|html)$/.test(e.name) && /\.openDownloads\(/.test(fs.readFileSync(p, 'utf8'))) callers.push(path.relative(path.join(root, 'ui'), p).split(path.sep).join('/')) } }
  walk(path.join(root, 'ui'))
  assert.deepEqual(callers, ['lib/mobile/mobile.mjs'], '只有外殼橋的 openDownloads 包裝與 openDownloadsOnPhone 在叫外殼的 openDownloads')
  const pane = readUi('lib/chat/chatpane/pane-photo.mjs')
  assert.match(pane, /const failBar = \(key, e, owner\) => say\(\{ key, text: plainMessage\(e\), tone: 'fail'/, '失敗走底部那一條，字是 plainMessage(e)')
  assert.match(pane, /try \{ await call\(id\) \} catch \(e\) \{ failBar\('save', e, owner\)/, '開資料夾失敗走 failBar，不是空吞')
})
