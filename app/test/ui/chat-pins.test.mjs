// 對話名單釘選（#1479，0.2.26）：純邏輯 ＋ 接線（讀檔 regex，照 repo 既有風格）。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { skinCss } from '../skin-css.mjs'
import { EMPTY_PINS, MAX_PINS, PIN_LIMIT_TEXT, isPinned, mergePins, normalizePins, pinChat, pinMenuItem, pinMenuLabel, pinnedRows, sortPinned, togglePin, unpinChat, validChatId } from '../../ui/lib/chat/chat-pins.mjs'
import * as chatPinsModule from '../../ui/lib/chat/chat-pins.mjs'
import { normalizePrefs } from '../../ui/lib/mobile/mobile.mjs'
import { createRowPress, rowPressBind } from '../../ui/lib/roster/row-press.mjs'
import { styleCss } from '../helpers/ui-css.mjs'; import { jsSource } from '../helpers/js-module.mjs'
import { fid } from '../fake-relay.mjs'

const read = p => fs.readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8')
const ids = list => list.map(x => x.id)
// 釘選的鍵是「節點/夥伴代號」：a(名字)＝節點 A 上這位夥伴的對話鍵（測試用的假代號）
const a = name => fid('A', name)
const pinAll = (keys, t0 = 1000) => keys.reduce((s, k, i) => pinChat(s, k, t0 + i).state, EMPTY_PINS)

// ---------- 釘選／取消 ----------
test('pin：加進 pins、記時間、rev 加一；原本的物件不被改動', () => {
  const r = pinChat(EMPTY_PINS, a('小幫手'), 5000)
  assert.equal(r.ok, true)
  assert.deepEqual(r.state, { pins: [{ id: a('小幫手'), at: 5000 }], unpinned: [], rev: 1 })
  assert.deepEqual(EMPTY_PINS, { pins: [], unpinned: [], rev: 0 }, '原物件不變')
  assert.notEqual(r.state, EMPTY_PINS)
})
test('pin：已經釘了＝原樣回，不重算時間、不加 rev', () => {
  const s = pinAll([a('x')])
  const r = pinChat(s, a('x'), 9999)
  assert.deepEqual(r.state, s)
})
test('unpin：從 pins 拿掉並留一筆取消紀錄；再釘一次會清掉那筆紀錄', () => {
  const s = unpinChat(pinAll([a('x'), a('y')]), a('x'), 3000)
  assert.deepEqual(ids(s.pins), [a('y')])
  assert.deepEqual(s.unpinned, [{ id: a('x'), at: 3000 }])
  assert.equal(s.rev, 3)
  const again = pinChat(s, a('x'), 4000).state
  assert.deepEqual(again.unpinned, [])
  assert.equal(isPinned(again, a('x')), true)
})
test('isPinned／選單字：釘著寫「取消釘選」，沒釘寫「釘選」；壞 id 都當沒釘', () => {
  const s = pinAll([a('x')])
  assert.equal(isPinned(s, a('x')), true)
  assert.equal(isPinned(s, a('z')), false)
  assert.equal(isPinned(s, ''), false)
  assert.equal(isPinned(null, a('x')), false)
  assert.equal(pinMenuLabel(s, a('x')), '取消釘選')
  assert.equal(pinMenuLabel(s, a('z')), '釘選')
})
test('#4463 釘選選單：已釘滿時沒釘的那列停用並說明，已釘的取消照常、不滿照常', () => {
  const full = pinAll(Array.from({ length: MAX_PINS }, (_, i) => a(`夥伴${i}`)))
  assert.deepEqual(pinMenuItem(full, a('新夥伴')), { label: '釘選', ok: false, why: `已釘滿 ${MAX_PINS} 個，先取消一個` })
  assert.deepEqual(pinMenuItem(full, a('夥伴3')), { label: '取消釘選', ok: true, why: '' })
  assert.deepEqual(pinMenuItem(pinAll([a('x')]), a('z')), { label: '釘選', ok: true, why: '' })
  const list = read('ui/pages/list/list.html')
  assert.match(list, /buddy-why-pin/)
  assert.match(list, /room-why-pin/)
})
test('#4463 釘選選單：灰的按了不動作、選單不關', () => {
  const menu = read('ui/pages/list/buddy-menu.mjs')
  assert.match(menu, /export function buddyMenuTogglePin\(\) \{ if \(buddyPin\.value\.ok\) onBuddyMenuPick/)
  assert.match(menu, /export function roomMenuTogglePin\(\) \{ if \(!roomPin\.value\.ok\) return;/)
})
test('togglePin：釘 → 取消 → 釘，回報按完之後是不是釘著', () => {
  const a = togglePin(EMPTY_PINS, 'room:r1', 100)
  assert.equal(a.pinned, true)
  const b = togglePin(a.state, 'room:r1', 200)
  assert.equal(b.pinned, false)
  assert.equal(isPinned(b.state, 'room:r1'), false)
  assert.equal(togglePin(b.state, 'room:r1', 300).pinned, true)
})

// ---------- 上限 50 ----------
test('上限 50：第 51 個拒絕、給看得懂的提示字，已釘的不動', () => {
  const keys = Array.from({ length: MAX_PINS }, (_, i) => fid('N', `夥伴${i}`))
  const full = pinAll(keys)
  assert.equal(full.pins.length, 50)
  const r = pinChat(full, fid('N', '第五十一個'), 99999)
  assert.equal(r.ok, false)
  assert.equal(r.text, PIN_LIMIT_TEXT)
  assert.match(r.text, /最多.*50/)
  assert.deepEqual(r.state, full)
  const t = togglePin(full, fid('N', '第五十一個'))
  assert.equal(t.ok, false)
  assert.equal(t.text, PIN_LIMIT_TEXT)
  assert.equal(togglePin(full, fid('N', '夥伴3')).ok, true, '滿了還是可以取消釘選')
})
test('normalize：存檔裡超過 50 個只留釘得最早的 50 個', () => {
  const pins = Array.from({ length: 60 }, (_, i) => ({ id: fid('N', String(i)), at: 1000 + i }))
  const s = normalizePins({ pins, unpinned: [], rev: 1 })
  assert.equal(s.pins.length, 50)
  assert.equal(s.pins[0].id, fid('N', '0'))
  assert.equal(s.pins[49].id, fid('N', '49'))
})

// ---------- 排序 ----------
test('sortPinned：釘選的在最上面、依釘選時間由舊到新，其餘維持原順序', () => {
  const rows = ['a', 'b', 'c', 'd', 'e'].map(n => ({ id: a(n) }))
  let s = pinChat(EMPTY_PINS, a('d'), 100).state
  s = pinChat(s, a('b'), 200).state
  s = pinChat(s, a('e'), 150).state
  assert.deepEqual(ids(sortPinned(rows, s)), ['d', 'e', 'b', 'a', 'c'].map(a))
  assert.deepEqual(ids(pinnedRows(rows, s)), ['d', 'e', 'b'].map(a))
  assert.deepEqual(ids(rows), ['a', 'b', 'c', 'd', 'e'].map(a), '傳進來的陣列不被改')
})
test('sortPinned：釘了但不在名單上的略過；沒釘任何東西＝原順序；可指定怎麼取位址', () => {
  const rows = [{ chatId: a('x') }, { chatId: a('y') }]
  assert.deepEqual(sortPinned(rows, pinAll([a('gone')]), r => r.chatId), rows)
  assert.deepEqual(sortPinned(rows, pinAll([a('y')]), r => r.chatId).map(r => r.chatId), [a('y'), a('x')])
  assert.deepEqual(sortPinned(null, EMPTY_PINS), [])
})

// ---------- 合併 ----------
test('merge：同一個 id 看誰的時間新；pin 較新釘選贏、unpin 較新取消贏', () => {
  const p = { pins: [{ id: a('x'), at: 200 }], unpinned: [], rev: 2 }
  const b = { pins: [], unpinned: [{ id: a('x'), at: 100 }], rev: 5 }
  assert.equal(isPinned(mergePins(p, b), a('x')), true)
  const c = { pins: [{ id: a('x'), at: 100 }], unpinned: [], rev: 1 }
  const d = { pins: [], unpinned: [{ id: a('x'), at: 300 }], rev: 1 }
  const m = mergePins(c, d)
  assert.equal(isPinned(m, a('x')), false)
  assert.deepEqual(m.unpinned, [{ id: a('x'), at: 300 }])
})
test('merge：同一個 id 的 pin 與 unpin 時間相同，釘選勝（兩個方向都一樣）', () => {
  const p = { pins: [{ id: a('x'), at: 500 }], unpinned: [], rev: 1 }
  const b = { pins: [], unpinned: [{ id: a('x'), at: 500 }], rev: 1 }
  for (const m of [mergePins(p, b), mergePins(b, p)]) {
    assert.equal(isPinned(m, a('x')), true)
    assert.deepEqual(m.unpinned, [])
  }
  assert.equal(isPinned(normalizePins({ pins: [{ id: a('x'), at: 500 }], unpinned: [{ id: a('x'), at: 500 }] }), a('x')), true, 'normalize 也是同一條規則')
})
test('merge：兩邊各自釘的都留；rev 取較大的再加一；不改原物件', () => {
  const p = { pins: [{ id: a('x'), at: 100 }], unpinned: [], rev: 3 }
  const b = { pins: [{ id: a('y'), at: 50 }], unpinned: [], rev: 7 }
  const m = mergePins(p, b)
  assert.deepEqual(ids(m.pins), [a('y'), a('x')], '依釘選時間由舊到新')
  assert.equal(m.rev, 8)
  assert.equal(p.rev, 3)
})

// ---------- 改名（#2479：鍵是代號，改名不換鍵，沒有搬家這回事）----------
test('改名不換鍵：釘選的鍵只有節點與代號，名字不在裡面，改名後同一個鍵還釘著、排序位置不變、沒有取消紀錄', () => {
  const key = a('舊 名字')
  let s = pinAll([key, a('別人')], 100)
  // 這位夥伴改名成「新名字」：對話鍵還是同一個（代號不變），列表上那一列只是顯示的名字換了
  const rows = [{ id: a('別人'), name: '別人' }, { id: key, name: '新名字' }]
  assert.equal(isPinned(s, key), true)
  assert.deepEqual(ids(sortPinned(rows, s)), [key, a('別人')], '還是排在原本的位置')
  assert.deepEqual(s.pins.find(p => p.id === key), { id: key, at: 100 }, '釘選時間不變')
  assert.deepEqual(s.unpinned, [], '沒有取消紀錄（舊的搬家機制會留一筆）')
  assert.equal(key.includes('名字'), false, '鍵裡沒有名字')
})
test('改名搬家機制已刪：chat-pins 不再匯出 renamedChatId', () => {
  assert.equal('renamedChatId' in chatPinsModule, false)
})
test('舊格式（節點/名字）的釘選：釘不進去、讀檔時整筆丟掉、不搬', () => {
  const old = 'A/舊 名字'
  assert.equal(pinChat(EMPTY_PINS, old, 1).ok, false)
  assert.equal(isPinned({ pins: [{ id: old, at: 1 }], unpinned: [], rev: 1 }, old), false)
  const s = normalizePins({ pins: [{ id: old, at: 100 }, { id: a('新'), at: 200 }], unpinned: [{ id: 'A/別的舊名字', at: 300 }], rev: 4 })
  assert.deepEqual(s.pins, [{ id: a('新'), at: 200 }])
  assert.deepEqual(s.unpinned, [])
  assert.equal(s.rev, 4)
})

// ---------- 對話位址 ----------
test('對話鍵：夥伴＝節點/代號（或程式條目 節點/proc:編號）、群組＝room:代號、通知＝notice:代號；舊的節點/名字、空、控制字元、過長都不認', () => {
  for (const id of [fid('node-1', '我的 夥伴'), 'room:6f2a', 'A/proc:30784', 'notice:n1']) assert.equal(validChatId(id), true, id)
  for (const id of ['node-1/我的 夥伴', 'N/名字 有 空白', '機/視窗（前景）', 'N/ａｂｃ #12', 'A/p_zzzz', '', 'a\nb', 'a\u0000b', 'x'.repeat(201), null, 5, undefined]) assert.equal(validChatId(id), false, String(id))
  assert.equal(pinChat(EMPTY_PINS, '', 1).ok, false)
})

// ---------- 容錯 ----------
test('normalize：壞資料、重複 id、不合法的時間都容錯', () => {
  assert.deepEqual(normalizePins(undefined), { pins: [], unpinned: [], rev: 0 })
  assert.deepEqual(normalizePins('壞掉'), { pins: [], unpinned: [], rev: 0 })
  assert.deepEqual(normalizePins([]), { pins: [], unpinned: [], rev: 0 })
  const s = normalizePins({
    pins: [{ id: a('x'), at: 100 }, { id: a('x'), at: 300 }, { id: a('y'), at: 'x' }, { id: a('z'), at: -5 }, { id: a('w'), at: NaN }, { id: '', at: 1 }, null, 7, { at: 1 }, { id: a('ok'), at: 50.9 }],
    unpinned: 'not an array',
    rev: -3,
  })
  assert.deepEqual(s.pins, [{ id: a('ok'), at: 50 }, { id: a('x'), at: 300 }], '重複留較新的、壞的丟掉、小數捨去')
  assert.equal(s.rev, 0)
  assert.equal(normalizePins({ pins: [], rev: 2.5 }).rev, 0)
  assert.deepEqual(normalizePins(s), s, '再整理一次不變（冪等）')
})
test('normalize：取消紀錄只留最近 200 筆', () => {
  const unpinned = Array.from({ length: 250 }, (_, i) => ({ id: fid('N', String(i)), at: 1000 + i }))
  const s = normalizePins({ pins: [], unpinned, rev: 1 })
  assert.equal(s.unpinned.length, 200)
  assert.equal(s.unpinned[0].id, fid('N', '249'))
})

// ---------- 手機本機設定 ----------
test('手機 mobilePrefs：chatPins 讀回來會整理（壞的、舊格式的丟掉），舊存檔沒有就是空的', () => {
  assert.deepEqual(normalizePrefs({}).chatPins, EMPTY_PINS)
  assert.deepEqual(normalizePrefs({ chatPins: { pins: [{ id: a('x'), at: 10 }, { id: 'bad', at: 'q' }, { id: 'A/舊名字', at: 20 }] } }).chatPins.pins, [{ id: a('x'), at: 10 }])
})

// ---------- 長按 ----------
function fakeTimers() {
  let t = 0
  let seq = 0
  const jobs = new Map()
  return {
    setTimer: (f, ms) => { jobs.set(++seq, { f, at: t + ms }); return seq },
    clearTimer: id => jobs.delete(id),
    now: () => t,
    advance(ms) { t += ms; for (const [k, j] of [...jobs]) if (j.at <= t) { jobs.delete(k); j.f() } },
  }
}
test('長按：按滿半秒才叫選單；手指移太遠、提早放開都不叫', () => {
  const clk = fakeTimers()
  const hits = []
  const p = createRowPress({ ...clk, onLong: id => hits.push(id) })
  p.down('A/x', { pointerType: 'touch', clientX: 10, clientY: 10 }); clk.advance(300); p.up(); clk.advance(500)
  assert.deepEqual(hits, [])
  p.down('A/x', { pointerType: 'touch', clientX: 10, clientY: 10 }); clk.advance(200); p.move({ clientX: 10, clientY: 60 }); clk.advance(500)
  assert.deepEqual(hits, [], '要捲動了就不算長按')
  p.down('A/x', { pointerType: 'touch', clientX: 10, clientY: 10 }); p.move({ clientX: 13, clientY: 12 }); clk.advance(500)
  assert.deepEqual(hits, ['A/x'])
})
test('長按：滑鼠不算；觸發後那一下 click 要吞掉；系統的 contextmenu 不會重複開', () => {
  const clk = fakeTimers()
  const hits = []
  const p = createRowPress({ ...clk, onLong: id => hits.push(id) })
  p.down('A/x', { pointerType: 'mouse' }); clk.advance(900)
  assert.deepEqual(hits, [])
  assert.equal(p.swallowClick(), false)
  p.down('A/x', { pointerType: 'touch' }); clk.advance(500)
  assert.deepEqual(hits, ['A/x'])
  p.menu('A/x')
  assert.equal(hits.length, 1, '同一次長按只開一次')
  assert.equal(p.swallowClick(), false, '手指還沒放開，沒有 click 要吞')
  clk.advance(3000); p.up()
  assert.equal(p.swallowClick(), true, '按很久才放開，放開後的 click 還是吞掉')
  clk.advance(1000)
  assert.equal(p.swallowClick(), false, '過了就恢復正常點擊')
  p.menu('B/y')
  assert.deepEqual(hits, ['A/x', 'B/y'], '系統直接送 contextmenu 也能開')
})
test('長按：v-bind 用的事件組含 pointer 與 contextmenu，contextmenu 會擋掉系統選單', () => {
  const clk = fakeTimers()
  const hits = []
  const b = rowPressBind(createRowPress({ ...clk, onLong: id => hits.push(id) }), 'room:g1')
  for (const k of ['onPointerdown', 'onPointermove', 'onPointerup', 'onPointercancel', 'onPointerleave', 'onContextmenu', 'onClickCapture']) assert.equal(typeof b[k], 'function', k)
  let prevented = false
  b.onContextmenu({ preventDefault: () => { prevented = true } })
  assert.equal(prevented, true)
  assert.deepEqual(hits, ['room:g1'])
})

// ---------- 接線（讀檔檢查）----------
test('接線：電腦版對話名單依釘選排序、右鍵一對一與群組都有選單、存進 asn-me.json 的 chatPins', () => {
  const js = jsSource('ui/pages/list/list.js')
  assert.match(js, /normalizePins\(savedMe\.chatPins\)/)
  assert.match(js, /chatPins: chatPins\.value/, '存進 asn-me.json')
  assert.match(js, /const pinnedExtra = computed/, '沒有近期往來的釘選照樣列出')
  assert.match(js, /sortPinned\(\[\.\.\.chatRows\.value, \.\.\.pinnedExtra\.value\], chatPins\.value\)/)
  assert.match(js, /pinnedTargets\(chatPins\.value/, '釘選對得到的對話（含群組）從夥伴與群組清單補')
  assert.doesNotMatch(js, /unpinChat\(chatPins/, '找不到的對話不動釘選紀錄')
  assert.match(js, /groupMenuItems\(\{ room: true, guest: roomMenu\.value\?\.guest === true \}\)/, '群組那三項')
  assert.doesNotMatch(js, /renamedPinId|renamedChatId/, '改名不換鍵，釘選不用跟著搬')
})
test('接線：徽章三種外觀都有樣式，徽章元件兩個頁面都註冊', () => {
  assert.match(styleCss(), /\.pin-dot\{[^}]*background:var\(--frame\)/, '#1729：釘選徽章就是狀態燈，顏色照狀態，不再是固定的藍色')
  assert.doesNotMatch(styleCss(), /#2f7fe0/, '藍色圖釘圈拿掉了')
  assert.match(styleCss(), /\.pin-dot\.st-online\{--frame:var\(--online\)\} \.pin-dot\.st-busy\{--frame:var\(--busy\)\} \.pin-dot\.st-away\{--frame:var\(--away\)\} \.pin-dot\.st-offline/, '在線綠、忙碌紅、離線灰')
  assert.match(styleCss(), /\.avb\.pinned \.dp::before,\.room-av-wrap:has\(\.pin-dot\) \.dp::before\{display:none\}/, '現代、line 外觀釘選時原本的狀態點不畫，由圖釘接手')
  assert.match(skinCss('modern'), /data-skin="modern"\] \.avb-v~\.pin-dot/)
  assert.match(skinCss('line'), /data-skin="line"\] \.avb-v~\.pin-dot/)
  assert.match(jsSource('ui/pages/list/list.js'), /app\.component\('pin-dot', PinDot\)/)
  assert.match(read('ui/lib/avatar/avatar-badge.mjs'), /<pin-dot v-if="pinned" :status="status">/)
})
