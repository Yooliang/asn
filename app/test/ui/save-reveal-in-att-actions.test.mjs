// 存檔後的「開啟資料夾」（#1912、#2731 條上沒有鈕；#2746 改成每個存過的附件各自查「檔案還在不在原位」）。
// 擁有者 12-06：「記錄下來之後那個位置如果沒東西就應該可以被下載，如果東西存在那就是變成可以開啟資料夾，這樣應該很單純」。
// 真的掛載 ChatPane，後端用假的 Rust 表（附件編號 → 存到哪、磁碟上有沒有那個檔案）：
// 存過、檔案還在 → 動作列只有「開啟資料夾」（可以同時好幾個附件）；存過但檔案被搬走 → 原本的下載／另存鈕回來、可以再存；
// 查不準維持上一次；過期與方格裡的圖不變；視窗取得焦點重查；每批 ≤ 50 且不重複查；手機存好後記下位置。
// 文字用真的檔名與夥伴名，不是假的 foo／bar。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { jsSource } from '../helpers/js-module.mjs'
import {
  DESK_DIR, FILE_A, FILE_B, GRID_1, GRID_2, IMG_C, OLD_FILE, OLD_IMG, P, act, acts, backend as baseBackend, cardAria, cardSub, clickCard, file, focusWindow, mountPane, settle, viewer, viewerButtons,
} from '../helpers/saved-loc-pane.mjs'   // 真掛 ChatPane＋假的 Rust 存檔位置表（第二版起兩支測試共用，見該檔開頭）
import { assertNoEl } from '../helpers/render.mjs'

// 這支測「開啟資料夾」：假的 Rust 一律回 can_open: false（檔案還在，但不是能直接開的那種）；能直接開的另在 open-file-2746.test.mjs
const backend = o => baseBackend({ openable: false, ...o })

test('存過的附件各自有「開啟資料夾」：兩個檔案、一張圖同時都有，按了只送附件編號給後端', async () => {
  const b = backend()
  const m = await mountPane(b, [FILE_A, FILE_B, IMG_C])
  try {
    assert.deepEqual(acts(m, FILE_A), ['saveas'], '還沒存過：檔案卡下面和圖片一樣是另存新檔（#2746 第二版）')
    assert.deepEqual(acts(m, IMG_C), ['saveas'], '還沒存過：圖片原樣只有另存新檔')
    await clickCard(m, FILE_A); await settle(m)
    await clickCard(m, FILE_B); await settle(m)
    await m.trigger(act(m, IMG_C, 'saveas'), 'click'); await settle(m)
    assert.deepEqual(b.calls.save.map(c => c[0]), [FILE_A.id, FILE_B.id, IMG_C.id])
    assert.deepEqual(acts(m, FILE_A), ['reveal'], '先存的那個沒有因為後來又存了別的而被拿掉')
    assert.deepEqual(acts(m, FILE_B), ['reveal'])
    assert.deepEqual(acts(m, IMG_C), ['reveal'], '存好之後，另存新檔換成開啟資料夾')
    assert.equal(act(m, FILE_A, 'reveal').textContent.trim(), '開啟資料夾')
    await m.trigger(act(m, FILE_A, 'reveal'), 'click')
    await m.trigger(act(m, IMG_C, 'reveal'), 'click')
    assert.deepEqual(b.calls.reveal, [[FILE_A.id], [IMG_C.id]], '前端只送附件編號：沒有路徑、沒有第二個參數')
    assert.ok(!JSON.stringify(b.calls.reveal).includes('Downloads'))
  } finally { m.unmount() }
})

test('上一次開 ASN 存過的附件：一打開對話就有「開啟資料夾」，不用再存一次', async () => {
  const b = backend()
  b.preSaved(FILE_A); b.preSaved(IMG_C)
  const m = await mountPane(b, [FILE_A, FILE_B, IMG_C])
  try {
    assert.deepEqual(acts(m, FILE_A), ['reveal'])
    assert.deepEqual(acts(m, FILE_B), ['saveas'], '沒存過的原樣：另存新檔')
    assert.deepEqual(acts(m, IMG_C), ['reveal'], '圖片要等大圖載入完（ready）才有動作列，載入完就帶著查詢結果')
    assert.equal(b.calls.save.length, 0)
  } finally { m.unmount() }
})

test('檔案被搬走：原本的另存鈕回來（不是灰字），可以再存，再存之後又變回開啟資料夾', async () => {
  const b = backend()
  const m = await mountPane(b, [FILE_A, IMG_C])
  try {
    await clickCard(m, FILE_A); await settle(m)
    await m.trigger(act(m, IMG_C, 'saveas'), 'click'); await settle(m)
    assert.deepEqual(acts(m, IMG_C), ['reveal'])
    b.disk.clear()   // 使用者在檔案總管把它們搬走或刪掉
    await focusWindow(m)
    assert.deepEqual(acts(m, FILE_A), ['saveas'], '檔案卡：開啟資料夾拿掉，換回另存新檔；卡片字回到「點一下下載並另存」')
    assert.equal(cardSub(m, FILE_A), '117 KB　點一下下載並另存')
    assert.ok(cardAria(m, FILE_A).endsWith('，點一下下載並另存'))
    assert.deepEqual(acts(m, IMG_C), ['saveas'], '圖片：另存新檔回來')
    const back = act(m, IMG_C, 'saveas')
    assert.ok(back && back.getAttribute('aria-disabled') === null && !back.closest('.att-acts').classList.contains('off'), '不是灰字，按得下去')
    await m.trigger(back, 'click'); await settle(m)
    assert.equal(b.calls.save.filter(c => c[0] === IMG_C.id).length, 2, '真的又存了一次')
    assert.deepEqual(acts(m, IMG_C), ['reveal'], '再存之後回到 here')
    await clickCard(m, FILE_A); await settle(m)
    assert.deepEqual(acts(m, FILE_A), ['reveal'])
    b.disk.delete(DESK_DIR + FILE_A.name)   // 搬走之後又搬回來也一樣：以現在查到的為準
    b.disk.add(DESK_DIR + FILE_A.name)
    await focusWindow(m)
    assert.deepEqual(acts(m, FILE_A), ['reveal'])
  } finally { m.unmount() }
})

test('查不準或查不到：維持上一次的樣子，不多顯示任何東西', async () => {
  const b = backend()
  b.preSaved(FILE_A); b.preSaved(IMG_C)
  const m = await mountPane(b, [FILE_A, FILE_B, IMG_C])
  try {
    assert.deepEqual(acts(m, FILE_A), ['reveal'])
    b.mode.state = 'unknown'
    await focusWindow(m)
    assert.deepEqual(acts(m, FILE_A), ['reveal'], '後端說 unknown：維持有開啟資料夾')
    assert.deepEqual(acts(m, FILE_B), ['saveas'])
    b.mode.state = 'throw'
    await focusWindow(m)
    assert.deepEqual(acts(m, FILE_A), ['reveal'], '查詢逾時：維持有開啟資料夾')
    b.mode.state = 'real'; b.disk.clear()
    await focusWindow(m)
    assert.deepEqual(acts(m, IMG_C), ['saveas'], '先查到 moved')
    b.mode.state = 'unknown'
    await focusWindow(m)
    assert.deepEqual(acts(m, IMG_C), ['saveas'], 'moved 之後查不準：維持另存新檔，不會又消失')
    b.mode.state = 'throw'
    await focusWindow(m)
    assert.deepEqual(acts(m, IMG_C), ['saveas'])
  } finally { m.unmount() }
})

test('已過期的附件與方格裡的圖不變：不查、不顯示開啟資料夾', async () => {
  const b = backend()
  for (const a of [GRID_1, GRID_2, OLD_FILE, OLD_IMG, FILE_A]) b.preSaved(a)
  const log = [
    { k: 'them', text: '', t: 1, id: 'm1', photos: [GRID_1, GRID_2] },
    { k: 'them', text: '', t: 2, id: 'm2', photos: [OLD_IMG, OLD_FILE] },
    { k: 'them', text: '', t: 3, id: 'm3', photos: [FILE_A] },
  ]
  const m = await mountPane(b, null, { log })
  try {
    const asked = b.calls.state.flat()
    assert.deepEqual(asked, [FILE_A.id], '只查沒過期的單張圖與檔案卡；方格裡的圖與過期的都不查')
    assert.deepEqual(acts(m, FILE_A), ['reveal'])
    assert.deepEqual(acts(m, OLD_FILE), [], '過期的檔案卡：沒有動作')
    assert.deepEqual(acts(m, OLD_IMG), [], '過期的圖：沒有動作列（#2299）')
    assert.equal(m.findAll('.att-grid .att-acts').length, 0, '方格裡沒有動作列')
    await focusWindow(m)
    assert.deepEqual(b.calls.state.flat().filter(id => id !== FILE_A.id), [], '焦點重查也一樣不碰它們')
  } finally { m.unmount() }
})

test('視窗取得焦點會重查；關掉對話區之後不再查', async () => {
  const b = backend()
  b.preSaved(FILE_A)
  const m = await mountPane(b, [FILE_A, FILE_B])
  const n0 = b.calls.state.length
  assert.ok(n0 >= 1)
  await focusWindow(m)
  assert.equal(b.calls.state.length, n0 + 1, '取得焦點：重查一次')
  assert.deepEqual(b.calls.state.at(-1).sort(), [FILE_A.id, FILE_B.id].sort(), '重查的是畫面上有動作列資格的附件')
  const win = m.window
  m.unmount()
  win.dispatchEvent(new win.Event('focus'))
  await new Promise(r => setTimeout(r, 0))
  assert.equal(b.calls.state.length, n0 + 1, '對話區卸載後，焦點事件不會再打到後端')
})

test('每批最多 50 個，同一批沒變不重查；新進來的訊息只查新的附件', async () => {
  const b = backend()
  const many = Array.from({ length: 120 }, (_, i) => file(`00000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`, `第${i + 1}號電費單.pdf`))
  const m = await mountPane(b, many)
  try {
    assert.deepEqual(b.calls.state.map(c => c.length), [50, 50, 20])
    assert.deepEqual(b.calls.state.flat(), many.map(a => a.id), '每個編號只問一次')
    P.log.push({ k: 'them', text: '', t: 9, id: 'm9', photos: [FILE_B] })
    await settle(m)
    assert.deepEqual(b.calls.state.at(-1), [FILE_B.id], '新的一則只查它自己的附件')
    assert.equal(b.calls.state.length, 4)
    P.log.push({ k: 'them', text: '只有文字沒有附件', t: 10, id: 'm10' })
    await settle(m)
    assert.equal(b.calls.state.length, 4, '沒有新附件就不查')
  } finally { m.unmount() }
})

test('開啟資料夾失敗：底部那一條用白話說，不放路徑；接著重查，檔案確實被搬走就把另存鈕還給使用者', async () => {
  const b = backend()
  const m = await mountPane(b, [IMG_C])
  try {
    await m.trigger(act(m, IMG_C, 'saveas'), 'click'); await settle(m)
    assert.deepEqual(acts(m, IMG_C), ['reveal'])
    b.disk.clear()   // 還沒取得焦點，畫面還不知道檔案不見了
    await m.trigger(act(m, IMG_C, 'reveal'), 'click'); await settle(m)
    const bar = m.find('.typing').textContent
    assert.ok(bar.includes('找不到這個檔案，可能已被移動或刪除'), '白話原因出現在底部那一條')
    assert.ok(!bar.includes('Downloads') && !bar.includes('C:\\'), '不放路徑')
    assert.deepEqual(acts(m, IMG_C), ['saveas'], '失敗之後馬上重查，不用等焦點')
  } finally { m.unmount() }
})

test('看大圖與單張圖、檔案卡共用同一份查詢結果；方格裡的圖點開大圖時才查它', async () => {
  const b = backend()
  b.preSaved(IMG_C); b.preSaved(GRID_1)
  const log = [{ k: 'them', text: '', t: 1, id: 'm1', photos: [IMG_C] }, { k: 'them', text: '', t: 2, id: 'm2', photos: [GRID_1, GRID_2] }]
  const m = await mountPane(b, null, { log })
  try {
    assert.deepEqual(b.calls.state.flat(), [IMG_C.id], '方格裡的圖還沒點開就不查')
    await m.trigger(m.find(`[data-att="${IMG_C.id}"]`), 'click'); await settle(m)
    assert.ok(viewer(m), '看大圖開了')
    const btn = [...viewer(m).querySelectorAll('.pv-msg button')].find(x => x.textContent.trim() === '開啟資料夾')
    assert.ok(btn, '存過、檔案還在：看大圖也有開啟資料夾')
    assertNoEl(viewer(m), '.pv-save', '另存鈕換成開啟資料夾，與單張圖一致')
    assert.deepEqual(b.calls.state.flat(), [IMG_C.id], '同一個附件沒有因為開了看大圖又查一次')
    await m.trigger(btn, 'click')
    assert.deepEqual(b.calls.reveal, [[IMG_C.id]])
    b.disk.clear(); await focusWindow(m)
    assert.ok(viewer(m).querySelector('.pv-save'), '檔案被搬走：看大圖的另存鈕也回來')
    assert.ok(![...viewer(m).querySelectorAll('button')].some(x => x.textContent.trim() === '開啟資料夾'))
    await m.trigger(viewer(m).querySelector('.pv-close'), 'click'); await settle(m)
    assert.ok(!viewer(m), '沒有預覽視窗')
    await m.trigger(m.find(`[data-att="${GRID_1.id}"]`), 'click'); await settle(m)
    assert.ok(b.calls.state.flat().includes(GRID_1.id), '方格裡的圖點開大圖之後才查')
    b.disk.add(DESK_DIR + GRID_1.name); await focusWindow(m)
    assert.ok([...viewer(m).querySelectorAll('.pv-msg button')].some(x => x.textContent.trim() === '開啟資料夾'), '方格裡的圖在看大圖裡也有')
    assert.equal(m.findAll('.att-grid .att-acts').length, 0, '格子本身仍然沒有動作列')
  } finally { m.unmount() }
})

test('看大圖裡按另存：存好之後出現開啟資料夾（原本另存鈕收起來）', async () => {
  const b = backend()
  const m = await mountPane(b, [IMG_C])
  try {
    await m.trigger(m.find(`[data-att="${IMG_C.id}"]`), 'click'); await settle(m)
    await m.trigger(viewer(m).querySelector('.pv-save'), 'click'); await settle(m)
    assert.deepEqual(b.calls.save, [[IMG_C.id, IMG_C.name]])
    assert.ok([...viewer(m).querySelectorAll('.pv-msg button')].some(x => x.textContent.trim() === '開啟資料夾'))
    assert.deepEqual(acts(m, IMG_C), ['reveal'], '單張圖那一排也跟著變，三處同一份結果')
  } finally { m.unmount() }
})

test('手機：存檔成功（外殼放進下載之後）才記位置；之後每個存過的附件都有開啟資料夾；取消不記', async () => {
  const b = backend({ phone: true })
  const m = await mountPane(b, [FILE_A, FILE_B, IMG_C], { phone: true })
  try {
    assert.deepEqual(acts(m, IMG_C), ['save', 'share'], '手機原樣：儲存、分享')
    b.mode.cancel = true
    await clickCard(m, FILE_A); await settle(m)
    assert.deepEqual(b.calls.record, [], '使用者取消：沒有存，不記')
    assert.deepEqual(acts(m, FILE_A), [])
    b.mode.cancel = false
    await clickCard(m, FILE_A); await settle(m)
    await clickCard(m, FILE_B); await settle(m)
    await m.trigger(act(m, IMG_C, 'save'), 'click'); await settle(m)
    assert.deepEqual(b.calls.record, [[FILE_A.id, '下載/ASN/十二月電費單.pdf'], [FILE_B.id, '下載/ASN/現場照片清單.xlsx'], [IMG_C.id, '下載/ASN/機房外觀.webp']], '記的是給人看的位置字串')
    assert.deepEqual(acts(m, FILE_A), ['reveal'])
    assert.deepEqual(acts(m, FILE_B), ['reveal'])
    assert.deepEqual(acts(m, IMG_C), ['share', 'reveal'], '分享不是下載，仍在；儲存換成開啟資料夾')
    await m.trigger(act(m, FILE_B, 'reveal'), 'click')
    assert.deepEqual(b.calls.reveal, [[FILE_B.id]])
  } finally { m.unmount() }
})

test('手機：位置記不下來也不能讓存檔失敗；電腦沒有 savedRecord 這個函式', async () => {
  const b = backend({ phone: true })
  b.api.savedRecord = async () => { throw new Error('寫不進去') }
  const m = await mountPane(b, [FILE_A], { phone: true })
  try {
    await clickCard(m, FILE_A); await settle(m)
    assert.ok(m.find('.typing').textContent.includes('已儲存'), '存檔本身照常成功')
    assert.ok(!m.find('.typing').textContent.includes('寫不進去'), '記不下來的原文不上畫面')
  } finally { m.unmount() }
  const d = backend()
  assert.equal(d.api.savedRecord, undefined)
  const m2 = await mountPane(d, [FILE_A])
  try { await clickCard(m2, FILE_A); await settle(m2); assert.deepEqual(acts(m2, FILE_A), ['reveal']) } finally { m2.unmount() }
})

test('對話底部那一條：存好時只寫結果、不寫存到哪（#2750），「開啟資料夾」不在條上', async () => {
  const b = backend()
  const m = await mountPane(b, [FILE_A])
  try {
    await clickCard(m, FILE_A); await settle(m)
    const bar = m.find('.typing')
    assert.ok(bar.textContent.includes('已儲存') && !bar.textContent.includes(DESK_DIR) && !bar.textContent.includes(FILE_A.name), '條上只寫結果，沒有路徑與檔名（位置由動作列的「開啟資料夾」給；細節見 save-no-path-pane-2750.test.mjs）')
    assert.ok(!bar.textContent.includes('開啟資料夾') && !bar.querySelector('[data-act="reveal"]'), '「開啟資料夾」不在條上')
  } finally { m.unmount() }
})

test('沒有 reveal 的外殼：不畫「開啟資料夾」，也不去查存檔位置', async () => {
  const b = backend()
  delete b.api.reveal; delete b.api.open   // 沒有開資料夾、也沒有開檔案的外殼：卡片和以前完全一樣
  b.preSaved(FILE_A)
  const m = await mountPane(b, [FILE_A])
  try {
    await clickCard(m, FILE_A); await settle(m)
    assert.deepEqual(acts(m, FILE_A), [])
  } finally { m.unmount() }
})

test('守門：「開啟資料夾」只在附件下面的動作列與看大圖，不在對話底部那一條；沒有「最近存的那一個」的舊限制；reveal 只帶附件編號', () => {
  const pane = jsSource('ui/lib/chat/chatpane.mjs')
  const typing = pane.slice(pane.indexOf('<div class="typing"'), pane.indexOf('<teleport to="body" :disabled="!callApi">'))
  assert.ok(typing.length > 100, '找得到對話底部那一條的範本')
  assert.ok(!typing.includes('開啟資料夾') && !typing.includes('revealSaved'), '條上沒有「開啟資料夾」')
  assert.match(pane, /<att-actions v-if="photoApi && picActs\(p\) !== 'none'" :items="attItems\(p\)"/, '圖片下面的動作列會帶 reveal')
  assert.match(pane, /<att-actions v-if="photoApi && fileItems\(p\)\.length" :items="fileItems\(p\)"/, '檔案卡下面也有動作列')
  assert.ok(pane.includes("if (key === 'reveal') return revealSaved(p.id)"), '動作列的 reveal 走 revealSaved，帶附件編號')
  assert.ok(pane.includes('@click="revealSaved(viewer.id)"'), '看大圖的開啟資料夾走同一個函式')
  assert.ok(pane.includes('props.photoApi.reveal(id)'), '送給後端的只有附件編號')
  assert.ok(!/\bsavedId\b/.test(pane), '不再有「只有最近存的那一個」的限制')
  assert.ok(!pane.includes('v.saved') && !pane.includes('viewer.saved'), '看大圖不再自己記一份「存好了」')
})
