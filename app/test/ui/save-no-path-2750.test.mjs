// #2750 存檔成功後，對話底部那一條與看大圖那一處只寫結果「已儲存」，不寫存到哪；ui.log 裡也沒有路徑、沒有「存檔 成功」那一行、沒有附件編號。
// 為什麼：電腦的位置是含使用者家目錄名的完整路徑（個人資訊，本機 ui.log 只遮 email）；條上與記錄列的字都不能帶路徑。
// 底部條說話時 ui.log 現在只記識別鍵、樣式、優先級、字數，不記整句（#2811；原本整句進 ui.log，#2808 才靠「條上的字不帶路徑」擋住）。位置由附件下面的「開啟資料夾」給（#2746）。
// 領隊決定不另寫存檔成功的記錄行：#1910 對看圖的記錄立過「不記照片編號」，兩條規矩衝突時走嚴的；條上說話那一行（只有識別鍵、樣式、優先級、字數）夠了。
// 這支不掛畫面（node 就能跑）：句子、記錄實際送出的內容，以及對原始碼的守門；掛真的 ChatPane 的版本見 save-no-path-pane-2750.test.mjs。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { SAVED_OK_TEXT } from '../../ui/lib/photo/photo-inline.mjs'
import * as photoNav from '../../ui/lib/photo/photo-nav.mjs'
import { BAR_PRIORITY, createBarStatus } from '../../ui/lib/status/bar-status.mjs'
import { installUiLog } from '../../ui/lib/core/ui-log.mjs'
import { jsSource } from '../helpers/js-module.mjs'
import { MESSAGES } from '../../ui/lib/notice/message-table.mjs'

const uiDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../ui')
const ID = '11111111-1111-4111-8111-111111111111'
const hasPath = s => /Users|Downloads|C:\\|下載\/ASN|十二月電費單/.test(s)

test('#2750 存好的句子：只有結果，沒有路徑或位置', () => {
  assert.equal(SAVED_OK_TEXT, '已儲存')
  assert.ok(!hasPath(SAVED_OK_TEXT) && !/[\\/:：]/.test(SAVED_OK_TEXT))
})

// 條上說話，經真的 installUiLog 交給假的 ui_log 指令：收到的就是會寫進 ui.log 的每一行
async function uiLogOf(run) {
  const sent = []
  const fake = { info() {}, warn() {}, error() {} }
  const ul = installUiLog({ invoke: async (cmd, args) => { sent.push([cmd, args]) }, target: fake, setTimer: () => 1, now: () => new Date('2026-12-06T10:00:00Z') })
  run(fake)
  await ul.flush()
  assert.deepEqual(sent.map(s => s[0]), ['ui_log'])
  return sent[0][1].lines
}

test('#2750 條上說「已儲存」：進 ui.log 的就這一行，沒有路徑（電腦的完整路徑、手機的「下載/ASN/檔名」都不在裡面）、沒有「存檔 成功」、沒有附件編號', async () => {
  const lines = await uiLogOf(fake => {
    const bar = createBarStatus({ log: (...a) => fake.info(...a) })   // 條說話時只記識別鍵、樣式、優先級、字數（#2811 起不記整句）；條上的字仍不能帶路徑（畫面與記錄列也看得到）
    bar.show({ key: 'save', text: SAVED_OK_TEXT, tone: 'ok', priority: BAR_PRIORITY.save, friendId: 'M1/p1', record: false })
  })
  assert.equal(lines.length, 1, `進 ui.log 的就這一行：${JSON.stringify(lines)}`)
  assert.match(lines[0], /^2026-12-06T10:00:00\.000Z info \[ASN\] 對話底部： 識別鍵=save 樣式=ok 優先級=\d+ 字數=3$/)
  assert.ok(lines.every(l => !hasPath(l)), `ui.log 的行裡不能有路徑：${lines.join(' | ')}`)
  assert.ok(lines.every(l => !l.includes('存檔 成功') && !l.includes(ID)), `ui.log 不另寫存檔成功那一行、也沒有附件編號：${lines.join(' | ')}`)
})

// ---- 對原始碼的守門：兩處（底部條、看大圖）都不再把 save 的結果放進畫面或記錄 ----
const walk = (dir, out = []) => {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) { if (e.name !== 'vendor') walk(p, out) } else if (/\.(mjs|js|html)$/.test(e.name)) out.push(p)
  }
  return out
}

test('#2750 守門：畫面層沒有「已存到」這句；save 的結果（path）只交給 afterSaved，不進 say、不進 v.msg、不進記錄；成功沒有另寫記錄行', () => {
  const pane = jsSource('ui/lib/chat/chatpane.mjs')   // 本檔加 chatpane/ 底下的子模組（含 pane-photo.mjs）
  assert.ok(pane.length > 1000)
  assert.doesNotMatch(pane, /已存到/, '畫面上不再有「已存到：…」')
  assert.doesNotMatch(pane, /\$\{path\}/, '沒有把 save 的結果（路徑或位置）拼進任何字串')
  assert.match(pane, /tell\('save_done', \{\}, \{ friendId: owner \}\)/, '底部條：只說結果、成功不留記錄（擁有者 12-06）')
  const done = MESSAGES.find(r => r.key === 'save_done')
  assert.deepEqual([done.text, done.record], [SAVED_OK_TEXT, false], '成功只說已儲存、不留記錄')
  assert.match(pane, /v\.msg = SAVED_OK_TEXT/, '看大圖（兄弟副本）也一樣')
  assert.doesNotMatch(pane, /saveLogLine/, '存檔成功不再另寫記錄行（領隊決定）')
  assert.doesNotMatch(pane, /存檔 成功/, '原文裡沒有「存檔 成功」這一行')
  assert.doesNotMatch(pane, /console\.\w+\([^\n]*\b(path|p\.id|v\.id)\b/, '沒有把存檔結果（路徑）或附件編號交給 console 的呼叫')
  assert.equal(photoNav.saveLogLine, undefined, '共用的看圖記錄模組也不再匯出存檔記錄行')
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
