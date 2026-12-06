// #2750 掛真的 ChatPane：存檔成功後，對話底部那一條與看大圖那一處只寫結果「已存好」，不寫存到哪；ui.log 也沒有路徑，只有附件編號與結果。
// 兩種情境都要驗：電腦（存到含使用者家目錄名的完整路徑）與手機（外殼放進「下載/ASN/檔名」）。ui.log 走真的 installUiLog，收到的行就是會寫進 ui.log 的內容。
// 不掛畫面的那一半（句子、記錄那一行、原始碼守門）見 save-no-path-2750.test.mjs。假的 Rust 與外殼見 helpers/saved-loc-pane.mjs、helpers/phone-shell.mjs。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { FILE_A, IMG_C, acts, backend, clickCard, mountPane, settle, viewer } from '../helpers/saved-loc-pane.mjs'
import { phoneStack } from '../helpers/phone-shell.mjs'
import { installUiLog } from '../../ui/lib/core/ui-log.mjs'

const barText = m => (m.find('.typing')?.textContent ?? '').replace(/\s+/g, ' ').trim()
// 路徑與位置的特徵：電腦的家目錄與下載資料夾、手機的「下載/ASN」，加上檔名（條上與記錄裡都不該出現）
const BITS = ['Users', 'Downloads', 'C:\\', '下載/ASN', FILE_A.name, IMG_C.name]
const leaks = s => BITS.filter(b => s.includes(b))

const SCENES = [
  { name: '電腦（完整路徑含家目錄名）', phone: false, make: () => backend({ openable: false }) },
  { name: '手機（下載/ASN/檔名）', phone: true, make: () => phoneStack() },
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

for (const sc of SCENES) {
  test(`#2750 ${sc.name}：點檔案卡存檔成功，底部那一條只寫「已存好」，ui.log 沒有路徑、只有附件編號與結果`, async () => {
    const s = sc.make()
    const m = await mountPane(s, [FILE_A], { phone: sc.phone })
    try {
      const lines = await uiLogOf(async () => { await clickCard(m, FILE_A); await settle(m) })
      assert.equal(barText(m), '已存好', `條上只寫結果，實際是「${barText(m)}」`)
      assert.deepEqual(leaks(barText(m)), [], '條上沒有路徑、位置、檔名')
      assert.deepEqual(acts(m, FILE_A), ['reveal'], '位置改由動作列給：存好後出現「開啟資料夾」')
      assert.ok(lines.some(l => l.endsWith(' info [ASN] 對話底部： 已存好')), `條說話的那一行是「已存好」，實際的記錄是 ${JSON.stringify(lines)}`)
      assert.ok(lines.some(l => l.endsWith(` info [ASN] 存檔 成功 附件=${FILE_A.id}`)), '有一行只帶附件編號與結果的存檔記錄')
      for (const l of lines) assert.deepEqual(leaks(l), [], `ui.log 的行裡不能有路徑、位置、檔名：${l}`)
    } finally { m.unmount() }
  })

  test(`#2750 ${sc.name}：看大圖裡按另存成功，同樣只寫「已存好」（兄弟副本），ui.log 沒有路徑`, async () => {
    const s = sc.make()
    const m = await mountPane(s, [IMG_C], { phone: sc.phone })
    try {
      await m.trigger(m.find(`[data-att="${IMG_C.id}"]`), 'click'); await settle(m)
      const lines = await uiLogOf(async () => { await m.trigger(viewer(m).querySelector('.pv-save'), 'click'); await settle(m) })
      const msg = viewer(m).querySelector('.pv-msg').textContent
      assert.ok(msg.includes('已存好'), `看大圖那一行寫結果，實際是「${msg}」`)
      assert.deepEqual(leaks(msg), [], '看大圖那一行沒有路徑、位置、檔名')
      assert.ok([...viewer(m).querySelectorAll('.pv-msg button')].some(x => x.textContent.trim() === '開啟資料夾'), '位置改由旁邊的「開啟資料夾」給')
      assert.ok(lines.some(l => l.endsWith(` info [ASN] 存檔 成功 附件=${IMG_C.id}`)), '有一行只帶附件編號與結果的存檔記錄')
      for (const l of lines) assert.deepEqual(leaks(l), [], `ui.log 的行裡不能有路徑、位置、檔名：${l}`)
    } finally { m.unmount() }
  })
}

test('#2750 存檔取消或失敗：照舊——取消什麼都不說也不記；失敗講白話、原因不是路徑', async () => {
  const b = backend({ openable: false })
  const m = await mountPane(b, [FILE_A], { phone: false })
  try {
    b.mode.cancel = true
    const lines = await uiLogOf(async () => { await clickCard(m, FILE_A); await settle(m) })
    assert.ok(!barText(m).includes('已存好'), '按了取消：不能說已存好')
    assert.ok(!lines.some(l => l.includes('存檔 成功')), '取消不寫存檔成功的記錄')
    assert.deepEqual(acts(m, FILE_A), ['saveas'], '還是沒存過的樣子')
    b.mode.cancel = false
    b.api.save = async () => { throw new Error('磁碟已滿，沒有存好') }
    await clickCard(m, FILE_A); await settle(m)
    assert.match(barText(m), /磁碟已滿/, '失敗仍講白話')
    assert.ok(!barText(m).includes('已存好'))
  } finally { m.unmount() }
})
