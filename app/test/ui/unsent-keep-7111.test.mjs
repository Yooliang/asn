import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { fid, startFakeRelay } from '../fake-relay.mjs'
import { httpTransport, memStore } from '../helpers.mjs'
import { AsnCore, MAX_BODY } from '../../ui/lib/core/core.mjs'
import { UNSENT_TEXT, createPostText, createUnsent } from '../../ui/lib/chat/unsent.mjs'
import { SERVER_BUSY_TEXT } from '../../ui/lib/notice/plain-errors.mjs'
import { createGroupApi } from '../../ui/lib/rooms/groups.mjs'
import { createRoomHub } from '../../ui/lib/rooms/room-hub.mjs'
import { assertNoEl } from '../helpers/render.mjs'
import { backend, mountPane, settle, P } from '../helpers/saved-loc-pane.mjs'

const { useFollowLatest } = await import('../../ui/lib/chat/follow-latest.mjs')
const ROOM = { id: 'g1', name: '財務小組', last_seq: 1, is_host: true, external: false, mine: [{ member: '~u:u1', unread: 0 }], members: [
  { key: '~u:u1', label: '測試者', member_kind: 'human', mine: true }, { key: 'x:r1', label: '阿明', member_kind: 'human' }] }
const FIRST = { seq: 1, from: 'x:r1', relation: 'other', from_kind: 'human', from_label: '阿明', body: '幫我查報表', at: '2026-10-23T10:00:00Z' }
const CARD = { id: 'c1', kind: 'delete', kind_label: '刪除', status: 'pending', is_host: true, summary: '刪掉舊檔', requester_label: '小明', expires_at: '2099-01-01T00:00:00Z' }
const src = f => fs.readFileSync(new URL(`../../${f}`, import.meta.url), 'utf8')

function roomWorld() {
  const w = { fail: '', posts: [], msgs: [FIRST], decide: '', hold: null, noCards: false, dropped: false }
  const invoke = async (cmd, args) => {
    if (cmd === 'relay_rooms') return { rooms: [JSON.parse(JSON.stringify(ROOM))] }
    if (cmd === 'relay_room_read' && w.slowRead) await w.slowRead
    if (cmd === 'relay_room_read') return { messages: w.msgs.filter(m => m.seq > args.since), last_seq: w.msgs.length }
    if (args?.action === 'group_confirm_list' && w.noCards) throw new Error('relay_group 連線失敗')
    if (args?.action === 'group_confirm_list') return { confirms: [CARD] }
    if (args?.action === 'group_confirm_decide') { if (w.decide) throw new Error(w.decide); return {} }
    if (cmd !== 'relay_room_post') return {}
    w.posts.push(args.body)
    if (w.hold) await w.hold
    if (w.fail) throw new Error(w.fail)
    const had = w.msgs.find(m => m.key === args.body.client_id)
    if (had) return { seq: had.seq }
    w.msgs.push({ key: args.body.client_id, seq: w.msgs.length + 1, from: '~u:u1', relation: 'mine', from_kind: 'human', from_label: '測試者', body: args.body.body, at: '2026-10-23T10:01:00Z' })
    if (w.dropped) throw new Error('relay_room_post 連線失敗')
    return { seq: w.msgs.length }
  }
  w.hub = createRoomHub({ invoke, groupApi: createGroupApi(invoke), selfNode: 'T', windowName: '我的電腦' })
  return w
}

async function relayEvents(m, on) {
  const events = m.emitted()
  m.clearEmitted()
  for (const [name, ...args] of events) on[name]?.(...args)
  await settle(m)
}

async function pane(id, out, view) {
  const redraw = () => { P.log = [...view(), ...out.rows(id, view())] }
  const m = await mountPane(backend(), [], { log: view(), extra: () => ({
    friend: { id, nick: '財務小組', room: id.startsWith('room:'), status: 'idle' }, me: { nick: '測試者' },
  }) })
  const click = async el => {
    await m.trigger(el, 'click')
    await relayEvents(m, { send: (text, opts) => out.send(id, text, opts), unsent: (n, key) => out.act(id, n, key) })
  }
  const box = () => m.find('.compose textarea, .compose-row textarea')
  return { m, redraw,
    type: async t => { box().value = t; await m.trigger(box(), 'input'); await settle(m) },
    press: () => click(m.findAll('.compose-row button').find(x => x.textContent.trim() === '傳送')),
    draft: () => box().value,
    rows: () => m.findAll('.unsent').map(r => ({ text: r.querySelector('.m-body').textContent, note: r.querySelector('.att-meta')?.textContent ?? '', acts: [...r.querySelectorAll('[data-act]')].map(b => b.textContent) })),
    act: key => click(m.find(`.unsent [data-act="${key}"]`)),
  }
}

async function roomPane() {
  const w = roomWorld()
  await w.hub.open('g1')
  let p = null
  const out = createUnsent({ post: createPostText({ hub: w.hub, getCore: () => null }), changed: () => p.redraw() })
  p = await pane('room:g1', out, () => w.hub.view('g1'))
  return { w, p, out }
}

test('#7111 群組送不出去：那一則連同原因留在對話尾端；重送成功就變成正常的一則', async () => {
  const { w, p } = await roomPane()
  try {
    for (const [fail, why] of [['relay_room_post HTTP 429 rate_limited', /發言太頻繁/], ['操作太頻繁，請稍後再試', /發言太頻繁/], ['relay_room_post HTTP 500 internal', /暫時無法使用/], ['relay_room_post 連線失敗', /檢查網路/]]) {
      w.fail = fail
      await p.type('明天十點開會')
      await p.press()
      const row = p.rows().at(-1)
      assert.equal(row.text, '明天十點開會')
      assert.match(row.note, /^訊息沒有送到：.+/, fail)
      assert.match(row.note, why)
      assert.deepEqual(row.acts, ['重送', '修改', '刪除'])
      await p.act('remove')
      assert.equal(p.rows().length, 0)
    }
    w.fail = 'relay_room_post 連線失敗'
    await p.type('明天十點開會')
    await p.press()
    w.fail = 'relay_room_post HTTP 429 rate_limited'
    await p.act('retry')
    assert.equal(p.rows().length, 1, '再失敗還是同一則，不會多一則')
    assert.match(p.rows()[0].note, /發言太頻繁/, '寫最近一次的原因')
    w.fail = ''
    await p.act('retry')
    assert.equal(p.rows().length, 0)
    assert.equal(w.msgs.at(-1).body, '明天十點開會')
    assert.ok(!p.m.container.textContent.includes('沒有送到'), '送成功不留舊提示')
  } finally { p.m.unmount() }
})

test('#7111 傳送中不能再按一次，也不能刪掉；重送帶著原本回覆的是哪一則', async () => {
  const { w, p, out } = await roomPane()
  try {
    w.fail = 'relay_room_post 連線失敗'
    await out.send('room:g1', '收到', { replySeq: 1 })
    await settle(p.m)
    w.fail = ''
    let go
    w.hold = new Promise(ok => { go = ok })
    await p.act('retry')
    assert.equal(p.rows()[0].note, UNSENT_TEXT.busy)
    const [{ n }] = out.rows('room:g1')
    void out.act('room:g1', n, 'retry')
    void out.act('room:g1', n, 'remove')
    await settle(p.m)
    assert.equal(p.rows().length, 1)
    go()
    await settle(p.m)
    assert.equal(p.rows().length, 0)
    assert.equal(w.posts.length, 2)
    assert.equal(w.posts[1].reply_to, 1)
  } finally { p.m.unmount() }
})

test('#7111 太長：群組說原因、整段都在；按「修改」放回輸入框，已經打的新字不會被蓋掉', async () => {
  const { w, p } = await roomPane()
  try {
    const long = '長'.repeat(MAX_BODY + 1)
    await p.type(long)
    await p.press()
    assert.equal(w.posts.length, 0)
    assert.equal(p.rows()[0].text, long)
    assert.match(p.rows()[0].note, /太長/)
    await p.type('新打的字')
    await p.act('edit')
    assert.equal(p.rows().length, 0)
    assert.equal(p.draft(), `${long}\n新打的字`)
  } finally { p.m.unmount() }
})

test('#7111 一對一：斷網與太長都留下原文和原因，不另外多一行；重送成功照常', async () => {
  const relay = await startFakeRelay({ node: 'T', members: [{ id: 'T', agents: [{ name: 'T-ASN', status: 'idle' }] }, { id: 'W', agents: [{ name: 'W-政策', status: 'idle' }] }] })
  const base = httpTransport(relay.url, 'T-ASN')
  let off = '連線失敗'
  const ids = []
  const core = new AsnCore({ transport: { ...base, send: p => (ids.push(p.client_id), off ? Promise.reject(new Error(`relay_send ${off}`)) : base.send(p)) }, store: memStore(), selfNode: 'T', windowName: 'T-ASN', isChatVisible: async () => false, pollMs: 60_000, rosterMs: 60_000 })
  await core.start()
  const id = fid('W', 'W-政策')
  let p = null
  const out = createUnsent({ post: createPostText({ hub: null, getCore: () => core }), changed: () => p.redraw() })
  p = await pane(id, out, () => core.viewOf(id))
  try {
    await p.type('報表好了嗎')
    await p.press()
    assert.deepEqual(p.rows().map(r => r.text), ['報表好了嗎'])
    assert.match(p.rows()[0].note, /^訊息沒有送到：.+/)
    assertNoEl(p.m, '.msgs .sys', '原因寫在那一則底下，不再多一行')
    off = 'HTTP 500 internal'
    await p.act('retry')
    assert.equal(p.rows()[0].note, `訊息沒有送到：${SERVER_BUSY_TEXT}`)
    off = ''
    await p.act('retry')
    assert.equal(p.rows().length, 0)
    assert.equal(core.viewOf(id).at(-1).text, '報表好了嗎')
    assert.match(ids[0], /^[0-9a-f-]{36}$/)
    assert.deepEqual(ids, [ids[0], ids[0], ids[0]], '同一則重送用同一個編號，其實已經寄到的話對方不會收到兩份')
    await p.type('報表好了嗎')
    await p.press()
    assert.notEqual(ids.at(-1), ids[0], '另外再打一次是新的一則')
    await p.type('長'.repeat(MAX_BODY + 1))
    await p.press()
    assert.match(p.rows()[0].note, /^訊息沒有送到：.*20000 字/)
  } finally { p.m.unmount(); core.stop?.(); await relay.close() }
})

test('#7111 主持人按同意沒有成功：卡片留著、說原因、可以再按；成功就清掉', async () => {
  const w = roomWorld()
  w.decide = 'relay_group 連線失敗'
  await w.hub.open('g1')
  const m = await mountPane(backend(), [], { log: w.hub.view('g1'), extra: () => ({ friend: { id: 'room:g1', nick: '財務小組', room: true, status: 'idle' }, roomCards: w.hub.st.cards.g1 }) })
  const decide = async () => {
    await m.trigger(agree(), 'click')
    await relayEvents(m, { 'group-decide': async (id, ok) => { await w.hub.decide('g1', id, ok); P.roomCards = w.hub.st.cards.g1 } })
  }
  const agree = () => m.findAll('.gc-act button').find(b => b.textContent.trim() === '同意')
  try {
    assertNoEl(m, '.gc-card .asn-status')
    w.noCards = true
    await decide()
    assert.ok(m.find('.gc-card .asn-status.k-fail'), '卡片也讀不到時，原因照樣要說')
    w.noCards = false
    await decide()
    assert.ok(m.find('.gc-card .asn-status.k-fail').textContent.trim(), '要有一句原因')
    assert.equal(agree().disabled, false)
    w.decide = ''
    await decide()
    assertNoEl(m, '.gc-card .asn-status')
  } finally { m.unmount() }
})

test('#7111 讀不到訊息時，沒送出去的那一則不會把「讀不到」蓋掉', async () => {
  const m = await mountPane(backend(), [], { log: [{ k: 'unsent', id: 'unsent-1', n: 1, text: '在嗎', why: '訊息沒有送到：連不上', busy: false, t: 1 }], extra: () => ({ friend: { id: 'room:g1', nick: '財務小組', room: true, status: 'idle' }, me: { nick: '測試者' }, roomUnread: '群組暫時讀不到，請稍後再試。' }) })
  try { assert.ok(m.find('.asn-status.k-unreadable')) } finally { m.unmount() }
})

test('#7111 往上看舊訊息時送出失敗：捲到最底，看得到那一則', async () => {
  const el = { clientHeight: 300, scrollHeight: 1000, scrollTop: 700, querySelector: () => null, querySelectorAll: () => [], getBoundingClientRect: () => ({ top: 0 }) }
  const follow = useFollowLatest({ value: el })
  follow.noteScroll()
  el.scrollTop = 100
  follow.noteScroll()
  const old = [{ k: 'them', id: 'a', t: 1, text: '舊' }]
  follow.onLog([...old, { k: 'unsent', id: 'unsent-1', n: 1, text: '在嗎', t: 2 }], old, false)
  await new Promise(r => setTimeout(r, 5))
  assert.equal(el.scrollTop, 1000)
})

test('#7111 三個外殼都接上：合併分頁、分開視窗、LINE 對話頁', () => {
  const open = src('ui/pages/list/chat-open.mjs')
  assert.match(src('ui/pages/list/list.html'), /@unsent="\(n, key\) => actUnsent\(t\.id, n, key\)"/)
  assert.match(open, /c\.op === 'unsent'\) await unsent\.act\(c\.id, c\.n, c\.key\)/)
  assert.match(src('ui/pages/chat/chat.html'), /@unsent="actUnsent"/)
  assert.match(src('ui/pages/chat/chat.js'), /actUnsent: \(n, key\) => emit\('asn:cmd', \{ op: 'unsent', id, n, key \}\)/)
  assert.match(src('ui/pages/list/core-roster.mjs'), /logs\[id\] = \[\.\.\.l, \.\.\.left\]/)
  assert.match(src('ui/lib/liff/liff-app.mjs'), /@unsent="\(n, key\) => app\.actUnsent\(n, key\)"/)
  assert.match(src('ui/lib/liff/liff-app.mjs'), /return \{ state, flow, hub,[^}]*\bactUnsent\b/)
})

const gate = () => { let open; return [new Promise(ok => { open = ok }), () => open()] }

test('#7111 群組按下傳送就看得到那一則，寫傳送中、沒有按鈕；送到了換成正常的一則，只有一則', async () => {
  const { w, p } = await roomPane()
  const said = () => p.m.findAll('.msgs .m-body').filter(e => e.textContent.trim() === '明天十點開會').length
  try {
    const [hold, open] = gate()
    w.hold = hold
    await p.type('明天十點開會')
    await p.press()
    assert.deepEqual(p.rows(), [{ text: '明天十點開會', note: UNSENT_TEXT.busy, acts: [] }])
    await p.type('帶報表')
    await p.press()
    assert.deepEqual(p.rows().map(r => r.text), ['明天十點開會', '帶報表'], '前一則還在送，下一則也馬上看得到')
    open()
    await settle(p.m)
    assert.deepEqual([p.rows().length, said()], [0, 1])
  } finally { p.m.unmount() }
})

test('#7111 群組：後台收下了、還在重讀的時候，別的重讀先把它帶回來，也只看得到一則', async () => {
  const { w, p, out } = await roomPane()
  try {
    const [hold, open] = gate()
    w.slowRead = hold
    const going = out.send('room:g1', '收到')
    await settle(p.m)
    assert.equal(w.msgs.length, 2)
    assert.equal(out.rows('room:g1', w.hub.view('g1')).length, 1, '還沒讀回來：看得到傳送中')
    assert.equal(out.rows('room:g1', [...w.hub.view('g1'), { k: 'me', seq: 2, text: '收到' }]).length, 0, '讀回來了：不重複')
    open()
    await going
    assert.equal(out.rows('room:g1').length, 0)
  } finally { p.m.unmount() }
  assert.match(src('ui/pages/list/core-roster.mjs'), /unsent\.rows\(id, wide\)/)
  assert.match(src('ui/lib/liff/liff-app.mjs'), /unsent\.rows\(roomChatId\(id\), hub\.view\(id\)\)/)
})

test('#7111 一對一：後台慢時按下去就看得到；收下的那一刻換成正常的一則，不會兩則', async () => {
  const relay = await startFakeRelay({ node: 'T', members: [{ id: 'T', agents: [{ name: 'T-ASN', status: 'idle' }] }, { id: 'W', agents: [{ name: 'W-政策', status: 'idle' }] }] })
  const base = httpTransport(relay.url, 'T-ASN')
  const [hold, open] = gate()
  let fail = ''
  const core = new AsnCore({ transport: { ...base, send: async q => { await hold; if (fail) throw new Error(fail); return base.send(q) } }, store: memStore(), selfNode: 'T', windowName: 'T-ASN', isChatVisible: async () => false, pollMs: 60_000, rosterMs: 60_000 })
  await core.start()
  const id = fid('W', 'W-政策')
  let p = null, most = 0
  const out = createUnsent({ post: createPostText({ hub: null, getCore: () => core }), changed: () => p.redraw() })
  const count = () => [...core.viewOf(id), ...out.rows(id, core.viewOf(id))].filter(m => m.text === '報表好了嗎').length
  core.on('log', () => { most = Math.max(most, count()) })
  p = await pane(id, out, () => core.viewOf(id))
  try {
    await p.type('報表好了嗎')
    await p.press()
    assert.deepEqual(p.rows(), [{ text: '報表好了嗎', note: UNSENT_TEXT.busy, acts: [] }])
    open()
    for (let i = 0; i < 40 && p.rows().length; i++) await new Promise(ok => setTimeout(ok, 10))
    await settle(p.m)
    assert.deepEqual([p.rows().length, count(), most], [0, 1, 1])
    fail = 'relay_send 連線失敗'
    await p.type('那我先走')
    await p.press()
    assert.deepEqual(p.rows()[0].acts, ['重送', '修改', '刪除'], '沒送到才出現按鈕')
    assert.match(p.rows()[0].note, /^訊息沒有送到：/)
  } finally { p.m.unmount(); core.stop?.(); await relay.close() }
})

test('#7111 群組：後台收下了、只是回應掉了，兩則都留著，各自重送，大家都只看到一則；隔多久都一樣', async t => {
  const { w, p, out } = await roomPane()
  try {
    t.mock.timers.enable({ apis: ['Date'], now: Date.now() })
    w.dropped = true
    await out.send('room:g1', '第一句')
    await out.send('room:g1', '第二句')
    w.dropped = false
    t.mock.timers.tick(11 * 60_000)
    for (const { n } of out.rows('room:g1')) await out.act('room:g1', n, 'retry')
    assert.deepEqual(w.msgs.slice(1).map(m => m.body), ['第一句', '第二句'])
    assert.equal(out.rows('room:g1').length, 0)
    await out.send('room:g1', '第一句')
    assert.equal(w.msgs.length, 4, '再打一次是新的一則')
  } finally { p.m.unmount() }
})
