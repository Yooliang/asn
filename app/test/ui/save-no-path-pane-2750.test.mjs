// #2750 掛真的 ChatPane：存檔成功後，對話底部那一條與看大圖那一處只寫結果「已儲存」，不寫存到哪；ui.log 也沒有路徑、沒有「存檔 成功」那一行、沒有附件編號。
// 兩種情境都要驗：電腦（存到含使用者家目錄名的完整路徑）與手機（外殼放進「下載/ASN/檔名」）。ui.log 走真的 installUiLog，收到的行就是會寫進 ui.log 的內容。
// 看大圖裡另存失敗、按取消也各驗一輪：失敗只顯示原本的失敗白話、不能冒出「已儲存」或位置。
// 不掛畫面的那一半（句子、原始碼守門）見 save-no-path-2750.test.mjs。假的 Rust 與外殼見 helpers/saved-loc-pane.mjs、helpers/phone-shell.mjs。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { FILE_A, IMG_C, acts, backend, clickCard, mountPane, settle, viewer, viewerButtons } from '../helpers/saved-loc-pane.mjs'
import { phoneStack } from '../helpers/phone-shell.mjs'
import { installUiLog } from '../../ui/lib/core/ui-log.mjs'
import { plainMessage } from '../../ui/lib/notice/plain-errors.mjs'
import { SAVED_OK_TEXT } from '../../ui/lib/photo/photo-inline.mjs'
import { savePhotoOnPhone } from '../../ui/lib/mobile/mobile.mjs'

const barText = m => (m.find('.typing')?.textContent ?? '').replace(/\s+/g, ' ').trim()
// 路徑與位置的特徵：電腦的家目錄與下載資料夾、手機的「下載/ASN」，加上檔名（條上與記錄裡都不該出現）
const BITS = ['Users', 'Downloads', 'C:\\', '下載/ASN', FILE_A.name, IMG_C.name]
const leaks = s => BITS.filter(b => s.includes(b))
// ui.log 不另寫存檔成功那一行，也不記附件編號（領隊決定；#1910 對看圖的記錄立過「不記照片編號」）
const noSaveRecord = (lines, id) => {
  assert.ok(!lines.some(l => l.includes('存檔 成功')), `ui.log 不能有「存檔 成功」那一行：${JSON.stringify(lines)}`)
  assert.ok(!lines.some(l => l.includes(id)), `ui.log 不能有附件編號：${JSON.stringify(lines)}`)
}

// 失敗的白話：電腦＝Rust 存檔丟出的例外，畫面照 plainMessage 顯示；手機＝外殼放不進「下載」，丟 savePhotoOnPhone 那一句（從真的函式取，不手打）
const DISK_FULL = new Error('磁碟已滿，沒有存好')
const PHONE_FAIL = await savePhotoOnPhone('/received/x.webp', null).then(() => '', e => plainMessage(e))

const SCENES = [
  { name: '電腦（完整路徑含家目錄名）', phone: false, make: () => backend({ openable: false }), breakSave: s => { s.api.save = async () => { throw DISK_FULL } }, failText: plainMessage(DISK_FULL) },
  { name: '手機（下載/ASN/檔名）', phone: true, make: () => phoneStack(), breakSave: s => { s.mode.exportFail = true }, failText: PHONE_FAIL },
]

// 把 console.info 的 [ASN] 行經真的 installUiLog 交給假的 ui_log 指令，回收到的行
async function uiLogOf(run) {
  const sent = []
  const real = { info: console.info, warn: console.warn, error: console.error }
  console.info = () => {}   // 先換成靜音的：installUiLog 會包住它，測試輸出才不會被 [ASN] 行洗版
  const ul = installUiLog({ invoke: async (cmd, args) => { sent.push([cmd, args]) }, target: console, setTimer: () => 1, now: () => new Date('2026-12-06T10:00:00Z') })
  try { await run(); await ul.flush() } finally { Object.assign(console, real) }
  return sent.filter(([cmd]) => cmd === 'ui_log').flatMap(([, a]) => a.lines)
}

// 開看大圖並按另存，回 { m, lines }；呼叫端負責 unmount
async function viewerSave(sc, prepare = () => {}) {
  const s = sc.make()
  prepare(s)
  const m = await mountPane(s, [IMG_C], { phone: sc.phone })
  await m.trigger(m.find(`[data-att="${IMG_C.id}"]`), 'click'); await settle(m)
  const lines = await uiLogOf(async () => { await m.trigger(viewer(m).querySelector('.pv-save'), 'click'); await settle(m) })
  return { m, s, lines }
}
const pvMsg = m => viewer(m).querySelector('.pv-msg')?.textContent.trim() ?? ''

for (const sc of SCENES) {
  test(`#2750 ${sc.name}：點檔案卡存檔成功，底部那一條只寫「已儲存」，ui.log 沒有路徑、沒有存檔成功那一行、沒有附件編號`, async () => {
    const s = sc.make()
    const m = await mountPane(s, [FILE_A], { phone: sc.phone })
    try {
      const lines = await uiLogOf(async () => { await clickCard(m, FILE_A); await settle(m) })
      assert.equal(barText(m), SAVED_OK_TEXT, `條上只寫結果，實際是「${barText(m)}」`)
      assert.deepEqual(leaks(barText(m)), [], '條上沒有路徑、位置、檔名')
      assert.deepEqual(acts(m, FILE_A), ['reveal'], '位置改由動作列給：存好後出現「開啟資料夾」')
      assert.ok(lines.some(l => /info \[ASN\] 對話底部： 識別鍵=save 樣式=ok 優先級=\d+ 字數=3$/.test(l)), `條說話只記是哪一則（存檔、ok、3 字），實際的記錄是 ${JSON.stringify(lines)}`)
      noSaveRecord(lines, FILE_A.id)
      for (const l of lines) assert.deepEqual(leaks(l), [], `ui.log 的行裡不能有路徑、位置、檔名：${l}`)
    } finally { m.unmount() }
  })

  test(`#2750 ${sc.name}：看大圖裡按另存成功，同樣只寫「已儲存」（兄弟副本），ui.log 沒有路徑、沒有存檔成功那一行、沒有附件編號`, async () => {
    const { m, lines } = await viewerSave(sc)
    try {
      const msg = pvMsg(m)
      assert.ok(msg.includes(SAVED_OK_TEXT), `看大圖那一行寫結果，實際是「${msg}」`)
      assert.deepEqual(leaks(msg), [], '看大圖那一行沒有路徑、位置、檔名')
      assert.ok(viewerButtons(m).includes('開啟資料夾'), '位置改由旁邊的「開啟資料夾」給')
      noSaveRecord(lines, IMG_C.id)
      for (const l of lines) assert.deepEqual(leaks(l), [], `ui.log 的行裡不能有路徑、位置、檔名：${l}`)
    } finally { m.unmount() }
  })

  // saveViewer 失敗（photoApi.save 丟例外）的真實路徑：catch 裡 v.msg = plainMessage(e)，不走 afterSaved，所以不會有「開啟資料夾」，另存鈕留著可以再按
  test(`#2750 ${sc.name}：看大圖裡另存失敗（save 丟例外），那一行是失敗的白話、不是「已儲存」，畫面與 ui.log 都沒有路徑`, async () => {
    assert.ok(sc.failText.length > 0, '先確認失敗白話本身不是空的，免得下面的斷言空過')
    const { m, lines } = await viewerSave(sc, sc.breakSave)
    try {
      const msg = pvMsg(m)
      assert.ok(msg.includes(sc.failText), `看大圖那一行是失敗的白話「${sc.failText}」，實際是「${msg}」`)
      assert.ok(!msg.includes(SAVED_OK_TEXT), `失敗時不能說已儲存：「${msg}」`)
      assert.deepEqual(leaks(msg), [], '失敗那一行沒有路徑、位置、檔名')
      assert.deepEqual(viewerButtons(m), [], '沒存好就沒有「開啟資料夾」')
      assert.ok(viewer(m).querySelector('.pv-save') && !viewer(m).querySelector('.pv-save').disabled, '另存鈕還在、可以再按一次')
      assert.ok(!lines.some(l => l.includes(SAVED_OK_TEXT)), `ui.log 沒有「已儲存」：${JSON.stringify(lines)}`)
      noSaveRecord(lines, IMG_C.id)
      for (const l of lines) assert.deepEqual(leaks(l), [], `ui.log 的行裡不能有路徑、位置、檔名：${l}`)
    } finally { m.unmount() }
  })

  // saveViewer 的另一條路：save 回空（使用者在另存對話框按取消）→ v.msg = ''，那一行整個不出現
  test(`#2750 ${sc.name}：看大圖裡另存時按取消（save 回空），那一行什麼都不寫、不說已儲存，ui.log 也沒有存檔記錄`, async () => {
    const { m, lines } = await viewerSave(sc, s => { s.mode.cancel = true })
    try {
      assert.equal(pvMsg(m), '', `取消不顯示任何字，實際是「${pvMsg(m)}」`)
      assert.deepEqual(viewerButtons(m), [], '沒存就沒有「開啟資料夾」')
      assert.ok(!lines.some(l => l.includes(SAVED_OK_TEXT)), `ui.log 沒有「已儲存」：${JSON.stringify(lines)}`)
      noSaveRecord(lines, IMG_C.id)
    } finally { m.unmount() }
  })
}

test('#2750 存檔取消或失敗：照舊——取消什麼都不說也不記；失敗講白話、原因不是路徑', async () => {
  const b = backend({ openable: false })
  const m = await mountPane(b, [FILE_A], { phone: false })
  try {
    b.mode.cancel = true
    const lines = await uiLogOf(async () => { await clickCard(m, FILE_A); await settle(m) })
    assert.ok(!barText(m).includes('已儲存'), '按了取消：不能說已儲存')
    assert.ok(!lines.some(l => l.includes('存檔 成功')), '取消不寫存檔成功的記錄')
    assert.deepEqual(acts(m, FILE_A), ['saveas'], '還是沒存過的樣子')
    b.mode.cancel = false
    b.api.save = async () => { throw new Error('磁碟已滿，沒有存好') }
    await clickCard(m, FILE_A); await settle(m)
    assert.match(barText(m), /磁碟已滿/, '失敗仍講白話')
    assert.ok(!barText(m).includes('已儲存'))
  } finally { m.unmount() }
})
