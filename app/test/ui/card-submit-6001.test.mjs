import { test } from 'node:test'
import assert from 'node:assert/strict'
import { CARD_EMPTY_TEXT, createGroupApi, groupErrorText } from '../../ui/lib/rooms/groups.mjs'
import fs from 'node:fs'
import { mountComponent, assertNoEl } from '../helpers/render.mjs'
import { CARD_SUBMIT_TEXT, cardSubmitView, nextCardRequest, roomCardBridge } from '../../ui/lib/rooms/card-submit.mjs'
import { createRoomHub } from '../../ui/lib/rooms/room-hub.mjs'

const ROOM = 'g-5908'
const REQ = Object.freeze({
  id: '6f1c2a90-3b7d-4e1a-9c55-0d8e7f2b4a11', short: '6f1c2a90', seq: 42,
  summary: '把首頁的活動橫幅換成 12 月的新圖，再重新部署網站',
  ai: 'x:3f9a1c77-2b44-4d8e-a1f0-5c6b7d8e9f00', ai_name: '網站夥伴',
  expires_at: '2026-12-23T08:00:00.123456+00:00', ask: 9, exec: 3,
})
const NOW = Date.parse('2026-12-22T09:00:00Z')

const { AsnCardSubmit } = await import('../../ui/parts/card-submit.mjs')
const settle = async m => { for (let i = 0; i < 4; i++) { await new Promise(r => setTimeout(r, 0)); await m.nextTick() } }
const mount = (props) => mountComponent(AsnCardSubmit, { request: REQ, ...props })
const btn = (m, text) => [...m.document.querySelectorAll('.m-card-submit button')].find(b => b.textContent.trim() === text)
const src = f => fs.readFileSync(new URL(`../../${f}`, import.meta.url), 'utf8')
const quiet = async run => { const warn = console.warn, logs = []; console.warn = (...a) => logs.push(a.join(' ')); try { await run(logs) } finally { console.warn = warn } }

test('畫面字照設計稿：標題、要做的事、會用掉幾張、送出後剩幾張', () => {
  const v = cardSubmitView(REQ)
  assert.equal(v.title, '網站夥伴想幫你做這件事')
  assert.equal(v.summary, REQ.summary)
  assert.equal(v.use, '1 張執行卡（送出後剩 2 張）')
  assert.equal(v.canSubmit, true)
  assert.equal(v.reason, '')
  assert.equal(v.note, '按「送出執行卡」，網站夥伴才會動手；按「先不要」就不做，也不扣卡。')
  assert.doesNotMatch(`${v.title}${v.note}`, /主人確認/)
})

test('執行卡 0 張或後台沒給張數：送出不能按，原因是找 AI 的主人補卡', () => {
  for (const exec of [0, null, undefined, -1, 1.5]) {
    const v = cardSubmitView({ ...REQ, exec })
    assert.equal(v.canSubmit, false, String(exec))
    assert.equal(v.reason, CARD_EMPTY_TEXT)
    assert.doesNotMatch(v.use, /剩 -/)
  }
  assert.equal(CARD_EMPTY_TEXT, '執行卡用完了，請找這位 AI 的主人補卡。')
})

test('名字裡的成員鍵與外部代號不顯示', () => {
  const v = cardSubmitView({ ...REQ, ai_name: 'node1~網站夥伴' })
  assert.equal(v.title, '網站夥伴想幫你做這件事')
  assert.equal(cardSubmitView({ ...REQ, ai_name: '' }).title, '這位 AI 想幫你做這件事')
})

test('挑下一筆要跳的請求：跳過已看過、已過期、代號不對、沒有摘要的', () => {
  const later = { ...REQ, id: '0a2b4c6d-8e0f-4a1b-9c3d-5e7f9a1b3c5d', short: '0a2b4c6d', seq: 50 }
  const list = [{ ...REQ, id: 'not-a-uuid' }, { ...REQ, summary: '  ' }, REQ, later]
  assert.equal(nextCardRequest(list, new Set(), NOW), REQ)
  assert.equal(nextCardRequest(list, new Set([REQ.id]), NOW), later)
  assert.equal(nextCardRequest([{ ...REQ, expires_at: '2026-12-22T08:59:59.999999+00:00' }], new Set(), NOW), null)
  assert.equal(nextCardRequest(null), null)
})

test('後台錯誤代碼對到白話；呼叫包裝送對動作與欄位', async () => {
  assert.equal(groupErrorText(new Error('group_card_submit HTTP 409 card_empty')), CARD_EMPTY_TEXT)
  assert.equal(groupErrorText('group_card_submit HTTP 409 ai_left'), '這位 AI 已經離開群組了。')
  assert.equal(groupErrorText('group_card_submit HTTP 409 already_decided'), '這個請求已經處理過了。')
  const calls = []
  const api = createGroupApi(async (cmd, args) => { calls.push([cmd, args]); return {} })
  await api.cardSubmit(ROOM, REQ.id, true)
  await api.cardSubmit(ROOM, REQ.id, 'yes')
  assert.deepEqual(calls, [
    ['relay_group', { action: 'group_card_submit', body: { room: ROOM, id: REQ.id, submit: true } }],
    ['relay_group', { action: 'group_card_submit', body: { room: ROOM, id: REQ.id, submit: false } }],
  ])
})

test('畫面：照稿出標題、要做的事、會用掉幾張；按「送出執行卡」與「先不要」各送對的決定', async () => {
  const m = mount()
  await settle(m)
  const sheet = m.document.querySelector('.m-card-submit')
  assert.ok(sheet, '對話框要出來')
  assert.equal(m.document.querySelector('.m-card-submit .m-ops-h').textContent.trim(), '網站夥伴想幫你做這件事')
  assert.equal(m.document.querySelector('.m-card-summary').textContent.trim(), REQ.summary)
  assert.equal(m.document.querySelector('.m-card-use').textContent.trim(), '1 張執行卡（送出後剩 2 張）')
  assert.doesNotMatch(sheet.textContent, /主人確認/)
  assertNoEl(m.document, '.m-card-why')
  await m.trigger(btn(m, CARD_SUBMIT_TEXT.yes), 'click')
  await m.trigger(btn(m, CARD_SUBMIT_TEXT.no), 'click')
  assert.deepEqual(m.emitted('decide'), [[REQ.id, true], [REQ.id, false]])
  m.unmount()
})

test('畫面：執行卡 0 張時送出鈕變灰、按鈕上方寫原因，「先不要」照樣能按', async () => {
  const m = mount({ request: { ...REQ, exec: 0 } })
  await settle(m)
  const yes = btn(m, CARD_SUBMIT_TEXT.yes)
  assert.equal(yes.disabled, true)
  const why = m.document.querySelector('.m-card-why')
  assert.equal(why?.textContent.trim(), CARD_EMPTY_TEXT)
  const actions = m.document.querySelector('.m-card-submit .asn-actions')
  assert.ok(why.compareDocumentPosition(actions) & m.window.Node.DOCUMENT_POSITION_FOLLOWING, '原因在按鈕上方')
  await m.trigger(yes, 'click')
  await m.trigger(btn(m, CARD_SUBMIT_TEXT.no), 'click')
  assert.deepEqual(m.emitted('decide'), [[REQ.id, false]])
  m.unmount()
})

test('畫面：送出中兩顆都不能再按；失敗的白話在對話框底部', async () => {
  const m = mount({ busy: true, error: '這個請求已經處理過了。' })
  await settle(m)
  await m.trigger(btn(m, CARD_SUBMIT_TEXT.yes), 'click')
  await m.trigger(btn(m, CARD_SUBMIT_TEXT.no), 'click')
  assert.deepEqual(m.emitted('decide'), [])
  const err = m.document.querySelector('.m-card-submit [role="alert"]')
  assert.equal(err?.textContent.trim(), '這個請求已經處理過了。')
  const actions = m.document.querySelector('.m-card-submit .asn-actions')
  assert.ok(actions.compareDocumentPosition(err) & m.window.Node.DOCUMENT_POSITION_FOLLOWING, '錯誤在按鈕下面')
  m.unmount()
})

test('畫面：卡用完的失敗跟按鈕上方的原因同一句，只說一次', async () => {
  const m = mount({ request: { ...REQ, exec: 0 }, error: CARD_EMPTY_TEXT })
  await settle(m)
  assert.equal(m.document.querySelector('.m-card-why')?.textContent.trim(), CARD_EMPTY_TEXT)
  assertNoEl(m.document, '.m-card-submit [role="alert"]')
  m.unmount()
})

test('畫面：請求已經失效（處理過、過期、AI 離開）只留「知道了」，按了收起', async () => {
  const m = mount({ error: '這個請求已過期。', gone: true })
  await settle(m)
  assert.equal(btn(m, CARD_SUBMIT_TEXT.yes), undefined)
  assert.equal(btn(m, CARD_SUBMIT_TEXT.no), undefined)
  assert.equal(m.document.querySelector('.m-card-submit [role="alert"]')?.textContent.trim(), '這個請求已過期。')
  await m.trigger(btn(m, CARD_SUBMIT_TEXT.ok), 'click')
  assert.deepEqual(m.emitted('close'), [[REQ.id]])
  m.unmount()
})

test('畫面：電腦寬版用對話框版型，標題在框頭、不重複', async () => {
  const m = mount({ layout: 'split' })
  await settle(m)
  assert.ok(m.document.querySelector('.dlg.m-card-submit'), '用 split 對話框')
  assertNoEl(m.document, '.m-card-submit .m-ops-h')
  assert.equal(m.document.querySelector('.m-card-submit .dlg-head h3')?.textContent.trim(), '網站夥伴想幫你做這件事')
  m.unmount()
})

test('畫面：按 Esc 收起只回報這一筆先略過，不送決定', async () => {
  const m = mount()
  await settle(m)
  m.document.dispatchEvent(new m.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
  await settle(m)
  assert.deepEqual(m.emitted('close'), [[REQ.id]])
  assert.deepEqual(m.emitted('decide'), [])
  m.unmount()
})

const me = { key: '~u:u1', label: '我', member_kind: 'human', mine: true }
const roomOf = id => ({ id, name: id, last_seq: 3, mine: [{ member: '~u:u1', unread: 0 }], members: [me] })
function hubWith({ fail = null, requests = [REQ], keep = false } = {}) {
  const calls = []
  let list = requests
  const invoke = async (cmd, args) => {
    calls.push([cmd, args])
    if (cmd === 'relay_rooms') return { rooms: [roomOf(ROOM)] }
    if (cmd === 'relay_room_read') return { messages: [], last_seq: 3, my_card_requests: list }
    if (cmd === 'relay_group' && args.action === 'group_card_submit') {
      if (fail) { const f = fail; if (f.after) list = f.after(list); throw f.error }
      if (!keep) list = list.filter(q => q.id !== args.body.id)
      return { ok: true }
    }
    return {}
  }
  const hub = createRoomHub({ invoke, groupApi: createGroupApi(invoke), selfNode: 'T', windowName: 'w', now: () => NOW })
  return { hub, calls }
}
const ready = async opts => { const t = hubWith(opts); await t.hub.refresh(); await t.hub.read(ROOM, { force: true, mark: false }); return t }

test('群組樞紐：讀群組記下給自己的請求，挑出要跳的那一筆；先略過就不再跳', async () => {
  const { hub } = await ready()
  assert.deepEqual(hub.cardViewOf(ROOM), { request: REQ, busy: false, error: '', gone: false })
  hub.skipCard(ROOM, REQ.id)
  assert.equal(hub.cardViewOf(ROOM), null)
  assert.equal(hub.cardViewOf('沒有這個群組'), null)
})

test('群組樞紐：關掉視窗的那一筆，定時更新時不再跳；再打開這個群組就回來，別的群組打開不影響', async () => {
  const { hub } = await ready()
  hub.skipCard(ROOM, REQ.id)
  await hub.read(ROOM, { force: true })
  assert.equal(hub.cardViewOf(ROOM), null)
  await hub.open('別的群組')
  assert.equal(hub.cardViewOf(ROOM), null)
  await hub.open(ROOM)
  assert.equal(hub.cardViewOf(ROOM).request.id, REQ.id)
})

test('群組樞紐：已失效、已送出的請求按過就不回來，再打開群組也一樣', async () => {
  const dead = await ready({ keep: true, fail: { error: new Error('group_card_submit HTTP 409 ai_left') } })
  await quiet(async () => assert.equal(await dead.hub.cardSubmit(ROOM, REQ.id, true), false))
  dead.hub.skipCard(ROOM, REQ.id)
  await dead.hub.open(ROOM)
  assert.equal(dead.hub.cardViewOf(ROOM), null)
  const sent = await ready({ keep: true })
  assert.equal(await sent.hub.cardSubmit(ROOM, REQ.id, false), true)
  await sent.hub.open(ROOM)
  assert.equal(sent.hub.cardViewOf(ROOM), null)
})

test('群組樞紐：送出打 group_card_submit；成功後就算後台慢一拍還列著，也不再跳', async () => {
  const { hub, calls } = await ready({ keep: true })
  assert.equal(await hub.cardSubmit(ROOM, REQ.id, true), true)
  assert.deepEqual(calls.filter(([c]) => c === 'relay_group').map(([, a]) => a), [{ action: 'group_card_submit', body: { room: ROOM, id: REQ.id, submit: true } }])
  assert.equal(calls.at(-1)[0], 'relay_room_read', '送出後重讀')
  assert.equal(hub.cardViewOf(ROOM), null)
  assert.deepEqual(hub.st.cardBusy, {})
})

test('群組樞紐：請求已失效的錯誤，畫面只留白話與「知道了」；錯誤跟著那一筆，不貼到下一筆', async () => {
  const later = { ...REQ, id: '0a2b4c6d-8e0f-4a1b-9c3d-5e7f9a1b3c5d', short: '0a2b4c6d', seq: 50 }
  for (const [code, text] of [['already_decided', '這個請求已經處理過了。'], ['expired', '這個請求已過期。'], ['ai_left', '這位 AI 已經離開群組了。']]) {
    const { hub } = await ready({ requests: [REQ, later], fail: { error: new Error(`group_card_submit HTTP 409 ${code}`) } })
    await quiet(async logs => {
      assert.equal(await hub.cardSubmit(ROOM, REQ.id, true), false)
      assert.ok(logs.some(l => l.startsWith('[ASN]') && l.includes('執行卡的決定沒送成功')), code)
    })
    assert.deepEqual(hub.cardViewOf(ROOM), { request: REQ, busy: false, error: text, gone: true }, code)
    hub.skipCard(ROOM, REQ.id)
    assert.deepEqual(hub.cardViewOf(ROOM), { request: later, busy: false, error: '', gone: false }, code)
  }
})

test('群組樞紐：卡用完的失敗會重讀，讓張數變 0、送出鈕變灰', async () => {
  const { hub, calls } = await ready({ fail: { error: new Error('group_card_submit HTTP 409 card_empty'), after: list => list.map(q => ({ ...q, exec: 0 })) } })
  await quiet(async () => assert.equal(await hub.cardSubmit(ROOM, REQ.id, true), false))
  assert.equal(calls.at(-1)[0], 'relay_room_read')
  const v = hub.cardViewOf(ROOM)
  assert.equal(v.request.exec, 0)
  assert.equal(v.error, CARD_EMPTY_TEXT)
  assert.equal(v.gone, false)
  assert.equal(cardSubmitView(v.request).canSubmit, false)
})

test('群組樞紐：同一筆送出中再按不重送；別的群組各自算', async () => {
  const { hub, calls } = await ready()
  const first = hub.cardSubmit(ROOM, REQ.id, true)
  assert.equal(hub.cardViewOf(ROOM).busy, true)
  assert.equal(await hub.cardSubmit(ROOM, REQ.id, false), false)
  await first
  assert.equal(calls.filter(([c]) => c === 'relay_group').length, 1)
})

test('分開的對話視窗：從名單視窗收請求、送出與略過都轉回名單視窗', () => {
  const subs = {}, sent = []
  const ref = v => ({ value: v })
  const view = { request: REQ, busy: false, error: '', gone: false }
  const b = roomCardBridge({ hub: { subscribe: (e, fn) => { subs[e] = fn } }, id: 'room:' + ROOM, emit: (e, p) => sent.push([e, p]), ref })
  subs['asn:room']({ id: 'room:別的', cardView: view })
  assert.equal(b.roomCard.value, null)
  subs['asn:room']({ id: 'room:' + ROOM, cardView: view })
  assert.equal(b.roomCard.value, view)
  b.cardSubmit(REQ.id, true)
  assert.equal(b.roomCard.value.busy, true)
  b.cardSkip(REQ.id)
  assert.equal(b.roomCard.value, null)
  assert.deepEqual(sent, [['asn:cmd', { op: 'group-card-submit', id: 'room:' + ROOM, reqId: REQ.id, submit: true }], ['asn:cmd', { op: 'group-card-skip', id: 'room:' + ROOM, reqId: REQ.id }]])
})

test('接線：對話窗格掛同一個送出畫面；名單只給看得見的那個群組，分開視窗與名單視窗的指令對得上', () => {
  assert.match(src('ui/lib/chat/chatpane/template.mjs'), /<asn-card-submit v-if="isRoom && roomCard"/)
  const list = src('ui/pages/list/list.html')
  assert.match(list, /:room-card="view === 'chat' && paneOnly !== 'list' && t\.id === ui\.active \? hub\.cardViewOf\(t\.id\.slice\(5\)\) : null" :room-card-layout="paneOnly !== '' \? 'stack' : 'split'"/)
  assert.match(list, /@group-card-submit="\(rid, ok\) => submitCard\(t\.id, rid, ok\)"/)
  assert.match(src('ui/pages/chat/chat.html'), /:room-card="roomCard"[^>]*@group-card-submit="cardSubmit" @group-card-skip="cardSkip"/)
  assert.match(src('ui/pages/chat/chat.js'), /\.\.\.roomCardBridge\(\{ hub: eventHub, id, emit, ref \}\)/)
  const open = src('ui/pages/list/chat-open.mjs')
  assert.match(open, /c\.op === 'group-card-submit'\) await submitCard\(c\.id, c\.reqId, c\.submit === true\)/)
  assert.match(open, /c\.op === 'group-card-skip'\) skipCard\(c\.id, c\.reqId\)/)
  const narrow = src('ui/pages/list/list.js').split('\n').find(l => l.includes('useNarrowChat({')) ?? ''
  assert.match(narrow, /\bcardView: id => \(isRoomChat\(id\) \? hub\.cardViewOf\(roomIdOf\(id\)\) : null\)[,\s]/, '手機版要拿得到執行卡，按返回才會先收抽屜')
  assert.match(narrow, /[,\s]skipCard[,\s]/, '手機按返回要能略過執行卡')
  assert.match(src('ui/pages/list/core-roster.mjs'), /cardView: hub\.cardViewOf\(roomIdOf\(id\)\)/)
})
