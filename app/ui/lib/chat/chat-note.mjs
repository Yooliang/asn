// 一對一對話裡的系統小字（#3066）：後台寄來、kind 是 sys:<代碼> 的信，畫成灰色小字（k:'sys'），兩邊裝置都看得到。
// 只認 kind，不比對內文。因為是 k:'sys'：不算未讀、不跳提示、清單預覽與排序不看它。
import { t } from '../i18n/t.mjs'
import { BOX_TEXT } from '../notice/ask-box.mjs'
import { routeMail } from '../partner/routing.mjs'
import { plain } from './text.mjs'
import { tableRecordRow } from '../notice/notify-sinks.mjs'

const failed = reason => t('chat_note.failed', { reason })
const again = reason => t('chat_note.failed_again', { reason })

// 代碼清單（前端唯一一處；後台那一處是 relay.chat_note_text）：夥伴名字後面接的那一句；ask_ 開頭的整句就是它，不接名字
export const CHAT_NOTE_TEXT = {
  get handover_ok() { return t('chat_note.handover_ok') },
  get handover_noshow() { return t('chat_note.handover_noshow') },
  get handover_kept() { return t('chat_note.handover_kept') },
  get ask_allowed() { return BOX_TEXT.allowed },
  get ask_allowed_always() { return BOX_TEXT.allowedAlways },
  get ask_denied() { return BOX_TEXT.denied },
  get op_failed() { return t('chat_note.op_failed') },
  get fail_consent() { return again(t('chat_note.consent')) },
  get fail_protected() { return again(t('chat_note.protected')) },
  get fail_unsupported() { return again(t('chat_note.unsupported')) },
  get fail_no_window() { return failed(t('chat_note.no_window')) },
  get fail_unknown_partner() { return failed(t('chat_note.unknown_partner')) },
  get fail_no_partner_id() { return failed(t('chat_note.no_partner_id')) },
  get fail_many_windows() { return again(t('chat_note.many_windows')) },
  get fail_pi_gone() { return again(t('chat_note.pi_gone')) },
  get fail_no_worker() { return again(t('chat_note.no_worker')) },
  get fail_not_paired() { return failed(t('chat_note.not_paired')) },
  get fail_partner_gone() { return again(t('chat_note.partner_gone')) },
  get fail_list_busy() { return again(t('chat_note.list_busy')) },
  get fail_asn_old() { return failed(t('chat_note.asn_old')) },
  get fail_busy() { return again(t('chat_note.busy')) },
  get fail_window_changed() { return again(t('chat_note.window_changed')) },
  get fail_same_name() { return again(t('chat_note.same_name')) },
  get fail_same_name_now() { return again(t('chat_note.same_name_now')) },
  get fail_name_taken() { return again(t('chat_note.name_taken')) },
  get fail_name_rule() { return again(t('chat_note.name_rule')) },
  get fail_bad_model() { return again(t('chat_note.bad_model')) },
  get fail_no_record() { return failed(t('chat_note.no_record')) },
  get fail_no_session() { return again(t('chat_note.no_session')) },
  get fail_session_owned() { return failed(t('chat_note.session_owned')) },
  get fail_online() { return again(t('chat_note.online')) },
  get fail_folder_gone() { return again(t('chat_note.folder_gone')) },
  get fail_folder_blocked() { return again(t('chat_note.folder_blocked')) },
  get fail_no_pi() { return again(t('chat_note.no_pi')) },
  get fail_unseen() { return again(t('chat_note.unseen')) },
  get fail_pi_never_talked() { return again(t('chat_note.pi_never_talked')) },
}

const isEventCode = code => code === 'op_failed' || code.startsWith('handover_') || code.startsWith('fail_')

export const isChatNote = m => typeof m?.kind === 'string' && m.kind.startsWith('sys:')

export function chatNoteEntry({ kind, body, nick, rid, t }) {
  const code = kind.slice(4)
  const event = isEventCode(code) ? true : undefined
  if (!Object.hasOwn(CHAT_NOTE_TEXT, code)) return tableRecordRow('chat_note_unknown', { text: String(body ?? '') }, { rid, t, event })
  if (code.startsWith('ask_')) return tableRecordRow('chat_note_ask', { text: CHAT_NOTE_TEXT[code] }, { rid, t, event })
  return tableRecordRow('chat_note_event', { peer: plain(nick), text: CHAT_NOTE_TEXT[code] }, { rid, t, event })
}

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
