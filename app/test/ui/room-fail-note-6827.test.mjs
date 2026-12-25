import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { createGroupApi } from '../../ui/lib/rooms/groups.mjs'
import { createRoomHub } from '../../ui/lib/rooms/room-hub.mjs'
import { assertNoEl } from '../helpers/render.mjs'
import { backend, mountPane, settle, P } from '../helpers/saved-loc-pane.mjs'

const ROOM = { id: 'g1', name: '財務小組', last_seq: 1, is_host: false, external: false, mine: [{ member: '~u:u1', unread: 0 }], members: [
  { key: '~u:u1', label: '牧陽', member_kind: 'human', mine: true }, { key: 'x:r1', label: '擁有者', member_kind: 'human' }] }
const MSG = { seq: 1, from: 'x:r1', relation: 'other', from_kind: 'human', from_label: '擁有者', body: '幫我查報表', at: '2026-10-23T10:00:00Z' }
const src = f => fs.readFileSync(new URL(`../../${f}`, import.meta.url), 'utf8')

function hubOf({ readFail = 0, postFail = false } = {}) {
  let reads = 0
  const invoke = async (cmd, args) => {
    if (cmd === 'relay_rooms') return { rooms: [JSON.parse(JSON.stringify(ROOM))] }
    if (cmd === 'relay_room_read') { reads += 1; if (reads <= readFail) throw new Error('relay_room_read HTTP 503 連不上'); return { messages: [MSG].filter(m => m.seq > args.since), last_seq: 1 } }
    if (cmd === 'relay_room_post') { if (postFail) throw new Error('relay_room_post 連線失敗'); return { seq: 2 } }
    return {}
  }
  return createRoomHub({ invoke, groupApi: createGroupApi(invoke), selfNode: 'T', windowName: '我的電腦' })
}

test('#6827 群組讀不到：樞紐記下那個群組讀不到的白話，下一次讀到就清掉', async () => {
  const hub = hubOf({ readFail: 1 })
  await hub.refresh()
  assert.equal(await hub.read('g1', { force: true }), false)
  assert.ok(hub.st.readErr.g1, '讀不到要記下原因')
  assert.equal(hub.st.readErr.g1, hub.st.note)
  assert.equal(await hub.read('g1', { force: true }), true)
  assert.equal('g1' in hub.st.readErr, false, '讀到了就不再說讀不到')
})

test('#6827 電腦與網頁發言失敗：訊息串尾端留一行，跟 LINE 對話頁同一個樞紐出口', async () => {
  const hub = hubOf({ postFail: true })
  await hub.open('g1')
  assert.equal(await hub.post('g1', '收到'), false)
  hub.noteFail('g1', 'send_lost', hub.st.note)
  const v = hub.view('g1')
  assert.equal(v.at(-1).k, 'sys', '尾端多一行')
  assert.match(v.at(-1).text, /沒有送到/)
  const open = src('ui/pages/list/chat-open.mjs')
  assert.match(open, /if \(!\(await hub\.post\(rid, text, \{ replySeq \}\)\)\) hub\.noteFail\(rid, 'send_lost', hub\.st\.note\)/, '電腦與網頁的發言送不出要叫樞紐留一行')
  assert.equal((open.match(/await roomSend\(/g) ?? []).length, 2, '分開視窗（asn:cmd send）與合併分頁（sendMsg）都走同一支')
  assert.doesNotMatch(open, /await hub\.post\(roomIdOf/, '不留沒走 roomSend 的發言')
  assert.match(open, /if \(isRoomChat\(id\) && r\?\.ok === false\) \{ hub\.noteFail\(roomIdOf\(id\), 'send_failed', r\.error\); pushLog\(id\) \}/, '附件送不出也留一行')
})

test('#6827 群組窗格讀不到又沒有訊息：原位說讀不到並給重試；有訊息或沒錯就不出', async () => {
  const m = await mountPane(backend(), [], { log: [], extra: () => ({ friend: { id: 'room:g1', nick: '財務小組', room: true, status: 'idle' }, roomUnread: '群組暫時讀不到，請稍後再試。' }) })
  try {
    const st = m.find('.conv-main > .asn-status.k-unreadable')
    assert.ok(st, '原位有讀不到的說明')
    assert.equal(st.querySelector('span').textContent, '群組暫時讀不到，請稍後再試。')
    await m.trigger(st.querySelector('.asn-status-retry'), 'click')
    await settle(m)
    assert.equal(m.emitted('room-retry').length, 1, '按重試要叫外殼重讀')
    P.log = [{ k: 'them', who: '擁有者', text: '幫我查報表', t: 1, id: 'a1' }]
    await settle(m)
    assertNoEl(m, '.asn-status.k-unreadable', '已經有訊息就不蓋掉')
    P.log = []; P.roomUnread = ''
    await settle(m)
    assertNoEl(m, '.asn-status.k-unreadable', '沒有讀不到就不出')
  } finally { m.unmount() }
})

test('#6827 兩個外殼都接上：合併分頁與分開視窗都把讀不到傳給窗格、重試都重讀那個群組', () => {
  const html = src('ui/pages/list/list.html')
  assert.match(html, /:room-unread="hub\.st\.readErr\[t\.id\.slice\(5\)\] \|\| ''" @room-retry="retryRoom\(t\.id\)"/)
  const chat = src('ui/pages/chat/chat.html')
  assert.match(chat, /:room-unread="roomUnread" @room-retry="roomRetry"/)
  const js = src('ui/pages/chat/chat.js')
  assert.match(js, /roomUnread\.value = typeof p\.unreadable === 'string' \? p\.unreadable : ''/)
  assert.match(js, /roomRetry: \(\) => emit\('asn:cmd', \{ op: 'room-retry', id \}\)/)
  assert.match(src('ui/pages/list/core-roster.mjs'), /unreadable: hub\.st\.readErr\[roomIdOf\(id\)\] \?\? ''/)
  const open = src('ui/pages/list/chat-open.mjs')
  assert.match(open, /c\.op === 'room-retry'\) \{ if \(isRoomChat\(c\.id\)\) await retryRoom\(c\.id\) \}/)
  assert.match(open, /export async function retryRoom\(id\) \{\n  await hub\.read\(roomIdOf\(id\), \{ force: true \}\)\n  pushLog\(id\)/)
})

test('#7760 沒傳出去的那一行留在當時的位置，之後的訊息排在它下面', () => {
  const hub = hubOf()
  const row = (seq, text) => ({ k: 'them', seq, text })
  hub.noteFail('g1', 'send_failed', '一')
  assert.equal(hub.view('g1').length, 1, '還沒有訊息時也看得到')
  hub.st.logs.g1 = [row(4, '早安')]
  hub.noteFail('g1', 'send_failed', '二')
  assert.match(hub.view('g1').at(-1).text, /二/)
  hub.st.logs.g1 = [row(4, '早安'), row(5, '收到'), row(6, '好')]
  const order = hub.view('g1').map(e => e.seq ?? (/一/.test(e.text) ? 'fail-1' : 'fail-2'))
  assert.deepEqual(order, ['fail-1', 4, 'fail-2', 5, 6])
})

test('#7760 還沒讀進來的群組：失敗那一行排在原本的最後一則後面，不會跑到最上面', async () => {
  const hub = hubOf({ readFail: 1 })
  await hub.refresh()
  const last = hub.raw('g1').last_seq
  assert.ok(last > 0)
  hub.noteFail('g1', 'send_failed', '一')
  hub.st.logs.g1 = [{ k: 'them', seq: last, text: '早安' }, { k: 'them', seq: last + 1, text: '好' }]
  assert.deepEqual(hub.view('g1').map(e => e.seq ?? 'fail'), [last, 'fail', last + 1])
})
