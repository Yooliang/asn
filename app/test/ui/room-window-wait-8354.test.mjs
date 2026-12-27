import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { fork } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { waitFor } from '../helpers/wait-for.mjs'
import { injectSource, tableFor } from '../smoke/smoke-inject.mjs'
import { storeWithMe } from '../smoke/smoke-me.mjs'
import { GONE_TEXT } from '../../ui/lib/chat/gone-text.mjs'
import { UNSENT_TEXT } from '../../ui/lib/chat/unsent.mjs'
import { ROOM_LOAD_FAIL_TEXT } from '../../ui/lib/mobile/mobile-rooms.mjs'
import { createRoomHub } from '../../ui/lib/rooms/room-hub.mjs'

const ID = 'room:g1'
const HERE = { signed: true, rooms: [{ id: 'g1', name: '看板小組', members: [{ key: 'P~小測', name: '小測', member_kind: 'ai', kind: 'window', mine: true }], mine: [{ member: 'P~小測', unread: 0 }], last_seq: 3, created_at: '2026-10-29T00:00:00Z' }] }
const LEFT = { signed: true, rooms: [] }
const CUT = { fail: 'error sending request' }
const SAID = ['早安', '看板改好了', '我來看']
const messages = SAID.map((body, i) => ({ seq: i + 1, from: 'x:r2bbbbbb', at: `2026-11-13T01:0${i}:00Z`, body, relation: 'other', from_kind: 'ai', from_name: '報表' }))
const pages = new Set()

function open(path, query = '', opts = {}) {
  const child = fork(fileURLToPath(new URL('../helpers/window-page.mjs', import.meta.url)), [path, query], { stdio: ['ignore', 'ignore', 'pipe', 'ipc'] })
  const page = { child, states: 0, err: '', asks: new Map() }
  child.stderr.on('data', d => { page.err += d })
  child.on('message', m => {
    if (m.ready) page.ready = true
    if (m.look) page.asks.get(m.ask)(m.look)
    if (!m.event) return
    if (m.event === 'asn:state') page.states++
    for (const p of pages) p.child.send({ act: 'event', event: m.event, payload: m.payload })
  })
  page.act = (act, more = {}) => child.send({ act, ...more })
  page.look = () => new Promise(resolve => { const ask = page.asks.size; page.asks.set(ask, resolve); page.act('look', { ask }) })
  page.close = () => { pages.delete(page); child.disconnect() }
  page.act('start', opts)
  pages.add(page)
  return page
}
after(() => { for (const p of [...pages]) p.close() })

function sourceOf({ unsent = [] } = {}) {
  const table = tableFor({ name: 'room-window', page: 'pages/list/list.html', state: { signedIn: true } })
  Object.assign(table, { relay_room_read: { messages, last_seq: 3 }, relay_group: { confirms: [] }, open_chat: null, chat_visible: true, open_windows: [[ID], []] })
  const me = { winMode: 'split', session: { v: 1, tabs: [], active: null, panel: { guide: '', setting: '' }, windows: [{ id: ID }], panelWindows: [] } }
  table.store_load = storeWithMe(table, me, { chats: JSON.stringify({ friends: [], logs: {}, unsent }) })
  return injectSource(table)
}
async function openList(relay_rooms, opts) {
  const list = open('pages/list/list.html', '', { source: sourceOf(opts), answers: { relay_rooms } })
  await waitFor(() => list.ready && list.states > 0, { timeout: 20_000, what: '名單頁開好' }).catch(e => { throw new Error(`${e.message}\n${list.err}`) })
  return list
}
async function reopenList(old, relay_rooms, opts) {
  old.close()
  return await openList(relay_rooms, opts)
}
async function openWindow() {
  const win = open('pages/chat/chat.html', `?id=${ID}`, { source: sourceOf() })
  await waitFor(() => win.ready, { timeout: 20_000, what: '對話視窗開好' }).catch(e => { throw new Error(`${e.message}\n${win.err}`) })
  return win
}
async function until(win, ok, what) {
  let last
  return await waitFor(async () => { last = await win.look(); return ok(last) && last }, { timeout: 8000, what }).catch(e => { throw new Error(`${e.message}\n${JSON.stringify(last)}`) })
}
const talking = win => until(win, l => l.rows.length === SAID.length, '對話畫出來')

test('#8354：主視窗整頁重開，群組清單還沒讀到：開著的群組視窗對話照舊，剛開的寫正在讀取；讀到就都有對話', async () => {
  const [win, first] = await Promise.all([openWindow(), openList(HERE)])
  assert.deepEqual((await talking(win)).rows, SAID)
  win.act('say', { text: '重開前說的' })
  await until(win, l => l.unsent.length === 1 && !l.unsent[0].includes(UNSENT_TEXT.busy), '重開前那句沒送到')
  const list = await reopenList(first, 'wait', { unsent: [{ id: ID, text: '重開前說的', opts: {}, why: '', t: 1 }] })
  const kept = await until(win, l => l.unsent.some(t => t.includes(UNSENT_TEXT.cut)), '重開後還在的那句')
  assert.deepEqual([kept.rows, kept.empty, kept.unsent.length], [SAID, '', 1])
  const fresh = await openWindow()
  assert.deepEqual(await fresh.look(), { empty: GONE_TEXT.loading, rows: [], unsent: [] })

  win.act('say', { text: '現在說的' })
  const said = await until(win, l => l.unsent.length === 2 && l.unsent[1].includes(ROOM_LOAD_FAIL_TEXT), '說清楚沒送到')
  assert.deepEqual(said.rows, SAID)
  assert.deepEqual((await fresh.look()).empty, GONE_TEXT.loading)

  list.act('answer', { cmd: 'relay_rooms', value: HERE })
  assert.deepEqual((await talking(fresh)).rows, SAID)
  assert.deepEqual((await win.look()).rows, SAID)
  for (const page of [...pages]) page.close()
})

test('#8354：重開後群組清單一直讀不到：對話照舊，剛開的說群組暫時讀不到；重開後真的不在群組裡：寫你已經不在這個群組了', async () => {
  const [win, first] = await Promise.all([openWindow(), openList(HERE)])
  await talking(win)
  const cut = await reopenList(first, CUT)
  const told = cut.states
  const fresh = await openWindow()
  await waitFor(() => cut.states > told, { timeout: 8000, what: '名單頁把名單送給剛開的視窗' })
  assert.deepEqual(await win.look(), { empty: '', rows: SAID, unsent: [] })
  await until(fresh, l => l.empty === ROOM_LOAD_FAIL_TEXT, '剛開的視窗說讀不到')

  await reopenList(cut, LEFT)
  for (const w of [win, fresh]) await until(w, l => l.empty === GONE_TEXT.room && l.rows.length === 0, '說已經不在這個群組')
  for (const page of [...pages]) page.close()
})

test('#8354：群組清單還沒讀到就送訊息、送檔案：說群組暫時讀不到，不說不在這個群組裡', async () => {
  const hub = createRoomHub({ invoke: async () => { throw new Error('不該打後台') }, groupApi: {}, selfNode: 'P', windowName: '小測' })
  for (const send of [() => hub.post('g1', '在嗎'), () => hub.postAttachment('g1', { kind: 'image', data: 'data:' })]) {
    hub.st.note = ''
    assert.equal(await send(), false)
    assert.equal(hub.st.note, ROOM_LOAD_FAIL_TEXT)
  }
})

test('#8436：剛開的群組視窗先等清單，後來讀失敗就說讀不到；再讀到就自己換成對話', async () => {
  const list = await openList('wait')
  const win = await openWindow()
  await until(win, l => l.empty === GONE_TEXT.loading, '還在讀')
  list.act('answer', { cmd: 'relay_rooms', value: CUT })
  await until(win, l => l.empty === ROOM_LOAD_FAIL_TEXT && l.rows.length === 0, '說讀不到')
  list.act('answer', { cmd: 'relay_rooms', value: HERE })
  list.act('event', { event: 'relay-bell', payload: { kind: 'room' } })
  await talking(win)
})
