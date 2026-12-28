import { Document } from 'happy-dom'
import { openPage } from './live-page.mjs'
import { waitFor } from './wait-for.mjs'
import { tableFor } from '../smoke/smoke-inject.mjs'
import { deskMe, storeWithMe } from '../smoke/smoke-me.mjs'
import { NOTICE_ID } from '../../ui/lib/notice/notice.mjs'

const T0 = Date.now() - 60_000
const uuid = n => `0000000${n}-1111-4111-8111-111111111111`
export const at = n => T0 + n * 1000
const saved = ([n, kind, text]) => ({ k: 'them', id: uuid(n), t: at(n), kind: `notice:${kind}`, node: 'W', text })
const mail = (to, [n, kind, text]) => ({ id: uuid(n), to_agent: to, from_node: 'W', from_agent: 'ASN 通知', from_owner: true, kind: `notice:${kind}`, body: text, created_at: new Date(at(n)).toISOString() })

export async function noticePage({ notices, unread, width, phone = false }) {
  const state = { signedIn: true }
  const chats = {
    friends: [{ id: NOTICE_ID, node: 'notice', agent: '', nick: '通知', isNotice: true, known: true, lastAt: T0, unread }],
    logs: { [NOTICE_ID]: notices.map(saved) },
  }
  const table = {
    relay_list: { members: [{ id: 'W', agents: [] }] }, relay_inbox: { messages: [] }, relay_read_sync: { marks: {} }, relay_rooms: { rooms: [] },
    window_watched: true, main_visible: true, relay_sent_status: [], ...(phone ? { __phoneShell: true } : {}),
    store_load: storeWithMe(tableFor({ name: 'live', page: '', state }), deskMe({ tabs: [] }), { chats: JSON.stringify(chats) }),
  }
  Document.prototype.hasFocus = () => true
  const page = await openPage('pages/list/list.html', { state, table, width })
  const roster = await import('../../ui/pages/list/core-roster.mjs')
  await waitFor(() => roster.sess.ready, { timeout: 8000, what: '名單頁開好' })
  const all = s => [...page.doc.querySelectorAll(s)]
  const settle = async () => { for (let i = 0; i < 8; i++) { await new Promise(r => setImmediate(r)); await globalThis.Vue.nextTick() } }
  return {
    page, core: roster.core, settle, all,
    click: async el => { el.click(); await settle() },
    byText: (s, text) => all(s).find(e => e.textContent.trim() === text),
    unread: () => roster.core.friends.get(NOTICE_ID).unread,
    told: () => Object.values(roster.core.readMarks).sort((a, b) => a - b),
    arrive: async (...list) => {
      page.answer({ relay_inbox: { messages: list.map(n => mail(roster.core.windowName, n)) } })
      await roster.core.pull('test')
      page.answer({ relay_inbox: { messages: [] } })
      await settle()
    },
    refocus: async () => { page.win.dispatchEvent(new page.win.Event('focus')); page.doc.dispatchEvent(new page.win.Event('visibilitychange')); await settle() },
  }
}
