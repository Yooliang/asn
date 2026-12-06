// #2750 存檔成功後，對話底部那一條與看大圖那一處只寫結果「已存好」，不寫存到哪；ui.log 裡也沒有路徑，只有附件編號與結果。
// 為什麼：電腦的位置是含使用者家目錄名的完整路徑（個人資訊，本機 ui.log 只遮 email）；底部條顯示的字會原文進 ui.log（bar-status.mjs 的 log），
// 所以只要條上的字不帶路徑，ui.log 就不會有。位置由附件下面的「開啟資料夾」給（#2746）。
// 這支不掛畫面（node 就能跑）：句子、記錄那一行、記錄實際送出的內容，以及對原始碼的守門；掛真的 ChatPane 的版本見 save-no-path-pane-2750.test.mjs。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { SAVED_OK_TEXT } from '../../ui/lib/photo/photo-inline.mjs'
import { saveLogLine } from '../../ui/lib/photo/photo-nav.mjs'
import { BAR_PRIORITY, createBarStatus } from '../../ui/lib/status/bar-status.mjs'
import { installUiLog } from '../../ui/lib/core/ui-log.mjs'
import { jsSource } from '../helpers/js-module.mjs'

const uiDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../ui')
const ID = '11111111-1111-4111-8111-111111111111'
const DESK_PATH = 'C:\\Users\\asn西川\\Downloads\\ASN\\十二月電費單.pdf'
const PHONE_LABEL = '下載/ASN/十二月電費單.pdf'
const hasPath = s => /Users|Downloads|C:\\|下載\/ASN|十二月電費單/.test(s)

test('#2750 存好的句子：只有結果，沒有路徑或位置', () => {
  assert.equal(SAVED_OK_TEXT, '已存好')
  assert.ok(!hasPath(SAVED_OK_TEXT) && !/[\\/:：]/.test(SAVED_OK_TEXT))
})

test('#2750 存檔記錄那一行：只有附件編號與結果；路徑、檔名、怪字元進不去；長度有限', () => {
  assert.equal(saveLogLine(ID), `[ASN] 存檔 成功 附件=${ID}`)
  for (const evil of [DESK_PATH, PHONE_LABEL, '../../etc/passwd', 'a b\nc']) {
    const line = saveLogLine(evil)
    assert.match(line, /^\[ASN\] 存檔 成功 附件=[0-9A-Za-z_-]*$/, evil)
    assert.ok(!/[\\/:\s]/.test(line.slice('[ASN] 存檔 成功 附件='.length)), `編號欄不能有路徑分隔字元：${line}`)
    assert.ok(!line.includes('西川') && !line.includes('電費單'))
  }
  assert.equal(saveLogLine('a'.repeat(100)), `[ASN] 存檔 成功 附件=${'a'.repeat(64)}`)
  assert.equal(saveLogLine(null), '[ASN] 存檔 成功 附件=')
})

// 條上說話與存檔記錄，經真的 installUiLog 交給假的 ui_log 指令：收到的就是會寫進 ui.log 的每一行
async function uiLogOf(run) {
  const sent = []
  const fake = { info() {}, warn() {}, error() {} }
  const ul = installUiLog({ invoke: async (cmd, args) => { sent.push([cmd, args]) }, target: fake, setTimer: () => 1, now: () => new Date('2026-12-06T10:00:00Z') })
  run(fake)
  await ul.flush()
  assert.deepEqual(sent.map(s => s[0]), ['ui_log'])
  return sent[0][1].lines
}

test('#2750 條上說「已存好」＋存檔記錄：進 ui.log 的就這兩行，沒有路徑（電腦的完整路徑、手機的「下載/ASN/檔名」都不在裡面）', async () => {
  const lines = await uiLogOf(fake => {
    const bar = createBarStatus({ log: (...a) => fake.info(...a) })   // 條說話時把原文寫進 console（bar-status.mjs），所以條上的字不能帶路徑
    bar.show({ key: 'save', text: SAVED_OK_TEXT, tone: 'ok', priority: BAR_PRIORITY.save, friendId: 'M1/p1', record: false })
    fake.info(saveLogLine(ID))
  })
  assert.deepEqual(lines, [
    '2026-12-06T10:00:00.000Z info [ASN] 對話底部： 已存好',
    `2026-12-06T10:00:00.000Z info [ASN] 存檔 成功 附件=${ID}`,
  ])
  assert.ok(lines.every(l => !hasPath(l)), `ui.log 的行裡不能有路徑：${lines.join(' | ')}`)
})

// ---- 對原始碼的守門：兩處（底部條、看大圖）都不再把 save 的結果放進畫面或記錄 ----
const walk = (dir, out = []) => {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) { if (e.name !== 'vendor') walk(p, out) } else if (/\.(mjs|js|html)$/.test(e.name)) out.push(p)
  }
  return out
}

test('#2750 守門：畫面層沒有「已存到」這句；save 的結果（path）只交給 afterSaved，不進 say、不進 v.msg、不進記錄', () => {
  const pane = jsSource('ui/lib/chat/chatpane.mjs')   // 本檔加 chatpane/ 底下的子模組（含 pane-photo.mjs）
  assert.ok(pane.length > 1000)
  assert.doesNotMatch(pane, /已存到/, '畫面上不再有「已存到：…」')
  assert.doesNotMatch(pane, /\$\{path\}/, '沒有把 save 的結果（路徑或位置）拼進任何字串')
  assert.match(pane, /say\(\{ key: 'save', text: SAVED_OK_TEXT, tone: 'ok', priority: BAR_PRIORITY\.save, friendId: owner, record: false \}\)/, '底部條：只說結果、成功不留記錄（擁有者 12-06）')
  assert.match(pane, /v\.msg = SAVED_OK_TEXT/, '看大圖（兄弟副本）也一樣')
  assert.match(pane, /console\.info\(saveLogLine\(p\.id\)\)/, '底部條那一處的存檔記錄只帶附件編號')
  assert.match(pane, /console\.info\(saveLogLine\(v\.id\)\)/, '看大圖那一處也一樣')
  assert.doesNotMatch(pane, /saveLogLine\([^)]*\b(path|name)\b/, '存檔記錄不帶路徑與檔名')
  assert.equal([...pane.matchAll(/await afterSaved\(/g)].length, 2, 'save 的結果只拿去交給 afterSaved（手機交給 Rust 記位置）')
})

test('#2750 守門：整個畫面層只有 pane-photo.mjs 叫 photoApi.save；沒有第三處會把存檔結果顯示出來', () => {
  const callers = []
  for (const p of walk(uiDir)) {
    const n = [...fs.readFileSync(p, 'utf8').matchAll(/photoApi\.save\(/g)].length
    if (n) callers.push([path.relative(uiDir, p).split(path.sep).join('/'), n])
  }
  assert.deepEqual(callers, [['lib/chat/chatpane/pane-photo.mjs', 2]], '底部條（saveFile）與看大圖（saveViewer）兩處；新增的呼叫端要一起處理，不能顯示路徑')
  for (const p of walk(uiDir)) assert.doesNotMatch(fs.readFileSync(p, 'utf8'), /已存到/, `${path.relative(uiDir, p)} 不能有「已存到」`)
})
