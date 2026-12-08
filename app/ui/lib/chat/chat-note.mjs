// 一對一對話裡的系統小字（#3066）：後台寄來、kind 是 sys:<代碼> 的信，畫成灰色小字（k:'sys'），兩邊裝置都看得到。
// 只認 kind，不比對內文。因為是 k:'sys'：不算未讀、不跳提示、清單預覽與排序不看它。
import { routeMail } from '../partner/routing.mjs'
import { plain } from './text.mjs'

// 代碼清單（前端唯一一處；後台那一處是 relay.chat_note_text）：夥伴名字後面接的那一句
export const CHAT_NOTE_TEXT = {
  handover_ok: ' 已換班，新視窗接手了。',
  handover_noshow: ' 換班未完成：舊視窗已關閉，新視窗沒有出現。',
  handover_kept: ' 沒有換班，舊視窗還在。',
}

export const isChatNote = m => typeof m?.kind === 'string' && m.kind.startsWith('sys:')

// 對話記錄的一列；不認得的代碼（比這一版新的）照後台給的那句內文。rid＝信件編號，往來記錄補回來時靠它不重複
export function chatNoteEntry({ kind, body, nick, rid, t }) {
  const code = kind.slice(4)
  const text = Object.hasOwn(CHAT_NOTE_TEXT, code) ? plain(nick) + CHAT_NOTE_TEXT[code] : String(body ?? '')
  return { k: 'sys', rid, text, t }
}

// 即時收到的信是小字就在這裡收掉，回 true（呼叫端照常 ack、不當一般信）。找不到是哪位夥伴的只寫 log，打開對話時往來記錄會補
export function takeChatNote(m, { friends, logOf, changed, log, now }) {
  if (!isChatNote(m)) return false
  const { id } = routeMail(friends, m)
  const f = id ? friends.get(id) : null
  if (!f) { log(`chat note without a chat (${String(m.id).slice(0, 8)} ${m.kind.slice(0, 40)})`); return true }
  const lg = logOf(id)
  const rid = m.fanout_id ?? m.id
  if (!lg.some(x => x.id === rid || x.rid === rid)) {
    lg.push(chatNoteEntry({ kind: m.kind, body: m.body, nick: f.nick, rid, t: Date.parse(m.created_at) || now() }))
    changed(id)
  }
  return true
}
