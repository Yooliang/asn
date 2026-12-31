import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createNoticeDStore, readEntries, D_KEEP_MS, D_MAX, D_KEY } from '../../ui/lib/notice/notice-d-store.mjs'
import { buildLocalNotices, notifiedRows, AsnNoticeList, NOTIFY_ENDED } from '../../ui/lib/notice/notice-local.mjs'
import { createNotify, registerSink } from '../../ui/lib/notice/notify.mjs'
import { createTellHost } from '../../ui/lib/chat/chatpane/pane-bar.mjs'
import { MESSAGES } from '../../ui/lib/notice/message-table.mjs'
import { mountComponent } from '../helpers/render.mjs'

const memory = () => {
  const m = new Map()
  return { getItem: k => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: k => m.delete(k), m }
}
const entry = (over = {}) => ({ dkey: 'k|p1|字', key: 'k', text: '字', level: 'info', priority: 60, friendId: 'p1', at: 1_000_000, ...over })
const quiet = { log: () => {} }

test('#4362 通知分頁寫入：同鍵同夥伴同字只留一則、次數累加、時間更新', () => {
  const s = memory(), st = createNoticeDStore({ storage: s, now: () => 1_000_100, ...quiet })
  st.sink.write(entry()); st.sink.write(entry({ at: 1_000_050 })); st.sink.write(entry({ dkey: 'k|p1|別的字', text: '別的字' }))
  assert.equal(st.st.list.length, 2)
  const a = st.st.list.find(e => e.dkey === 'k|p1|字')
  assert.deepEqual([a.count, a.at, a.ended], [2, 1_000_050, false])
})

test('#4362 通知分頁：來源撤回標已結束，同一則再出現就恢復進行中', () => {
  const st = createNoticeDStore({ storage: memory(), now: () => 1_000_100, ...quiet })
  st.sink.write(entry()); st.sink.end('k|p1|字')
  assert.equal(st.st.list[0].ended, true)
  st.sink.write(entry({ at: 1_000_090 }))
  assert.equal(st.st.list[0].ended, false)
})

test('#4362 通知分頁保留 24 小時、最多 200 則，讀回來也照這個修剪', () => {
  const now = 10 * D_KEEP_MS, s = memory()
  const st = createNoticeDStore({ storage: s, now: () => now, ...quiet })
  st.sink.write(entry({ dkey: 'old', at: now - D_KEEP_MS - 1 }))
  assert.equal(st.st.list.length, 0, '超過 24 小時不留')
  for (let i = 0; i < D_MAX + 5; i++) st.sink.write(entry({ dkey: 'd' + i, at: now - i }))
  assert.equal(st.st.list.length, D_MAX)
  assert.equal(st.st.list[0].dkey, 'd0', '留下最新的')
  const back = readEntries(s, now)
  assert.equal(back.length, D_MAX)
  assert.equal(readEntries(s, now + D_KEEP_MS + 10).length, 0, '過了期限讀回來就沒了')
})

test('#4362 通知分頁：存的資料壞掉、格式不對的一則都不丟錯，不寫入', () => {
  const s = memory(); s.setItem(D_KEY, '{壞掉')
  assert.deepEqual(readEntries(s, 1), [])
  s.setItem(D_KEY, JSON.stringify([{ dkey: 5 }, entry()]))
  assert.equal(readEntries(s, 1_000_100).length, 1)
  const logs = [], st = createNoticeDStore({ storage: memory(), log: (...a) => logs.push(a.join(' ')) })
  st.sink.write({ text: 1 })
  assert.equal(st.st.list.length, 0)
  assert.equal(logs.length, 1)
})

test('#4362 通知分頁顯示：新的在前，帶時間、次數與已結束，不給「關掉」鈕', () => {
  const rows = notifiedRows([entry({ dkey: 'a', at: 1_000_000, count: 1 }), entry({ dkey: 'b', text: '新的', at: 2_000_000, count: 3, ended: true })], 2_000_000)
  assert.deepEqual(rows.map(r => r.title), ['新的', '字'])
  assert.match(rows[0].note, /共 3 次/)
  assert.ok(rows[0].note.includes(NOTIFY_ENDED))
  assert.equal(rows[0].dismissible, false)
  assert.equal(rows[1].note.includes(NOTIFY_ENDED), false)
})

test('#4362 通知分頁顯示：排在本機要你動手的通知後面，一起交給同一個清單元件', async () => {
  const rows = buildLocalNotices({ keyless: { removable: ['甲'], config: [] }, notified: [entry({ at: 5 })], now: 5 })
  assert.deepEqual(rows.map(r => r.kind), ['keyless', 'notify'])
  const m = mountComponent(AsnNoticeList, { rows })
  try {
    const items = m.findAll('li.ln-row')
    assert.equal(items.length, 2)
    assert.match(items[1].textContent, /字/)
    assert.equal(items[1].querySelectorAll('button').length, 0, '一則一般通知沒有按鈕')
    assert.ok(items[0].querySelectorAll('button').length > 0, '要你動手的那則照舊有按鈕')
  } finally { m.unmount() }
})

test('#4362 兩個視窗各自安裝：寫前先重讀，後寫的不蓋掉先寫的；別的視窗寫了，聽到儲存事件就重讀', () => {
  const s = memory(), hooks = []
  const watchStorage = h => { hooks.push(h); return () => {} }
  const a = createNoticeDStore({ storage: s, now: () => 1_000_100, watchStorage, ...quiet })
  const b = createNoticeDStore({ storage: s, now: () => 1_000_100, watchStorage, ...quiet })
  a.sink.write(entry({ dkey: 'a', text: 'A 寫的' }))
  b.sink.write(entry({ dkey: 'b', text: 'B 寫的' }))
  assert.deepEqual(readEntries(s, 1_000_100).map(e => e.dkey).sort(), ['a', 'b'], '兩視窗各寫一則，都在')
  assert.equal(a.st.list.length, 1, '沒收到事件前 A 的畫面還是舊的')
  for (const h of hooks) h()
  assert.deepEqual(a.st.list.map(e => e.dkey).sort(), ['a', 'b'], '收到儲存事件 A 重讀')
  b.sink.write(entry({ dkey: 'a', text: 'A 寫的' }))
  assert.equal(readEntries(s, 1_000_100).find(e => e.dkey === 'a').count, 2, '同一則在另一個視窗再寫，次數接著累加')
})

test('#4363 對話視窗也裝 D 出口：chat.js 在建立畫面前安裝，視窗裡的通知才進得了通知分頁', async () => {
  const fs = await import('node:fs')
  const src = fs.readFileSync(new URL('../../ui/pages/chat/chat.js', import.meta.url), 'utf8')
  assert.match(src, /^installNoticeD\(\{ reactive \}\)$/m)
  assert.ok(src.indexOf('installNoticeD({ reactive })') < src.indexOf('createApp({'), '要在建立畫面之前')
})

test('#4363 end() 開頭先重讀：別的視窗剛寫的那則，這邊標已結束也不會把它丟掉', () => {
  const s = memory(), hooks = []
  const watchStorage = h => { hooks.push(h); return () => {} }
  const a = createNoticeDStore({ storage: s, now: () => 1_000_100, watchStorage, ...quiet })
  const b = createNoticeDStore({ storage: s, now: () => 1_000_100, watchStorage, ...quiet })
  b.sink.write(entry({ dkey: 'b', text: 'B 寫的' }))
  assert.equal(a.st.list.length, 0, 'A 還沒重讀')
  a.sink.end('b')
  assert.equal(readEntries(s, 1_000_100).find(e => e.dkey === 'b').ended, true, 'A 標已結束時先重讀，才找得到 B 寫的那則')
})

test('#4363 聽儲存事件只認自己的鍵：別的鍵不重讀，自己的鍵與整個清掉（鍵為空）才重讀', () => {
  const s = memory(), handlers = []
  const real = { add: globalThis.addEventListener, remove: globalThis.removeEventListener }
  globalThis.addEventListener = (n, h) => { if (n === 'storage') handlers.push(h) }
  globalThis.removeEventListener = () => {}
  try {
    const a = createNoticeDStore({ storage: s, now: () => 1_000_100, ...quiet })
    s.setItem(D_KEY, JSON.stringify([entry({ dkey: 'x' })]))
    assert.equal(handlers.length, 1)
    handlers[0]({ key: 'asnOtherKey' })
    assert.equal(a.st.list.length, 0, '別的鍵變了不重讀')
    handlers[0]({ key: D_KEY })
    assert.equal(a.st.list.length, 1, '自己的鍵變了就重讀')
    s.removeItem(D_KEY)
    handlers[0]({ key: null })
    assert.equal(a.st.list.length, 0, '整個清掉（鍵為空）也重讀')
  } finally { globalThis.addEventListener = real.add; globalThis.removeEventListener = real.remove }
})

test('#4362 名單頁接上：安裝 D 出口，並把寫進來的通知和名單交給 buildLocalNotices', async () => {
  const fs = await import('node:fs')
  for (const f of ['../../ui/pages/list/core-roster.mjs']) {
    const src = fs.readFileSync(new URL(f, import.meta.url), 'utf8')
    assert.match(src, /installNoticeD\(\{ reactive \}\)/, f)
    assert.match(src, /buildLocalNotices\(\{[^\n]*notified: \w*[nN]oticeD\.st\.list, friends: friends\.value \}\)/, f)
  }
  const rows = buildLocalNotices({ launch: null, unnumberedList: [], notified: [entry({ at: 5 })], now: 5 })
  assert.deepEqual(rows.map(r => r.kind), ['notify'])
})

test('#4362 端到端：notify 一則真的表上的資訊以上訊息，進通知分頁，再叫一次累加，撤回標已結束', () => {
  const table = [{ ...MESSAGES[0], key: 'x', place: ['C', 'A'], level: 'warn', priority: 60, text: '{peer} 好了', slots: { peer: '夥伴名' }, action: '看' }]
  const st = createNoticeDStore({ storage: memory(), now: () => 1_000_000, ...quiet })
  const n = createNotify({ table, sinks: { D: st.sink }, now: () => 1_000_000, log: () => {} })
  n.notify('x', { peer: '小文' }, { friendId: 'p1' }); n.notify('x', { peer: '小文' }, { friendId: 'p1' })
  assert.deepEqual(st.st.list.map(e => [e.text, e.count, e.ended]), [['小文 好了', 2, false]])
  n.withdraw('x', { friendId: 'p1' })
  assert.equal(st.st.list[0].ended, true)
  const low = createNotify({ table: [{ ...table[0], level: 'plain', priority: 20 }], sinks: { D: st.sink }, log: () => {} })
  low.notify('x', { peer: '小武' })
  assert.equal(st.st.list.length, 1, '一般 20 沒到門檻，不寫')
})

test('#4366 撤回同組任一鍵：通知分頁裡同組的失敗那則一併標已結束，別組與別位夥伴不動', () => {
  const st = createNoticeDStore({ storage: memory(), now: () => 1_000_000, ...quiet })
  const n = createNotify({ sinks: { D: st.sink }, now: () => 1_000_000, log: () => {} })
  n.notify('save_failed', { text: '存不進去' }, { friendId: 'p1' })
  n.notify('save_failed', { text: '存不進去' }, { friendId: 'p2' })
  n.notify('archive_failed', { text: '封存沒成功' }, { friendId: 'p1' })
  assert.equal(st.st.list.length, 3)
  assert.ok(st.st.list.every(e => e.ended === false))
  n.withdraw('save_done', { friendId: 'p1' })
  const byKeyFriend = Object.fromEntries(st.st.list.map(e => [e.key + '/' + e.friendId, e.ended]))
  assert.deepEqual(byKeyFriend, { 'save_failed/p1': true, 'save_failed/p2': false, 'archive_failed/p1': false })
})

test('#4366 對話底部撤回只結束目前夥伴同組那則：untell 補上目前夥伴，不掃到別位夥伴', () => {
  const st = createNoticeDStore({ storage: memory(), now: () => 1_000_000, ...quiet })
  const off = registerSink('D', st.sink)
  let current = 'p1'
  const host = createTellHost({ record: () => {}, usageOn: () => true, fid: () => current })
  try {
    host.tell('save_failed', { text: '存不進去' })
    current = 'p2'
    host.tell('save_failed', { text: '存不進去' })
    host.tell('op_failed', { text: '操作失敗' })
    assert.equal(st.st.list.length, 3)
    current = 'p1'
    host.untell('save_done')
    const byKeyFriend = Object.fromEntries(st.st.list.map(e => [e.key + '/' + e.friendId, e.ended]))
    assert.deepEqual(byKeyFriend, { 'save_failed/p1': true, 'save_failed/p2': false, 'op_failed/p2': false })
  } finally { host.bar.dispose(); off() }
})

test('#7974 失敗通知寫得出是哪位夥伴、可以點過去；字裡有名字的不重複；不在名單上或跟對話無關的照舊', () => {
  const friends = [{ id: 'p1', nick: '小甲' }, { id: 'g1', nick: '週會' }]
  const list = [entry({ dkey: 'a', at: 5, text: '這個檔案是空的。' }), entry({ dkey: 'b', at: 4, text: '小甲：沒有成功' }), entry({ dkey: 'b2', at: 3.5, key: 'chat_note_event', text: '改名前：沒有成功' }), entry({ dkey: 'b3', at: 3.4, key: 'op_failed', text: '更早的名字：沒有成功：找不到原本的對話紀錄', friendId: 'p1' }), entry({ dkey: 'c', at: 3, friendId: 'g1', text: '照片沒有傳出去。' }), entry({ dkey: 'd', at: 2, friendId: 'gone', text: '存不進去' }), entry({ dkey: 'e', at: 1, friendId: '', text: '沒有網路' })]
  const rows = buildLocalNotices({ notified: list, friends, now: 5 })
  assert.deepEqual(rows.map(r => [r.title, r.text, r.friendId ?? '', r.actions.map(a => [a.id, a.label])]), [
    ['小甲：這個檔案是空的。', '小甲：這個檔案是空的。', 'p1', [['open', '前往']]],
    ['小甲：沒有成功', '小甲：沒有成功', 'p1', [['open', '前往']]],
    ['改名前：沒有成功', '改名前：沒有成功', 'p1', [['open', '前往']]],
    ['更早的名字：沒有成功：找不到原本的對話紀錄', '更早的名字：沒有成功：找不到原本的對話紀錄', 'p1', [['open', '前往']]],
    ['週會：照片沒有傳出去。', '週會：照片沒有傳出去。', 'g1', [['open', '前往']]],
    ['存不進去', '存不進去', '', []],
    ['沒有網路', '沒有網路', '', []],
  ])
})
