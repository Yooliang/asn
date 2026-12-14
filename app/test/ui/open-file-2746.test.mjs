// #2746 第二版：檔案還在原位而且可以直接開啟時，提供「開啟檔案」，卡片上的字也跟著變。
// 擁有者 12-06：「檔案還找得到的要提供直接開啟檔案的選項 然後這種檔案的卡片裡面寫的文字也要跟著變動才對 圖片的也一樣」；
// 「F檔案 被搬走應該要可以再下載啊 除非過期 線上沒有檔案了」。
// 真的掛載 ChatPane，後端是假的 Rust（helpers/saved-loc-pane.mjs）：能不能直接開由後端回的 can_open 決定，前端不自己看副檔名。
// 電腦：檔案卡三種長相（可開／只能開資料夾／下載並另存）、單張圖、看大圖三處一致；手機一個字都不改。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { jsSource } from '../helpers/js-module.mjs'
import {
  FILE_A, FILE_B, GRID_1, GRID_2, IMG_C, OLD_FILE, act, acts, backend, cardAria, cardSub, clickCard, file, focusWindow, image, labels, mountPane, settle, viewer, viewerButtons,
} from '../helpers/saved-loc-pane.mjs'
import { assertNoEl } from '../helpers/render.mjs'

const FILE_X = file('88888888-8888-4888-8888-888888888888', '設備清冊.pdf')   // 使用者在另存對話框把它改名成 .bat：還在，但不能直接開
const IMG_D = image('99999999-9999-4999-8999-999999999999', '主控室.webp')
const SUB_SAVE = '117 KB　點一下下載並另存', SUB_OPEN = '117 KB　點一下開啟', SUB_REVEAL = '117 KB　點一下開啟資料夾'

test('電腦檔案卡三種長相：可直接開 →「點一下開啟」＋兩顆鈕；只能開資料夾 →「點一下開啟資料夾」＋一顆鈕；搬走或沒存過 →「點一下下載並另存」＋另存新檔', async () => {
  const b = backend()
  b.mode.rename[FILE_X.id] = '設備清冊.bat'
  const m = await mountPane(b, [FILE_A, FILE_X])
  try {
    for (const a of [FILE_A, FILE_X]) {
      assert.equal(cardSub(m, a), SUB_SAVE, '還沒存過：字不變')
      assert.deepEqual(labels(m, a), ['另存新檔'], '還沒存過：下面多一顆另存新檔，和單張圖一樣')
    }
    await clickCard(m, FILE_A); await settle(m)
    await clickCard(m, FILE_X); await settle(m)
    assert.equal(cardSub(m, FILE_A), SUB_OPEN)
    assert.deepEqual(labels(m, FILE_A), ['開啟檔案', '開啟資料夾'])
    assert.deepEqual(acts(m, FILE_A), ['open', 'reveal'])
    assert.equal(cardSub(m, FILE_X), SUB_REVEAL, '不在放行清單：只能開資料夾，字也只講資料夾')
    assert.deepEqual(labels(m, FILE_X), ['開啟資料夾'])
    assert.ok(cardAria(m, FILE_A).endsWith('，點一下開啟') && cardAria(m, FILE_X).endsWith('，點一下開啟資料夾'), '讀屏軟體念的字跟著變')
    b.disk.clear()   // 兩個都被搬走了
    await focusWindow(m)
    for (const a of [FILE_A, FILE_X]) {
      assert.equal(cardSub(m, a), SUB_SAVE, '搬走：字回到下載並另存（只要沒過期，線上還有檔案就能再下載）')
      assert.deepEqual(labels(m, a), ['另存新檔'])
      assert.ok(cardAria(m, a).endsWith('，點一下下載並另存'))
    }
    await clickCard(m, FILE_A); await settle(m)
    assert.equal(b.calls.save.filter(c => c[0] === FILE_A.id).length, 2, '搬走之後點卡片真的又存了一次')
    assert.equal(cardSub(m, FILE_A), SUB_OPEN, '再存之後又可以開')
  } finally { m.unmount() }
})

test('放行清單先收窄：存好的 Office、csv、zip 檔還在原位，也只有「開啟資料夾」，卡片字講資料夾', async () => {
  const names = ['報價單.docx', '現場照片清單.xlsx', '簡報.pptx', '電表資料.csv', '照片包.zip']
  const files = names.map((n, i) => file(`aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa${i}`, n))
  const b = backend()
  const m = await mountPane(b, [FILE_A, ...files])
  try {
    for (const f of [FILE_A, ...files]) { await clickCard(m, f); await settle(m) }
    assert.equal(cardSub(m, FILE_A), SUB_OPEN, '對照：pdf 還是可以直接開')
    for (const f of files) {
      assert.equal(cardSub(m, f), SUB_REVEAL, `${f.name}：只能開資料夾`)
      assert.deepEqual(labels(m, f), ['開啟資料夾'], `${f.name}：沒有「開啟檔案」`)
    }
    assert.equal(b.calls.open.length, 0, '一次都沒有請後端開檔案')
  } finally { m.unmount() }
})

test('點檔案卡：可開 → 開啟檔案；只能開資料夾 → 開資料夾；其餘 → 另存；送給後端的都只有附件編號', async () => {
  const b = backend()
  b.preSaved(FILE_A); b.preSaved(FILE_X, '設備清冊.bat')
  const m = await mountPane(b, [FILE_A, FILE_X, FILE_B])
  try {
    await clickCard(m, FILE_A)
    assert.deepEqual([b.calls.open, b.calls.reveal, b.calls.save], [[[FILE_A.id]], [], []], '可開：只開檔案，不另存、不開資料夾')
    await clickCard(m, FILE_X)
    assert.deepEqual([b.calls.open.length, b.calls.reveal, b.calls.save.length], [1, [[FILE_X.id]], 0], '不可開：開資料夾')
    await clickCard(m, FILE_B); await settle(m)
    assert.deepEqual([b.calls.open.length, b.calls.reveal.length, b.calls.save], [1, 1, [[FILE_B.id, FILE_B.name]]], '沒存過：另存')
    assert.ok(!JSON.stringify([b.calls.open, b.calls.reveal]).includes('Downloads'), '前端沒有傳路徑')
  } finally { m.unmount() }
})

test('動作列的按鈕：「開啟檔案」只送附件編號給 open、「開啟資料夾」送給 reveal，互不串', async () => {
  const b = backend()
  b.preSaved(FILE_A)
  const m = await mountPane(b, [FILE_A])
  try {
    await m.trigger(act(m, FILE_A, 'open'), 'click')
    assert.deepEqual([b.calls.open, b.calls.reveal], [[[FILE_A.id]], []])
    await m.trigger(act(m, FILE_A, 'reveal'), 'click')
    assert.deepEqual([b.calls.open, b.calls.reveal], [[[FILE_A.id]], [[FILE_A.id]]])
    assert.deepEqual(b.calls.save, [], '都沒有觸發另存')
  } finally { m.unmount() }
})

test('單張圖：可開 →「開啟檔案｜開啟資料夾」；只能開資料夾 → 一顆；搬走 → 另存新檔；點圖本身仍是看大圖', async () => {
  const b = backend()
  b.preSaved(IMG_C); b.preSaved(IMG_D, '主控室.exe')
  const m = await mountPane(b, null, { log: [{ k: 'them', text: '', t: 1, id: 'm1', photos: [IMG_C] }, { k: 'them', text: '', t: 2, id: 'm2', photos: [IMG_D] }] })
  try {
    assert.deepEqual(labels(m, IMG_C), ['開啟檔案', '開啟資料夾'])
    assert.deepEqual(labels(m, IMG_D), ['開啟資料夾'])
    b.disk.clear(); await focusWindow(m)
    assert.deepEqual(labels(m, IMG_C), ['另存新檔'])
    assert.deepEqual(labels(m, IMG_D), ['另存新檔'])
    b.preSaved(IMG_C); await focusWindow(m)
    await m.trigger(act(m, IMG_C, 'open'), 'click')
    assert.deepEqual(b.calls.open, [[IMG_C.id]])
    await m.trigger(m.find(`[data-att="${IMG_C.id}"]`), 'click'); await settle(m)
    assert.ok(viewer(m), '點圖本身還是看大圖，不是開檔案')
    assert.deepEqual(b.calls.open, [[IMG_C.id]])
  } finally { m.unmount() }
})

test('看大圖：可開 → 訊息列兩顆「開啟檔案」「開啟資料夾」、標題列沒有存檔鈕；只能開資料夾 → 一顆；搬走 → 存檔鈕回來；方格裡的圖點開之後也一樣', async () => {
  const b = backend()
  b.preSaved(IMG_C); b.preSaved(IMG_D, '主控室.exe'); b.preSaved(GRID_1)
  const log = [{ k: 'them', text: '', t: 1, id: 'm1', photos: [IMG_C] }, { k: 'them', text: '', t: 2, id: 'm2', photos: [IMG_D] }, { k: 'them', text: '', t: 3, id: 'm3', photos: [GRID_1, GRID_2] }]
  const m = await mountPane(b, null, { log })
  try {
    await m.trigger(m.find(`[data-att="${IMG_C.id}"]`), 'click'); await settle(m)
    assert.deepEqual(viewerButtons(m), ['開啟檔案', '開啟資料夾'])
    assertNoEl(viewer(m), '.pv-save')
    await m.trigger([...viewer(m).querySelectorAll('.pv-msg button')][0], 'click')
    assert.deepEqual(b.calls.open, [[IMG_C.id]], '看大圖的「開啟檔案」也只送附件編號')
    b.disk.clear(); await focusWindow(m)
    assert.deepEqual(viewerButtons(m), [])
    assert.ok(viewer(m).querySelector('.pv-save'), '搬走：存檔鈕回來')
    await m.trigger(viewer(m).querySelector('.pv-close'), 'click'); await settle(m)
    b.preSaved(IMG_D, '主控室.exe'); await focusWindow(m)
    await m.trigger(m.find(`[data-att="${IMG_D.id}"]`), 'click'); await settle(m)
    assert.deepEqual(viewerButtons(m), ['開啟資料夾'], '只能開資料夾：只有一顆')
    await m.trigger(viewer(m).querySelector('.pv-close'), 'click'); await settle(m)
    b.preSaved(GRID_1); await focusWindow(m)
    await m.trigger(m.find(`[data-att="${GRID_1.id}"]`), 'click'); await settle(m)
    assert.deepEqual(viewerButtons(m), ['開啟檔案', '開啟資料夾'], '方格裡的圖點開大圖之後也有')
    assert.equal(m.findAll('.att-grid .att-acts').length, 0, '格子本身仍然沒有動作列')
  } finally { m.unmount() }
})

test('開啟失敗：底部那一條用白話說、不放路徑；接著重查，檔案確實不見了就把另存新檔還給使用者', async () => {
  const b = backend()
  b.preSaved(FILE_A)
  const m = await mountPane(b, [FILE_A])
  try {
    b.disk.clear()   // 還沒取得焦點，畫面還不知道
    await clickCard(m, FILE_A); await settle(m)
    const bar = m.find('.typing').textContent
    assert.ok(bar.includes('找不到這個檔案，可能已被移動或刪除'))
    assert.ok(!bar.includes('Downloads') && !bar.includes('C:\\'), '不放路徑')
    assert.equal(cardSub(m, FILE_A), SUB_SAVE, '失敗之後馬上重查，卡片回到下載並另存')
    assert.deepEqual(acts(m, FILE_A), ['saveas'])
    assert.equal(b.calls.save.length, 0, '開檔失敗不會偷偷變成另存')
  } finally { m.unmount() }
  const c = backend()
  c.preSaved(FILE_A)
  c.api.open = async id => { c.calls.open.push([id]); throw new Error('開不了這個檔案，請稍後再試') }   // 檔案還在，但系統開不起來
  const m2 = await mountPane(c, [FILE_A])
  try {
    await m2.trigger(act(m2, FILE_A, 'open'), 'click'); await settle(m2)
    assert.ok(m2.find('.typing').textContent.includes('開不了這個檔案，請稍後再試'))
    assert.deepEqual(acts(m2, FILE_A), ['open', 'reveal'], '檔案還在：動作列照舊，可以再試或改開資料夾')
  } finally { m2.unmount() }
})

test('查不準或查不到：可開與不可開都維持上一次；第一次就查不準視同從沒存過', async () => {
  const b = backend()
  b.preSaved(FILE_A)
  const m = await mountPane(b, [FILE_A, FILE_B])
  try {
    assert.equal(cardSub(m, FILE_A), SUB_OPEN)
    b.mode.state = 'unknown'; await focusWindow(m)
    assert.equal(cardSub(m, FILE_A), SUB_OPEN, 'unknown：維持點一下開啟')
    assert.deepEqual(acts(m, FILE_A), ['open', 'reveal'])
    b.mode.state = 'throw'; await focusWindow(m)
    assert.equal(cardSub(m, FILE_A), SUB_OPEN, '逾時：維持')
    assert.equal(cardSub(m, FILE_B), SUB_SAVE)
  } finally { m.unmount() }
  const c = backend()
  c.preSaved(FILE_A); c.mode.state = 'unknown'
  const m2 = await mountPane(c, [FILE_A])
  try {
    assert.equal(cardSub(m2, FILE_A), SUB_SAVE, '第一次就查不準（沒有上一次）：視同從沒存過')
    assert.deepEqual(acts(m2, FILE_A), ['saveas'])
  } finally { m2.unmount() }
})

test('剛存好：先當作不能直接開，馬上向後端確認一次（只問這一個）；確認之後依後端的答案變成可開或不可開', async () => {
  const b = backend()
  b.mode.rename[FILE_X.id] = '設備清冊.bat'
  const m = await mountPane(b, [FILE_A, FILE_X])
  try {
    const n = b.calls.state.length
    await clickCard(m, FILE_A); await settle(m)
    assert.deepEqual(b.calls.state.slice(n), [[FILE_A.id]], '存好之後只重問這一個附件')
    assert.equal(cardSub(m, FILE_A), SUB_OPEN)
    await clickCard(m, FILE_X); await settle(m)
    assert.deepEqual(b.calls.state.slice(n), [[FILE_A.id], [FILE_X.id]])
    assert.equal(cardSub(m, FILE_X), SUB_REVEAL)
  } finally { m.unmount() }
})

test('過期的附件與方格裡的圖不變：檔案卡字不變且不能點、沒有動作列', async () => {
  const b = backend()
  b.preSaved(OLD_FILE); b.preSaved(GRID_1); b.preSaved(GRID_2)
  const m = await mountPane(b, null, { log: [{ k: 'them', text: '', t: 1, id: 'm1', photos: [OLD_FILE] }, { k: 'them', text: '', t: 2, id: 'm2', photos: [GRID_1, GRID_2] }] })
  try {
    assert.equal(cardSub(m, OLD_FILE), '已過期，檔案已刪除')
    assert.ok(cardAria(m, OLD_FILE).endsWith('（已過期）'))
    assert.equal(m.find('.filecard').disabled, true, '過期的卡片不能點')
    assert.deepEqual(acts(m, OLD_FILE), [])
    assert.equal(m.findAll('.att-grid .att-acts').length, 0)
    assert.deepEqual(b.calls.state.flat(), [], '過期的與方格裡的都不查')
  } finally { m.unmount() }
})

test('手機一個字都不改：檔案卡字與點擊行為照舊、不新增動作列、沒有開啟檔案；存好之後也不會多問後端', async () => {
  const b = backend({ phone: true })
  assert.equal(b.api.open, undefined, '手機的 photoApi 沒有 open')
  const m = await mountPane(b, [FILE_A, IMG_C], { phone: true })
  try {
    assert.equal(cardSub(m, FILE_A), SUB_SAVE)
    assert.deepEqual(acts(m, FILE_A), [], '手機的檔案卡沒有存過就沒有動作列（不新增另存新檔）')
    assert.deepEqual(labels(m, IMG_C), ['儲存', '分享'])
    const n = b.calls.state.length
    await clickCard(m, FILE_A); await settle(m)
    await m.trigger(act(m, IMG_C, 'save'), 'click'); await settle(m)
    assert.equal(cardSub(m, FILE_A), SUB_SAVE, '存過之後字還是下載並另存')
    assert.deepEqual(labels(m, FILE_A), ['開啟資料夾'], '手機存過：只有開啟資料夾（第一版的樣子）')
    assert.deepEqual(labels(m, IMG_C), ['分享', '開啟資料夾'])
    assert.equal(b.calls.state.length, n, '手機存好之後不再多問一次（有記錄一律 here）')
    await clickCard(m, FILE_A); await settle(m)
    assert.equal(b.calls.save.filter(c => c[0] === FILE_A.id).length, 2, '點卡片仍是另存')
    assert.deepEqual(b.calls.open, [])
    assert.ok(!JSON.stringify([labels(m, FILE_A), labels(m, IMG_C)]).includes('開啟檔案'))
  } finally { m.unmount() }
})

test('守門：判斷是不是電腦只看有沒有 photoApi.open；開檔案只走 openSaved、只送附件編號；卡片字與點擊由同一個函式決定；看大圖有開啟檔案', () => {
  const pane = jsSource('ui/lib/chat/chatpane.mjs')
  assert.ok(pane.includes("typeof props.photoApi?.open === 'function'"), '手機沒有 open，行為由這個自然區分')
  assert.ok(pane.includes('props.photoApi.open(id)'), '送給後端的只有附件編號')
  assert.ok(pane.includes("if (key === 'open') return openSaved(p.id)"), '動作列的 open 走 openSaved')
  assert.ok(pane.includes('@click="openSaved(viewer.id)"'), '看大圖的開啟檔案走同一個函式')
  assert.ok(pane.includes('formatBytes(p.bytes) + \'　\' + fileHint(p)') && pane.includes("'，' + fileHint(p)"), '卡片字與讀屏文字都來自 fileHint')
  assert.ok(!pane.includes("'，點一下下載並另存'") && !pane.includes("'　點一下下載並另存'"), '不再把字寫死在模板裡')
  assert.ok(!/photoApi\.open\([^i)]/.test(pane), '沒有拿路徑或名字去開，只有附件編號 id')
})
