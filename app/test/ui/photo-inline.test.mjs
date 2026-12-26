// 對話裡的圖片直接顯示（#1911）：狀態判斷、自動下載門檻、同時最多 2 張的排隊、方格排法、剩 N 天提示、動作列守門、大圖記憶體上限
// 執行：node --test app/test/ui/photo-inline.test.mjs
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  AUTO_BYTES_DESK, AUTO_BYTES_PHONE, MAX_PARALLEL, MB, OPEN_ITEM, REVEAL_ITEM, actionItems, actsMode, autoFetchOk, bigButtonText, createFetchQueue, daysLeft, expiredHint, fileCardHint, fileCardMode, gridCell, inlineBox, inlineState, remainText, revealOnlyItems, sharePhoto, useGrid,
} from '../../ui/lib/photo/photo-inline.mjs'
import { formatBytes, recentPhotos } from '../../ui/lib/photo/photo.mjs'; import { jsSource } from '../helpers/js-module.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const read = rel => fs.readFileSync(path.join(here, '../..', rel), 'utf8')
const NOW = Date.parse('2026-11-25T00:00:00Z')
const FAR = '2099-01-01T00:00:00Z'
const pic = (extra = {}) => ({ id: 'p1', kind: 'image', name: 'a.webp', bytes: 200_000, width: 800, height: 600, thumb: null, expires_at: FAR, expired: false, ...extra })

test('狀態：沒縮圖、有縮圖、太大、過期、失敗、下載中、大圖已到', () => {
  const ctx = (o = {}) => ({ now: NOW, ...o })
  assert.equal(inlineState(pic({ thumb: null }), ctx()), 'wait', '沒縮圖（命令列寄的）：沒捲進畫面前先灰框等著')
  assert.equal(inlineState(pic({ thumb: 'data:image/webp;base64,AAAA' }), ctx()), 'wait', '有縮圖：先放縮圖等')
  assert.equal(inlineState(pic(), ctx({ visible: true })), 'loading', '捲進畫面要自動下載')
  assert.equal(inlineState(pic(), ctx({ job: 'queued' })), 'loading', '排隊中也顯示下載中')
  assert.equal(inlineState(pic(), ctx({ job: 'loading' })), 'loading')
  assert.equal(inlineState(pic(), ctx({ job: 'failed' })), 'failed')
  assert.equal(inlineState(pic(), ctx({ shown: true })), 'ready')
  assert.equal(inlineState(pic({ bytes: 4 * MB }), ctx({ visible: true })), 'big', '超過門檻不自動下載')
  assert.equal(inlineState(pic({ bytes: 4 * MB }), ctx({ forced: true, visible: true })), 'loading', '按了「下載照片」就下載')
  assert.equal(inlineState(pic({ expired: true }), ctx({ shown: true })), 'expired', '過期優先於一切')
  assert.equal(inlineState(pic({ expires_at: '2026-11-24T00:00:00Z' }), ctx({ job: 'failed' })), 'expired', '到期時間已過也算過期')
})

test('門檻：電腦 3 MB、手機 1.5 MB；剛好等於不算太大；大小不明照常下載', () => {
  assert.equal(AUTO_BYTES_DESK, 3 * MB)
  assert.equal(AUTO_BYTES_PHONE, 1.5 * MB)
  assert.equal(autoFetchOk(pic({ bytes: 3 * MB }), false), true)
  assert.equal(autoFetchOk(pic({ bytes: 3 * MB + 1 }), false), false)
  assert.equal(autoFetchOk(pic({ bytes: 2 * MB }), false), true, '電腦 2 MB 自動')
  assert.equal(autoFetchOk(pic({ bytes: 2 * MB }), true), false, '手機 2 MB 要人按')
  assert.equal(autoFetchOk(pic({ bytes: 1.5 * MB }), true), true)
  assert.equal(autoFetchOk(pic({ bytes: null }), true), true)
  assert.equal(inlineState(pic({ bytes: 2 * MB }), { now: NOW, phone: true, visible: true }), 'big')
  assert.equal(inlineState(pic({ bytes: 2 * MB }), { now: NOW, phone: false, visible: true }), 'loading')
  assert.equal(bigButtonText(pic({ bytes: 3.4 * MB }), formatBytes), '下載照片　3.4 MB')
  assert.equal(bigButtonText(pic({ bytes: null }), formatBytes), '下載照片')
})

test('動作列：只有大圖到了才能按；下載中反灰；失敗、太大、過期不放', () => {
  assert.equal(actsMode('ready'), 'on')
  for (const s of ['loading', 'wait', 'failed', 'big', 'expired']) assert.equal(actsMode(s), 'none', s + '：載入完成前不畫動作列')
})

test('動作列項目：電腦「儲存｜另存新檔」沒有分享；手機多「分享」', () => {
  // 同一種存法不放兩顆鈕：電腦只有另存新檔，手機儲存＋分享（#1912 做出直接存才把「儲存」加回電腦）
  assert.deepEqual(actionItems({ phone: false }).map(i => i.label), ['另存新檔'])
  assert.deepEqual(actionItems({ phone: true }).map(i => i.label), ['儲存', '分享'])
  assert.deepEqual(actionItems().map(i => i.key), ['saveas'])
})

test('存檔後的「開啟資料夾」放在附件下面的動作列（#1912、#2731 條上沒有鈕）：每個存過、檔案還在原位的附件各自有（#2746）', () => {
  // 圖片：存過而且檔案還在 → 下載／另存換成「開啟資料夾」（手機的「分享」不是下載，留著）；沒存過或檔案被搬走 → 原樣
  assert.deepEqual(actionItems({ phone: false, reveal: true }).map(i => i.label), ['開啟資料夾'])
  assert.deepEqual(actionItems({ phone: true, reveal: true }).map(i => i.label), ['分享', '開啟資料夾'])
  assert.deepEqual(actionItems({ phone: false, reveal: false }).map(i => i.label), ['另存新檔'])
  assert.deepEqual(actionItems({ phone: true, reveal: false }).map(i => i.label), ['儲存', '分享'])
  assert.equal(actionItems({ reveal: true }).at(-1).key, 'reveal')
  assert.ok(!actionItems({ phone: true, reveal: true }).some(i => i.key === 'save' || i.key === 'saveas'), '有開啟資料夾的時候沒有存檔鈕')
  // 檔案卡：本身就是「點了另存」，存好之後下面只多這一個
  assert.deepEqual(revealOnlyItems().map(i => [i.key, i.label]), [['reveal', '開啟資料夾']])
  // 回傳的是新物件，改它不會動到共用的那一份
  const a = revealOnlyItems(); a[0].label = 'x'
  assert.equal(REVEAL_ITEM.label, '開啟資料夾')
})

test('#2746 第二版：電腦檔案還在而且可以直接開 →「開啟檔案｜開啟資料夾」；只能開資料夾 → 一顆；其餘照舊；手機一個字都不改', () => {
  const labels = o => actionItems(o).map(i => i.label)
  assert.deepEqual(labels({ phone: false, reveal: true, open: true }), ['開啟檔案', '開啟資料夾'])
  assert.deepEqual(actionItems({ reveal: true, open: true }).map(i => i.key), ['open', 'reveal'])
  assert.deepEqual(labels({ phone: false, reveal: true, open: false }), ['開啟資料夾'], '還在但不可直接開：只有資料夾')
  assert.deepEqual(labels({ phone: false, reveal: false, open: false }), ['另存新檔'], '沒存過或被搬走：另存新檔')
  assert.deepEqual(labels({ phone: false, reveal: false, open: true }), ['另存新檔'], '沒有「還在」就不會有開啟檔案（open 只在 reveal 成立時有意義）')
  assert.deepEqual(labels({ phone: true, reveal: true, open: true }), ['分享', '開啟資料夾'], '手機不給開啟檔案')
  assert.deepEqual(labels({ phone: true, reveal: false, open: true }), ['儲存', '分享'])
  assert.deepEqual(OPEN_ITEM, { key: 'open', label: '開啟檔案' })
  const a = actionItems({ reveal: true, open: true }); a[0].label = 'x'
  assert.equal(OPEN_ITEM.label, '開啟檔案', '回傳的是新物件，改它不會動到共用的那一份')
})

test('#2746 第二版：電腦的檔案卡三種長相（可開／只能開資料夾／下載並另存）由同一個函式決定，字與點擊行為對得上', () => {
  assert.equal(fileCardMode({ desk: true, reveal: true, open: true }), 'open')
  assert.equal(fileCardMode({ desk: true, reveal: true, open: false }), 'reveal')
  assert.equal(fileCardMode({ desk: true, reveal: false, open: false }), 'save')
  assert.equal(fileCardMode({ desk: true, reveal: false, open: true }), 'save', '沒有「還在」就不會有開啟（open 只在 reveal 成立時有意義）')
  assert.equal(fileCardMode({ desk: false, reveal: true, open: true }), 'save', '手機（沒有開檔案的能力）：點卡片仍是另存')
  assert.equal(fileCardMode(), 'save')
  assert.equal(fileCardHint({ desk: true, reveal: true, open: true }), '點一下開啟')
  assert.equal(fileCardHint({ desk: true, reveal: true, open: false }), '點一下開啟資料夾')
  assert.equal(fileCardHint({ desk: true, reveal: false }), '點一下下載並另存')
  assert.equal(fileCardHint({ desk: false, reveal: true, open: true }), '點一下下載並另存', '手機字不變')
})

test('框大小：電腦最大 280×320、手機 250×300，保持比例、不放大；不知道長寬用固定比例', () => {
  assert.deepEqual(inlineBox(pic({ width: 1600, height: 1000 })), { w: 280, h: 175, known: true }, '橫圖')
  assert.deepEqual(inlineBox(pic({ width: 900, height: 1200 })), { w: 240, h: 320, known: true }, '直圖受高限制')
  assert.deepEqual(inlineBox(pic({ width: 1200, height: 1200 })), { w: 280, h: 280, known: true })
  assert.deepEqual(inlineBox(pic({ width: 1600, height: 1000 }), { phone: true }), { w: 250, h: 156, known: true })
  assert.deepEqual(inlineBox(pic({ width: 900, height: 1200 }), { phone: true }), { w: 225, h: 300, known: true })
  assert.deepEqual(inlineBox(pic({ width: 100, height: 50 })), { w: 100, h: 50, known: true }, '小圖不放大')
  assert.deepEqual(inlineBox(pic({ width: null, height: null })), { w: 280, h: 210, known: false })
})

test('方格：兩張以上排兩欄，每格電腦 138、手機 123', () => {
  assert.equal(useGrid(1), false)
  assert.equal(useGrid(2), true)
  assert.equal(useGrid(4), true)
  assert.equal(gridCell({ phone: false }), 138)
  assert.equal(gridCell({ phone: true }), 123)
})

test('剩 N 天：3 天以內才提醒（不滿一天算 1 天）；過期、沒期限不提醒', () => {
  const at = ms => pic({ expires_at: new Date(NOW + ms).toISOString() })
  const D = 86400_000
  assert.equal(remainText(at(2 * D + 3600_000), NOW), '剩 3 天可下載')
  assert.equal(remainText(at(3 * D), NOW), '剩 3 天可下載')
  assert.equal(remainText(at(3 * D + 1), NOW), '', '超過 3 天不提醒')
  assert.equal(remainText(at(3600_000), NOW), '剩 1 天可下載')
  assert.equal(remainText(at(-1), NOW), '', '過期了不寫剩幾天')
  assert.equal(remainText(pic({ expires_at: null }), NOW), '')
  assert.equal(daysLeft(at(10 * D), NOW), 10)
  assert.equal(daysLeft(pic({ expires_at: null }), NOW), null)
})

test('#6719 已過期的說明照這個附件實際的到期日寫；不知道到期日、或還沒到期就被作廢的只說超過保存期限', () => {
  const at = new Date(2026, 10, 12, 9, 30).toISOString()
  assert.equal(expiredHint(pic({ expires_at: at }), NOW), '11/12 到期，已刪除')
  assert.equal(expiredHint(pic({ expires_at: new Date(2025, 11, 31, 9, 30).toISOString() }), NOW), '2025/12/31 到期，已刪除')
  for (const p of [pic({ expired: true }), pic({ expired: true, expires_at: null }), pic({ expired: true, expires_at: 'x' })]) assert.equal(expiredHint(p, NOW), '超過保存期限，已刪除')
})

test('下載排隊：同時最多 2 張、其餘照順序等、做完補上；同一張不重複；排隊中的可取消', async () => {
  const log = []
  const q = createFetchQueue({ max: 2, onChange: (id, st) => log.push(`${id}:${st}`) })
  const gates = {}
  let live = 0, peak = 0
  const job = id => () => new Promise((res, rej) => {
    live++; peak = Math.max(peak, live)
    gates[id] = { ok: () => { live--; res() }, fail: () => { live--; rej(new Error('x')) } }
  })
  for (const id of ['a', 'b', 'c', 'd']) assert.equal(q.add(id, job(id)), true)
  assert.equal(q.add('a', job('a')), false, '正在跑的不重複加')
  assert.equal(q.add('c', job('c')), false, '排隊中的不重複加')
  await Promise.resolve(); await Promise.resolve()
  assert.equal(q.running, 2); assert.equal(q.waiting, 2)
  assert.deepEqual(Object.keys(gates), ['a', 'b'], '只有前兩張開始')
  assert.equal(q.cancel('d'), true, '還在排的可以取消')
  assert.equal(q.cancel('a'), false, '已經在跑的取消不了')
  gates.a.ok()
  await new Promise(r => setTimeout(r, 5))
  assert.deepEqual(Object.keys(gates), ['a', 'b', 'c'], 'a 做完，c 補上')
  gates.b.fail(); gates.c.ok()
  await new Promise(r => setTimeout(r, 5))
  assert.equal(q.running, 0); assert.equal(q.waiting, 0)
  assert.equal(peak, 2, '任何時候同時不超過 2 張')
  assert.equal(MAX_PARALLEL, 2, '預設同時最多 2 張')
  const dq = createFetchQueue(); let dlive = 0, dpeak = 0
  for (let i = 0; i < 6; i++) dq.add(`z${i}`, () => new Promise(r => { dlive++; dpeak = Math.max(dpeak, dlive); setTimeout(() => { dlive--; r() }, 3) }))
  await new Promise(r => setTimeout(r, 60))
  assert.equal(dpeak, 2, '不指定時也是同時最多 2 張，六張全部做完'); assert.equal(dq.running + dq.waiting, 0)
  assert.ok(log.includes('b:failed') && log.includes('a:done') && log.includes('d:idle'), log.join(' '))
})

test('大圖記憶體：一串多張不會互相擠掉；畫面上看得到的釘住不丟；總量超過上限丟最久沒看的；最新那張一定留著', () => {
  const r = recentPhotos(50, { maxChars: 100 })
  const big = n => 'x'.repeat(n)
  r.set('a', big(40)); r.set('b', big(40))
  r.pin('a')
  r.set('c', big(40))   // 120 > 100：a 最舊但釘住，丟 b
  assert.equal(r.has('a'), true); assert.equal(r.has('b'), false); assert.equal(r.has('c'), true)
  assert.equal(r.chars, 80)
  r.unpin('a'); r.set('d', big(40))
  assert.equal(r.has('a'), false, '放開後 a 才會被丟')
  const one = recentPhotos(50, { maxChars: 10 })
  one.set('huge', big(500))
  assert.equal(one.has('huge'), true, '單張超過上限也要留著（正在顯示）')
  const many = recentPhotos(80)
  for (let i = 0; i < 12; i++) many.set(`i${i}`, 'u')
  assert.equal(many.size, 12, '連續十幾張都還在（舊的只留 5 張會互相擠掉）')
  // peek 不算最近看過；有變就通知
  const s = recentPhotos(2); let n = 0
  const off = s.subscribe(() => n++)
  s.set('1', 'a'); s.set('2', 'b'); assert.equal(s.peek('1'), 'a'); s.set('3', 'c')
  assert.equal(s.has('1'), false, 'peek 沒有把 1 變成最近看的')
  s.clear(); assert.equal(n, 4); off(); s.set('x', 'y'); assert.equal(n, 4, '取消訂閱後不再通知')
})

test('分享：這支手機沒有分享功能丟白話；交給系統分享面板；人自己關掉面板不算錯', async () => {
  const fetchFull = async () => ({ data_url: 'data:image/webp;base64,AA', mime: 'image/webp' })
  const toBlob = async () => new Blob(['x'], { type: 'image/webp' })
  await assert.rejects(sharePhoto({ fetchFull, id: 'i', name: 'a.webp', nav: {} }), /不能直接分享/)
  let got = null
  await sharePhoto({ fetchFull, toBlob, id: 'i', name: 'a.webp', nav: { share: async d => { got = d }, canShare: () => true } })
  assert.equal(got.files[0].name, 'a.webp')
  await sharePhoto({ fetchFull, toBlob, id: 'i', name: 'a.webp', nav: { share: async () => { throw Object.assign(new Error('x'), { name: 'AbortError' }) } } })
  await assert.rejects(sharePhoto({ fetchFull, toBlob, id: 'i', name: 'a.webp', nav: { share: async () => {}, canShare: () => false } }), /不能直接分享/)
})

test('守門：圖片下方有動作列；過期沒有任何動作；電腦沒有「分享」；手機才傳 phone', () => {
  const pane = jsSource('ui/lib/chat/chatpane.mjs')
  const tpl = pane.slice(pane.indexOf('<div class="photos"'), pane.indexOf('<div class="compose-row"'))
  assert.match(tpl, /<att-photo [^>]*><\/att-photo>\s*<att-actions v-if="photoApi && picActs\(p\) !== 'none'"/)
  assert.equal(actsMode('expired'), 'none')
  assert.match(pane, /const canShare = computed\(\(\) => !!\(props\.phone && props\.photoApi && typeof props\.photoApi\.share === 'function'\)\)/)
  assert.match(pane, /actionItems\(\{ phone: !!\(props\.phone && props\.photoApi\), reveal: revealHere\(p\), open: openHere\(p\) \}\)\.filter\(it => canShare\.value \|\| it\.key !== 'share'\)/)
  assert.doesNotMatch(read('ui/pages/list/list.js') + read('ui/pages/chat/chat.js') + read('ui/pages/list/list.html') + read('ui/pages/chat/chat.html'), /:phone=|photoApi[^\n]*share/, '電腦版不傳 phone、也沒有 share')
  assert.match(pane, /props\.photoApi\.fetch\(p\.id, expiryMs\(p\)\)/)
})
