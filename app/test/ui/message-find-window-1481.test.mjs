import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { fork } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { found, hit } from '../helpers/message-find-page.mjs'
import { waitFor } from '../helpers/wait-for.mjs'
import { injectSource, tableFor } from '../smoke/smoke-inject.mjs'
import { storeWithMe } from '../smoke/smoke-me.mjs'
import { JUMP_KEEP_MS, createJumpPost, createJumpTake } from '../../ui/lib/chat/jump-post.mjs'

const ROOM = 'room:g1'
const pages = new Set()
after(() => { for (const p of [...pages]) p.close() })

function open(path, query, opts) {
  const child = fork(fileURLToPath(new URL('../helpers/window-page.mjs', import.meta.url)), [path, query], { stdio: ['ignore', 'ignore', 'pipe', 'ipc'] })
  const page = { ready: false, states: 0, err: '', asks: new Map(), sent: [] }
  child.stderr.on('data', d => { page.err += d })
  child.on('message', m => {
    if (m.ready) page.ready = true
    if (m.look) page.asks.get(m.ask)(m.look)
    if (!m.event) return
    if (m.event === 'asn:state') page.states++
    page.sent.push(m)
    for (const p of pages) p.act('event', { event: m.event, payload: m.payload })
  })
  page.act = (act, more = {}) => child.send({ act, ...more })
  page.seen = sel => new Promise(resolve => { const ask = page.asks.size; page.asks.set(ask, resolve); page.act('seen', { ask, sel }) })
  page.close = () => { pages.delete(page); if (child.connected) child.disconnect() }
  pages.add(page)
  page.act('start', opts)
  return page
}
const until = (page, ok, what) => waitFor(ok, { timeout: 20_000, what }).catch(e => { throw new Error(`${e.message}\n${page.err}`) })

test('#1481 對話開成獨立視窗：點結果才開的新視窗、早就開著的視窗，都停在那一則，只停一次', { timeout: 90_000 }, async () => {
  const room = { id: 'g1', name: '開會小組', members: [{ key: '~u:me', label: '我', member_kind: 'human', mine: true }], mine: [{ member: '~u:me', unread: 0 }], last_seq: 3, created_at: '2026-10-29T00:00:00Z' }
  const table = tableFor({ name: 'find-window', page: 'pages/list/list.html', state: { signedIn: true } })
  const messages = ['早安', '明天開會', '收到'].map((body, i) => ({ seq: i + 1, from: 'x:1', at: `2026-11-13T01:0${i}:00Z`, body, relation: 'other', from_kind: 'human', from_label: '阿明' }))
  Object.assign(table, { relay_room_read: { messages, last_seq: 3 }, relay_rooms: { signed: true, rooms: [room] }, relay_group: { confirms: [] }, open_chat: null, chat_visible: true, open_windows: [[], []], ledger_search: found([hit('g1', 2)]) })
  table.store_load = storeWithMe(table, { winMode: 'split', session: { v: 1, tabs: [], active: null, panel: { guide: '', setting: '' }, windows: [], panelWindows: [] } }, { chats: JSON.stringify({ friends: [], logs: {}, unsent: [] }) })
  const source = injectSource(table)
  const list = open('pages/list/list.html', '', { source })
  await until(list, () => list.ready && list.states > 0, '名單開好')
  list.act('press', { sel: '.ttab-chats' })
  await until(list, async () => (await list.seen('.chat-list .b-nick')).includes('開會小組'), '名單有群組')
  list.act('type', { sel: '.chat-list .search input', text: '開會' })
  await until(list, async () => (await list.seen('.msg-hit')).length === 1, '一則結果')
  const jumps = () => list.sent.filter(m => m.event === 'asn:log' && m.payload.jump)
  list.act('press', { sel: '.msg-hit' })
  await until(list, () => jumps().length > 0, '名單把要停在哪一則送出去')
  const win = open('pages/chat/chat.html', `?id=${ROOM}`, { source })
  const flash = async () => (await win.seen('.msg.flash .m-body')).join()
  await until(win, async () => win.ready && await flash() === '明天開會', '新開的視窗停在那一則')
  await until(win, async () => await flash() === '', '標記自己消掉')
  const logs = () => list.sent.filter(m => m.event === 'asn:log').length
  const before = jumps().length, told = logs()
  win.act('event', { event: 'focus' })
  list.act('event', { event: 'asn:cmd', payload: { op: 'hello', id: ROOM } })
  await until(list, () => logs() > told, '名單又送一次對話')
  assert.equal(jumps().length, before, '停好以後不再帶')
  assert.equal(await flash(), '')
  list.act('press', { sel: '.msg-hit' })
  await until(win, async () => await flash() === '明天開會', '早就開著的視窗也停在那一則')
})

test('#1481 要停在哪一則只留一分鐘：視窗沒開起來，之後再打開不會莫名跳過去', () => {
  let now = 1000
  const post = createJumpPost({ now: () => now })
  post.put('room:g1', { seq: 2 })
  const { jump } = post.of('room:g1')
  assert.equal(jump.seq, 2)
  post.taken('room:g1', '別的')
  assert.deepEqual(post.of('room:g1'), { jump })
  now += JUMP_KEEP_MS + 1
  assert.deepEqual(post.of('room:g1'), {})
  post.put('room:g1', { seq: 3 })
  now -= 3600_000
  assert.deepEqual(post.of('room:g1'), {})
})

test('#1481 對話還沒讀進來就先等，讀進來才停過去，同一次只停一次', async () => {
  const went = [], told = []
  let pane = null
  const take = createJumpTake({ pane: () => pane, tell: t => told.push(t) })
  take.hear({ unread: true, jump: { seq: 2, token: 'a' } })
  pane = { goMessage: async j => went.push(j.seq) }
  await take.land()
  assert.deepEqual([went, told], [[], []])
  take.hear({ unread: false, jump: { seq: 2, token: 'a' } })
  await take.land()
  take.hear({ unread: false, jump: { seq: 2, token: 'a' } })
  await take.land()
  assert.deepEqual([went, told], [[2], ['a']])
})
