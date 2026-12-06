// #2751 手機版掛上真的對話區（ChatPane）：外殼失敗時，對話區底部那一條要出現白話句，ui.log 那條路要有代碼與原文；成功的路徑不多出任何東西。
// 真的：ChatPane、pane-photo.mjs、androidBridge、savePhotoOnPhone、openDownloadsOnPhone、createPhoneSaved。
// 假的：Rust 與外殼（helpers/phone-shell.mjs；外殼回的失敗 JSON 照 Kotlin 的 ExportedItem.failureJson）。
// 外殼那一半（Kotlin 原文沒有空的 catch、代碼三邊對得上）與不掛畫面的前端那一半見 bridge-silent-catch-2751.test.mjs。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { FILE_A, act, acts, clickCard, mountPane, settle } from '../helpers/saved-loc-pane.mjs'
import { phoneStack } from '../helpers/phone-shell.mjs'
import { OPEN_FAIL_TEXT, exportFailText } from '../../ui/lib/mobile/mobile-saved.mjs'

const open = (s, photos) => mountPane(s, photos, { phone: true })
const barOf = m => m.find('.typing')?.textContent ?? ''   // 對話區底部那一條
const saveFileA = async m => { await clickCard(m, FILE_A); await settle(m) }
const ENOSPC = 'IOException: write failed: ENOSPC (No space left on device)'

// 每一種匯出失敗：外殼給的代碼與原文、底部那一條一定要出現的字
const EXPORT_CASES = [
  { code: 'old_android', detail: 'SDK 28', says: ['安卓版本太舊', '要 10 以上'] },
  { code: 'no_space', detail: ENOSPC, says: ['儲存空間不夠'] },
  { code: 'source_missing', detail: '', says: ['找不到剛下載的檔案', '請再下載一次'] },
  { code: 'denied', detail: 'SecurityException', says: ['沒辦法放進「下載」資料夾'] },
  { code: 'not_created', detail: '', says: ['沒辦法放進「下載」資料夾'] },
]

test('#2751 手機存檔：外殼匯出失敗，底部那一條依原因說白話，不出現代碼與原文；ui.log 有代碼與原文；沒有被記成存好', async () => {
  for (const c of EXPORT_CASES) {
    const s = phoneStack()
    s.mode.exportFail = c.code; s.mode.exportDetail = c.detail
    const m = await open(s, [FILE_A])
    try {
      await saveFileA(m)
      const bar = barOf(m)
      assert.ok(bar.includes(exportFailText(c.code)), `${c.code}：底部那一條是這個原因的白話句，實際是「${bar}」`)
      for (const w of c.says) assert.ok(bar.includes(w), `${c.code}：白話句要有「${w}」`)
      assert.ok(!bar.includes(c.code) && !bar.includes('ENOSPC') && !bar.includes('IOException') && !bar.includes('SecurityException'), `${c.code}：畫面上不放代碼與外殼原文`)
      assert.ok(!bar.includes('已存好'), `${c.code}：沒存好就不能說已存好`)
      assert.deepEqual(acts(m, FILE_A), [], `${c.code}：沒存好，不能出現「開啟資料夾」`)
      assert.equal(s.table.has(FILE_A.id), false, `${c.code}：Rust 沒有記下存檔位置`)
      assert.equal(s.calls.export.length, 1)
      const line = s.logs.find(l => l.startsWith('外殼匯出到下載失敗：' + c.code))
      assert.ok(line, `${c.code}：ui.log 那條路要有代碼，實際的記錄是 ${JSON.stringify(s.logs)}`)
      if (c.detail) assert.ok(line.includes(c.detail), `${c.code}：記錄要有外殼給的原文`)
    } finally { m.unmount() }
  }
})

test('#2751 手機存檔：失敗之後不會卡住，空間清出來再按一次就存好、變成開啟資料夾', async () => {
  const s = phoneStack()
  s.mode.exportFail = 'no_space'; s.mode.exportDetail = ENOSPC
  const m = await open(s, [FILE_A])
  try {
    await saveFileA(m)
    assert.ok(barOf(m).includes('儲存空間不夠'))
    s.mode.exportFail = false
    await saveFileA(m)
    assert.ok(barOf(m).includes('已存好'), '再按一次就存好')
    assert.ok(!barOf(m).includes('下載/ASN') && !barOf(m).includes(FILE_A.name), '存好之後底部只說結果，不放位置與檔名（#2750）')
    assert.ok(!barOf(m).includes('儲存空間不夠'), '舊的失敗句被新的結果取代')
    assert.deepEqual(acts(m, FILE_A), ['reveal'])
  } finally { m.unmount() }
})

test('#2751 手機「開啟資料夾」打不開：底部那一條出現白話句（教使用者自己去找），ui.log 有代碼與原文，動作列不變', async () => {
  const s = phoneStack()
  const m = await open(s, [FILE_A])
  try {
    await saveFileA(m)
    assert.deepEqual(acts(m, FILE_A), ['reveal'])
    s.logs.length = 0
    s.mode.openFail = 'no_app'   // 外殼回 {"error":"no_app","detail":"ActivityNotFoundException"}
    await m.trigger(act(m, FILE_A, 'reveal'), 'click'); await settle(m)
    const bar = barOf(m)
    assert.equal(s.calls.open, 1, '真的叫了外殼一次')
    assert.ok(bar.includes(OPEN_FAIL_TEXT), `底部那一條是白話句，實際是「${bar}」`)
    assert.ok(bar.includes('下載/ASN'), '條上給使用者能做的事：到「檔案」裡找「下載/ASN」')
    assert.ok(!bar.includes('no_app') && !bar.includes('ActivityNotFoundException'), '畫面上不放代碼與外殼原文')
    assert.ok(s.logs.some(l => l === '外殼打開系統「下載」清單失敗：no_app（ActivityNotFoundException）'), `ui.log 那條路有代碼與原文，實際的記錄是 ${JSON.stringify(s.logs)}`)
    assert.deepEqual(acts(m, FILE_A), ['reveal'], '打不開不代表檔案不見了：動作列維持（下載清單裡的項目還在）')
  } finally { m.unmount() }
})

test('#2751 手機「開啟資料夾」外殼沒回應或回報看不懂：一樣是白話句加記錄，不是什麼都沒發生', async () => {
  const cases = [
    ['沒有這個方法', undefined, '外殼沒有回應「打開下載清單」'],
    ['呼叫丟例外', () => { throw new Error('boom') }, '外殼沒有回應「打開下載清單」'],
    ['回報不是 JSON', () => '好了', '外殼回報「打開下載清單」的格式看不懂'],
  ]
  for (const [name, fn, logStart] of cases) {
    const s = phoneStack()
    const m = await open(s, [FILE_A])
    try {
      await saveFileA(m)
      s.logs.length = 0
      if (fn) s.asnAndroid.openDownloads = fn; else delete s.asnAndroid.openDownloads
      await m.trigger(act(m, FILE_A, 'reveal'), 'click'); await settle(m)
      assert.ok(barOf(m).includes(OPEN_FAIL_TEXT), `${name}：底部那一條是白話句`)
      assert.ok(s.logs.some(l => l.startsWith(logStart)), `${name}：要有記錄，實際是 ${JSON.stringify(s.logs)}`)
    } finally { m.unmount() }
  }
})

test('#2751 手機「開啟資料夾」成功：外殼回 {"ok":true} 不是失敗——底部沒有失敗句，也沒有多寫記錄', async () => {
  const s = phoneStack()
  const m = await open(s, [FILE_A])
  try {
    await saveFileA(m)
    s.logs.length = 0
    await m.trigger(act(m, FILE_A, 'reveal'), 'click'); await settle(m)
    assert.equal(s.calls.open, 1)
    assert.ok(!barOf(m).includes(OPEN_FAIL_TEXT), '成功不能顯示失敗句')
    assert.deepEqual(s.logs, [], '成功不多寫記錄')
    assert.deepEqual(acts(m, FILE_A), ['reveal'], '動作列不變')
  } finally { m.unmount() }
})
