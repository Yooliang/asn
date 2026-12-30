import { Document } from 'happy-dom'
import { openPage } from './live-page.mjs'
import { waitFor } from './wait-for.mjs'
import { tableFor } from '../smoke/smoke-inject.mjs'
import { storeWithMe } from '../smoke/smoke-me.mjs'

const T0 = Date.now() - 3_600_000
export const PID = 'p_' + '1'.repeat(20)
export const FID = `W/${PID}`
const them = n => ({ k: 'them', text: `第 ${n} 則`, t: T0 + n * 1000, id: `0000000${n}-1111-4111-8111-111111111111` })

export async function reopenWithUnread({ me, table: extra = {}, before = () => {}, ...options }) {
  const state = { signedIn: true }
  const chats = { friends: [{ id: FID, node: 'W', agent: '佩佩', nick: '佩佩', partnerId: PID, known: true, onRoster: true, lastAt: T0 + 3000, unread: 3 }], logs: { [FID]: [1, 2, 3].map(them) } }
  const table = {
    relay_list: { members: [{ id: 'W', agents: [{ name: '佩佩', status: 'idle', partner_id: PID, cwd_label: 'x' }] }] }, relay_inbox: { messages: [] }, relay_chat_history: { messages: [] },
    relay_read_sync: { marks: {} }, relay_rooms: { rooms: [] }, window_watched: false, main_visible: true, relay_sent_status: [],
    store_load: storeWithMe(tableFor({ name: 'live', page: '', state }), me, { chats: JSON.stringify(chats) }), ...extra,
  }
  let focused = false
  Document.prototype.hasFocus = () => focused
  const page = await openPage('pages/list/list.html', { state, table, ...options })
  const roster = await import('../../ui/pages/list/core-roster.mjs')
  await before({ page, ...roster })
  await waitFor(() => roster.sess.ready, { timeout: 8000, what: '上次開著的還原好' })
  await new Promise(r => setTimeout(r, 50))
  return {
    page, ...roster,
    unread: () => roster.core.friends.get(FID).unread,
    told: () => Object.keys(roster.core.readMarks).length,
    focus: () => { focused = true; page.answer({ window_watched: true }); page.win.dispatchEvent(new page.win.Event('focus')) },
  }
}
