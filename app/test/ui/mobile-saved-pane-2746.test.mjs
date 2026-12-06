// #2746 手機版掛上真的對話區（ChatPane）：存一個 → 開啟資料夾；在「檔案」App 刪掉再開對話 → 回到下載；再下載 → 又是開啟資料夾；搬到別的資料夾 → 仍是開啟資料夾。
// 假的 Rust 與假的外殼見 helpers/phone-shell.mjs；ChatPane 與 pane-photo.mjs 一個字都沒改，所以這裡也守「畫面端完全不知道位址」。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { jsSource } from '../helpers/js-module.mjs'
import { FILE_A, IMG_C, act, acts, cardSub, clickCard, focusWindow, mountPane, settle } from '../helpers/saved-loc-pane.mjs'
import { itemUri, phoneStack } from '../helpers/phone-shell.mjs'

const open = (s, photos) => mountPane(s, photos, { phone: true })
const LABEL = '下載/ASN/' + FILE_A.name

test('四步驗收（手機）：存一個 → 開啟資料夾；刪掉再開對話 → 回到下載；再下載 → 開啟資料夾；搬走 → 仍是開啟資料夾', async () => {
  const s = phoneStack()
  let m = await open(s, [FILE_A, IMG_C])
  const base = { fileActs: acts(m, FILE_A), fileSub: cardSub(m, FILE_A), imgActs: acts(m, IMG_C) }
  assert.deepEqual(base.imgActs, ['save', 'share'], '還沒存過：手機原樣')
  try {
    // 1. 存一個
    await clickCard(m, FILE_A); await settle(m)
    assert.deepEqual(acts(m, FILE_A), ['reveal'], '存好：開啟資料夾')
    assert.deepEqual(s.table.get(FILE_A.id), { label: LABEL, uri: itemUri(1001) }, 'Rust 的記錄有位置與位址')
  } finally { m.unmount() }
  // 2. 到「檔案」App 刪掉，重開對話
  s.deleteInFiles(FILE_A.name)
  m = await open(s, [FILE_A, IMG_C])
  try {
    assert.deepEqual(acts(m, FILE_A), base.fileActs, '被刪掉：動作列回到沒存過的樣子')
    assert.equal(cardSub(m, FILE_A), base.fileSub, '檔案卡的字也回到「點一下下載並另存」那一句')
    assert.deepEqual(acts(m, IMG_C), base.imgActs, '沒存過的圖片不受影響')
    // 3. 再點下載
    await clickCard(m, FILE_A); await settle(m)
    assert.deepEqual(acts(m, FILE_A), ['reveal'], '重新存好：又變回開啟資料夾')
    assert.deepEqual(s.table.get(FILE_A.id), { label: LABEL, uri: itemUri(1002) }, '記錄換成新的項目位址')
    assert.ok(m.find('.typing').textContent.includes('已存好'), '底部只寫結果（#2750：不寫存到哪，位置由動作列的「開啟資料夾」給）')
    assert.ok(!m.find('.typing').textContent.includes(LABEL) && !m.find('.typing').textContent.includes('content://'), '畫面上看不到位置與位址')
  } finally { m.unmount() }
  // 4. 搬到別的資料夾：系統清單裡仍是同一個項目
  s.moveInFiles(FILE_A.name)
  m = await open(s, [FILE_A, IMG_C])
  try { assert.deepEqual(acts(m, FILE_A), ['reveal'], '搬走：維持開啟資料夾（開的是系統下載清單）') } finally { m.unmount() }
})

test('圖片也一樣：存好 → 儲存換成開啟資料夾（分享仍在）；刪掉再開 → 儲存回來', async () => {
  const s = phoneStack()
  let m = await open(s, [IMG_C])
  try {
    await m.trigger(act(m, IMG_C, 'save'), 'click'); await settle(m)
    assert.deepEqual(acts(m, IMG_C), ['share', 'reveal'])
  } finally { m.unmount() }
  s.deleteInFiles(IMG_C.name)
  m = await open(s, [IMG_C])
  try { assert.deepEqual(acts(m, IMG_C), ['save', 'share']) } finally { m.unmount() }
})

test('查不準維持上一次的樣子：外殼忙、回壞掉的字、沒回應，原本的開啟資料夾都不會消失，也不會誤變成下載', async () => {
  const s = phoneStack()
  const m = await open(s, [FILE_A])
  try {
    await clickCard(m, FILE_A); await settle(m)
    assert.deepEqual(acts(m, FILE_A), ['reveal'])
    s.deleteInFiles(FILE_A.name)   // 其實已經刪了，但這幾次都查不準
    for (const still of ['throw', 'garbage', 'missing', 'unknown']) {
      s.mode.still = still
      await focusWindow(m)
      assert.deepEqual(acts(m, FILE_A), ['reveal'], `外殼 ${still}：維持上一次`)
    }
    s.mode.still = 'real'
    await focusWindow(m)
    assert.deepEqual(acts(m, FILE_A), [], '查得準了才回到下載（檔案卡沒有動作列，點卡片本身下載）')
  } finally { m.unmount() }
})

test('一開對話就查不準：什麼都不多顯示（維持沒存過的樣子），之後查得準了才補上', async () => {
  const s = phoneStack()
  let m = await open(s, [FILE_A])
  try { await clickCard(m, FILE_A); await settle(m) } finally { m.unmount() }
  s.mode.still = 'throw'
  m = await open(s, [FILE_A])
  try {
    assert.deepEqual(acts(m, FILE_A), [], '第一次就查不準：不多顯示任何東西')
    s.mode.still = 'real'
    await focusWindow(m)
    assert.deepEqual(acts(m, FILE_A), ['reveal'])
  } finally { m.unmount() }
})

test('升級前存的舊記錄（沒有位址）：維持開啟資料夾，不會一升級就全部變成可以下載', async () => {
  const s = phoneStack()
  s.table.set(FILE_A.id, { label: LABEL })   // 上一版存的：只有位置文字、系統下載清單裡什麼都查不到
  const m = await open(s, [FILE_A])
  try {
    assert.deepEqual(acts(m, FILE_A), ['reveal'])
    assert.deepEqual(s.calls.still, [])
  } finally { m.unmount() }
})

test('存檔位置記不下來也不能讓存檔失敗；位址暫放不外洩給畫面', async () => {
  const s = phoneStack()
  s.rust.savedRecord = async () => { throw new Error('寫不進去') }
  const m = await open(s, [FILE_A])
  try {
    await clickCard(m, FILE_A); await settle(m)
    assert.ok(m.find('.typing').textContent.includes('已存好'), '存檔本身照常成功')
    assert.ok(!m.find('.typing').textContent.includes('寫不進去'))
  } finally { m.unmount() }
})

test('畫面端沒有被改：ChatPane 與 pane-photo.mjs 完全沒有位址這回事，手機入口才是唯一接外殼的地方', () => {
  const pane = jsSource('ui/lib/chat/chatpane.mjs')   // 本檔加 chatpane/ 底下的子模組（含 pane-photo.mjs）
  assert.ok(pane.length > 1000)
  assert.doesNotMatch(pane, /\buri\b|exportedStillThere|content:\/\/media|createPhoneSaved/i, 'ChatPane 一個字都不知道位址')
  assert.match(pane, /props\.photoApi\.savedState\(ids\)/, '仍然只經 photoApi.savedState 查')
  assert.match(pane, /await record\(id, shown\)/, '仍然只把給人看的位置交給 savedRecord')
  const boot = jsSource('ui/pages/m/boot.mjs')
  const photo = boot.slice(boot.indexOf('const phoneSaved = createPhoneSaved({'), boot.indexOf('export const info = '))
  assert.match(photo, /api: mobilePhotoApi,/)
  assert.match(photo, /exportSaved: path => savePhotoOnPhone\(path, bridge\),/)
  assert.match(photo, /stillThere: uris => bridge\?\.exportedStillThere\(uris\) \?\? null,/)
  assert.match(photo, /save: phoneSaved\.save,/)
  assert.match(photo, /savedState: phoneSaved\.savedState,/)
  assert.match(photo, /savedRecord: phoneSaved\.savedRecord,/)
  assert.doesNotMatch(photo, /\n\s*open\s*[:(]/, '手機沒有 photoApi.open')
  assert.doesNotMatch(boot, /手機查不了檔案還在不在|是另一張單/, '舊的註解（說手機查不了、「檔案被搬走」是另一張單）已經不是事實，要拿掉')
})
