import { openPage } from './live-page.mjs'
import { waitFor } from './wait-for.mjs'
import { tableFor } from '../smoke/smoke-inject.mjs'
import { deskMe, storeWithMe } from '../smoke/smoke-me.mjs'

export const PID = 'p_' + '1'.repeat(20)
export const LAST = 130
const AT = Date.now() - 86400000
const stamp = ms => new Date(ms).toISOString()
export const pairAt = n => AT - (200 - n) * 60000
const members = [{ key: '~u:me', member: '~u:me', label: '我', member_kind: 'human', mine: true }, { key: 'x:1', label: '阿明', member_kind: 'human' }]
const roomMsg = seq => ({ seq, from: 'x:1', relation: 'other', from_kind: 'human', from_label: '阿明', body: `群組第 ${seq} 句`, at: stamp(AT) })
const mailId = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const mail = n => ({ id: mailId(n), dir: n % 2 ? 'them' : 'me', body: `佩佩第 ${n} 句`, created_at: stamp(pairAt(n)) })

export const hit = (room, seq, more = {}) => ({ room, kind: 'group', seq, at_ms: AT, legacy_id: null, from: 'x:1', from_label: '阿明', mine: false, before: '群組', hit: `第 ${seq} 句`, after: '', cut_before: false, cut_after: false, ...more })
export const pairHit = (n, more = {}) => hit('dm-0', n, { kind: 'pair', at_ms: pairAt(n), legacy_id: mailId(n), from: `p:${PID}`, from_label: null, from_name: '佩佩', peer: { id: `p:${PID}`, node: 'W', name: '佩佩' }, before: '佩佩', ...more })
export const found = (hits, more = {}) => ({ ok: true, hits, more: false, unread: 0, ...more })

export async function messageFindPage({ width = 1200, ledger = found([]), me = {} } = {}) {
  const table = {
    relay_list: { members: [{ id: 'W', agents: [{ name: '佩佩', status: 'idle', partner_id: PID, cwd_label: 'x' }] }] }, relay_inbox: { messages: [] }, relay_chat_history: { messages: [] },
    relay_read_sync: { marks: {} }, relay_rooms: { rooms: [{ id: 'g1', name: '開會小組', members, mine: [{ member: '~u:me', unread: 0 }], last_seq: LAST, created_at: stamp(AT), last_at: stamp(AT), last_body: '早安', last_from_name: '阿明' }] },
    relay_group: { confirms: [] }, window_watched: true, main_visible: true, relay_sent_status: [], ledger_search: ledger, relay_room_read: { messages: [], last_seq: LAST },
    store_load: storeWithMe(tableFor({ name: 'live', page: '', state: { signedIn: true } }), deskMe({ tabs: [], active: '', ...me })),
  }
  const page = await openPage('pages/list/list.html', { state: { signedIn: true }, table, width })
  const { doc, win } = page
  const asked = [], replies = new Map()
  globalThis.__smokeAround.push(async (cmd, args, next) => {
    if (cmd === 'relay_room_read') {
      const messages = []
      for (let s = Math.max(args.since + 1, page.oldest ?? 1); s <= LAST && messages.length < args.limit; s++) messages.push(roomMsg(s))
      return { messages: args.tail ? messages.slice(-args.limit) : messages, last_seq: LAST }
    }
    if (cmd === 'relay_chat_history') {
      const before = Date.parse(args.before ?? '') || Infinity
      const rows = Array.from({ length: LAST }, (_, i) => mail(i + 1)).filter(m => Date.parse(m.created_at) < before)
      return { messages: rows.slice(-(args.limit ?? 50)).reverse() }
    }
    if (cmd !== 'ledger_search') return next(cmd, args)
    asked.push(args.query)
    const reply = replies.get(args.query)
    return structuredClone(typeof reply === 'function' ? await reply() : reply ?? ledger)
  })
  const wide = width >= 780
  const list = () => doc.querySelector(wide ? '.chat-list' : '[data-page="partners"] .list')
  const box = () => doc.querySelector(wide ? '.chat-list .search input' : '[data-page="partners"] .search input')
  if (wide) {
    const tab = await waitFor(() => doc.querySelector('.ttab-chats'), { timeout: 8000, what: '對話分頁' })
    tab.dispatchEvent(new win.Event('click', { bubbles: true }))
  }
  await waitFor(() => box() && list()?.textContent.includes('開會小組'), { timeout: 8000, what: '名單讀到群組' })
  const words = el => el?.textContent.replace(/\s+/g, ' ').trim() ?? ''
  const hits = () => [...doc.querySelectorAll('.msg-hits .msg-hit')]
  const type = async text => { box().value = text; box().dispatchEvent(new win.Event('input', { bubbles: true })); await globalThis.Vue.nextTick() }
  const press = async el => { el.dispatchEvent(new win.Event('click', { bubbles: true })); await globalThis.Vue.nextTick() }
  const landed = []
  win.HTMLElement.prototype.scrollIntoView = function () { landed.push(words(this)) }
  return { page, doc, win, asked, replies, list, box, hits, words, type, press, landed, group: () => doc.querySelector('.msg-hits') }
}
