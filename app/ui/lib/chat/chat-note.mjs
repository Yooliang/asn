// 一對一對話裡的系統小字（#3066）：後台寄來、kind 是 sys:<代碼> 的信，畫成灰色小字（k:'sys'），兩邊裝置都看得到。
// 只認 kind，不比對內文。因為是 k:'sys'：不算未讀、不跳提示、清單預覽與排序不看它。
import { BOX_TEXT } from '../notice/ask-box.mjs'
import { routeMail } from '../partner/routing.mjs'
import { plain } from './text.mjs'
import { t } from '../i18n/t.mjs'
import { tableRecordRow } from '../notice/notify-sinks.mjs'

const failed = reason => `：沒有成功：${reason}`
const again = reason => `${failed(reason)}，再按一次就會重試`

// 代碼清單（前端唯一一處；後台那一處是 relay.chat_note_text）：夥伴名字後面接的那一句；ask_ 開頭的整句就是它，不接名字
export const CHAT_NOTE_TEXT = {
  handover_ok: ' 已換班，新視窗接手了。',
  handover_noshow: ' 換班未完成：舊視窗已關閉，新視窗沒有出現。',
  handover_kept: ' 沒有換班，舊視窗還在。',
  ask_allowed: BOX_TEXT.allowed,
  ask_allowed_always: BOX_TEXT.allowedAlways,
  ask_denied: BOX_TEXT.denied,
  op_failed: '：沒有成功',
  fail_consent: failed('這台電腦沒有開啟「允許我的其他設備替你的電腦開新夥伴」'),
  fail_protected: failed('ASN 通知與 ASN 自己的視窗不能操作'),
  fail_unsupported: failed('這類夥伴不支援這個操作'),
  fail_no_window: failed('找不到這位夥伴的視窗，可能已經關閉了。如果它還在，稍後再操作一次。'),
  fail_unknown_partner: failed('ASN 找不到這位夥伴，可能已經關閉了。如果它還在，稍後再操作一次。'),
  fail_no_partner_id: failed('找不到這個操作要對哪一位夥伴做，沒辦法執行。請回到夥伴頁，從那位夥伴身上重新操作一次。'),
  fail_many_windows: failed('這位夥伴對到不只一個視窗，無法確定是哪一個，請先在電腦上處理'),
  fail_pi_gone: failed('找不到這個 pi 視窗（可能已經關了）'),
  fail_no_worker: failed('找不到這個工作者'),
  fail_not_paired: failed('這個視窗剛開不久，這台電腦還沒和後台對上號，暫時不能從手機操作，請先在電腦上處理'),
  fail_partner_gone: failed('這位夥伴的視窗目前沒有開著'),
  fail_list_busy: again('這台電腦還在整理夥伴名單，請稍後再試'),
  fail_asn_old: failed('這台電腦的 ASN 版本比較舊，請先更新再喚醒'),
  fail_busy: again('這個視窗正在處理上一個操作，請稍後再試'),
  fail_window_changed: again('這個視窗在等待期間換了，請重新操作'),
  fail_same_name: failed('新名字和目前的一樣'),
  get fail_same_name_now() { return failed(t('codex.same_name')) },
  get fail_name_taken() { return failed(t('codex.name_taken')) },
  fail_name_rule: failed('新名字不合規則'),
  fail_bad_model: failed('模型名稱不合法'),
  fail_no_record: failed('找不到原本的對話紀錄，只能開新的夥伴'),
  fail_no_session: failed('這位夥伴沒有可接回的對話，只能開新的夥伴'),
  fail_session_owned: failed('這位夥伴的對話在這台電腦上屬於另一位夥伴，不能接回，請改開一位新夥伴'),
  get fail_online() { return failed(t('codex.online')) },
  get fail_folder_gone() { return failed(t('codex.folder_gone')) },
  fail_folder_blocked: failed('原本的工作資料夾不在這台電腦允許的清單內，不能從遠端喚醒'),
  fail_no_pi: failed('這台電腦的啟動設定裡沒有 pi，無法喚醒'),
  fail_unseen: again('暫時讀不到這段對話有沒有開著，沒有開新夥伴（持續如此請到那台電腦檢查）'),
  fail_pi_never_talked: failed('這段對話還沒講過話，pi 沒有留下紀錄檔（pi 要等第一句話才會存檔），沒有東西可以接回；請開新的夥伴'),
  get fail_model_not_found() { return t('chat.note_model_not_found') },
  get fail_model_no_key() { return t('chat.note_model_no_key') },
  get fail_model_ambiguous() { return t('chat.note_model_ambiguous') },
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
