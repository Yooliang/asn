import { test } from 'node:test'
import assert from 'node:assert/strict'
import { capNotes, hasInternalTerm, splitInternal } from '../../../release/release_notes_tidy.mjs'
import { composeNotes, noteOf, prBody } from '../../../release/release_pr.mjs'

const APP = ['app/ui/lib/chat/bare-url.mjs']
const member = (number, title) => ({ number, title, files: APP })
const lines = (kind, n, from = 1) => Array.from({ length: n }, (_, i) => ({ line: `${kind}：第 ${from + i} 項`, numbers: [from + i] }))

test('#3790 標題帶內部名稱的不進更新說明，改列在 PR 內文請人改寫', () => {
  for (const t of ['改善：bindBanner 搬進 notify', '修正：release_pr.mjs 的版號', '改善：訊息表多 8 列', '新增：守門測試', '改善：`foo` 參數'])
    assert.equal(hasInternalTerm(t), true, t)
  for (const t of ['改善：長訊息捲動變順', '修正：重新登入後名單沒更新', '新增：終端選字就複製'])
    assert.equal(hasInternalTerm(t), false, t)
  const { notes, internal } = composeNotes([member(1, '長訊息捲動變順'), member(2, '訊息表多 8 列（#2）'), member(3, '修 notify 重複顯示')])
  assert.deepEqual(notes.map(n => n.line), ['改善：長訊息捲動變順'])
  assert.deepEqual(internal.map(n => n.numbers), [[2], [3]])
  const body = prBody({ version: '0.3.30', previous: '0.3.29', lastTag: 'v0.3.29', sha: 'a'.repeat(40), notes, skipped: [], missing: [], internal })
  assert.match(body, /### 標題帶內部用語、沒進更新說明的單號\n- `改善：訊息表多 8 列` ← #2/)
  assert.match(body, /← #3/)
})

test('#3790 沒有內部用語時內文不多出那一段', () => {
  const body = prBody({ version: '0.3.30', previous: '0.3.29', lastTag: 'v0.3.29', sha: 'a'.repeat(40), notes: [{ line: '改善：甲', numbers: [1] }], skipped: [], missing: [] })
  assert.doesNotMatch(body, /內部用語/)
  assert.deepEqual(splitInternal([{ line: '改善：甲', numbers: [1] }]).internal, [])
})

test('#3790 超過官網 30 條時把「改善」尾端併成一條，新增與修正不動、單號都留著', () => {
  const input = [...lines('新增', 3, 1), ...lines('改善', 40, 100), ...lines('修正', 5, 200)]
  const out = capNotes(input)
  assert.equal(out.length, 30)
  assert.equal(out.filter(n => n.line.startsWith('新增')).length, 3)
  assert.equal(out.filter(n => n.line.startsWith('修正')).length, 5)
  const merged = out.find(n => /^改善：其他 \d+ 項調整$/.test(n.line))
  assert.ok(merged)
  assert.equal(out.flatMap(n => n.numbers).sort((a, b) => a - b).join(), input.flatMap(n => n.numbers).sort((a, b) => a - b).join())
  assert.deepEqual(capNotes(input.slice(0, 30)), input.slice(0, 30))
})

test('#3790 改善不夠併時接著併「修正」，仍不動「新增」', () => {
  const input = [...lines('新增', 5, 1), ...lines('改善', 3, 100), ...lines('修正', 30, 200)]
  const out = capNotes(input)
  assert.ok(out.length <= 30)
  assert.equal(out.filter(n => n.line.startsWith('新增')).length, 5)
  assert.ok(out.some(n => /^修正：其他 \d+ 項調整$/.test(n.line)))
})

test('#3790 組出來的更新說明不超過官網上限', () => {
  const many = Array.from({ length: 45 }, (_, i) => member(i + 1, `改善第 ${i} 種聊天畫面的小地方`))
  const { notes } = composeNotes(many)
  assert.ok(notes.length <= 30)
})

test('#3790 每一類都不夠單獨併時，跨類接著併，總數仍不超過 30（新增 10／改善 25／修正 25）', () => {
  const input = [...lines('新增', 10, 1), ...lines('改善', 25, 100), ...lines('修正', 25, 200)]
  const out = capNotes(input)
  assert.ok(out.length <= 30, String(out.length))
  assert.equal(out.flatMap(n => n.numbers).length, 60)
  assert.equal(out.filter(n => n.line.startsWith('新增')).length, 10)
})

test('#3790 只有新增也超過上限時最後才併新增', () => {
  const out = capNotes(lines('新增', 35))
  assert.ok(out.length <= 30)
  assert.equal(out.flatMap(n => n.numbers).length, 35)
})

test('0.4.10～0.4.15 真的放上官網、一般人看不懂的條目，現在不會進更新說明', () => {
  for (const t of [
    '改善：多引擎狀態 Muse：契約與矩陣對上 Muse 自己回報的忙閒與等使用者',
    '改善：多引擎狀態 4／7：Claude 名單接上共用狀態契約，讀畫面代號對到契約',
    '改善：多引擎狀態 3／7：忙碌中最近進度時間的判定純函式',
    '改善：常駐層：心跳自動回應、連線登記、同節點新連線取代舊連線',
    '改善：多語系地基：字串表、翻譯函式、目前語言與 Rust 查字',
    '改善：共用連線層純邏輯：JS 與 Rust 兩份加共用測試向量',
    '改善：連線探測工具：常駐層連線上限、心跳計費與延遲的實測用具',
    '改善：帳號頁：Muse 帳號抽屜列得出夥伴、每筆改單行名字（機器）',
    '改善：桌面版三處排序改用指標事件，不再靠 HTML5 拖放',
    '改善：主人設自己的預設可用額度，whoami 帶出',
  ]) assert.equal(hasInternalTerm(t), true, t)
})

test('同幾版裡看得懂的條目照樣留著', () => {
  for (const t of [
    '改善：依設備分組的群組標題列只留「更新」鈕並靠右，自己這台也出鈕',
    '改善：網頁版網址帶 ?chat= 直接打開那個對話',
    '改善：帳號額度列出 5 小時和每週用了幾成',
    '修正：12/24 的日期顯示成前一天',
    '改善：合併模式列表寬度可拖動調整',
    '改善：Claude 的登入狀態更新得更快',
  ]) assert.equal(hasInternalTerm(t), false, t)
})

test('標題開頭的單號和「第幾片」拿掉，後面的話留著', () => {
  assert.equal(noteOf('＃4409 註冊同意：先勾同意才建立 ASN 帳號'), '改善：註冊同意：先勾同意才建立 ASN 帳號')
  assert.equal(noteOf('#5501 第二片：對話最下面放「換班接手」卡片（#5501）'), '改善：對話最下面放「換班接手」卡片')
  assert.equal(noteOf('網頁版提醒第二片：視窗被蓋住也跳通知（#5000）'), '改善：網頁版提醒：視窗被蓋住也跳通知')
  assert.equal(noteOf('修 #4409 名單沒更新'), '修正：名單沒更新')
  assert.equal(noteOf('照片第三片放大看不清楚'), '改善：照片第三片放大看不清楚')
})
