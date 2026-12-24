// 群組對話頂端的「N 人離線」（#1460）：電腦頂部與手機名牌頭共用這一份。純函式，node 與瀏覽器都能跑。
// 資料來源是群組既有的成員清單（後台成員清單多帶的 online 欄位，與 speakerStates 同一來源），不另外查任何東西。
import { t } from '../i18n/t.mjs'
import { isAiMember, safeLabel, speakerLabels } from './groups.mjs'

/**
 * 成員清單 → 目前離線的成員 [{ key, label }]（照清單順序，同名第二位起加「（2）」）。key＝成員鍵（點了跳一對一用，#1515）
 * - 只有 AI 視窗有在線狀態（真人沒有這個欄位），所以只有 AI 會被算成離線。
 * - 自己本人（mine 的真人身分）不算：自己開著這個畫面就是在線，也沒有狀態可言。
 *   自己名下的 AI 視窗仍然算：它關了就是真的沒人回話，使用者最需要知道。
 * - 後台沒給 online 欄位（舊後台）＝當在線，不算離線；讀不到成員（不是陣列）＝空名單，不報錯。
 */
export function offlineNames(members) {
  const list = (Array.isArray(members) ? members : []).filter(m => m && typeof m === 'object' && typeof m.key === 'string' && m.key)
  const labels = speakerLabels([], list)
  const out = []
  for (const m of list) {
    if (!isAiMember(m) || m.online !== false) continue
    out.push({ key: m.key, label: safeLabel(labels.get(m.key)) || t('group_head.unknown') })
  }
  return out
}

export function quotaOutNames(members) {
  const list = (Array.isArray(members) ? members : []).filter(m => m && typeof m === 'object' && typeof m.key === 'string' && m.key)
  const labels = speakerLabels([], list)
  const out = []
  for (const m of list) {
    if (!isAiMember(m) || m.quota_out !== true || m.online === false) continue
    out.push({ key: m.key, label: safeLabel(labels.get(m.key)) || t('group_head.unknown'), reason: 'quota' })
  }
  return out
}

export const roomHeadList = friend => [
  ...(Array.isArray(friend?.offline) ? friend.offline : []),
  ...(Array.isArray(friend?.quotaOut) ? friend.quotaOut : []),
]

const HEAD_TEXT = Object.freeze({
  offline: { count: n => t('group_head.offline_count', { count: n }), get title() { return t('group_head.offline_title') }, get menu() { return t('group_head.offline_menu') } },
  quota: { count: n => t('group_head.quota_count', { count: n }), get title() { return t('group_head.quota_title') }, get menu() { return t('group_head.quota_menu') } },
  both: { get title() { return t('group_head.both_title') }, get menu() { return t('group_head.both_menu') }, get offlineTag() { return t('group_head.offline_tag') }, get quotaTag() { return t('group_head.quota_tag') } },
})

export function offlineView(list0) {
  const items = (Array.isArray(list0) ? list0 : [])
    .map(n => (typeof n === 'string' ? { key: '', label: n } : n && typeof n.label === 'string' ? { key: typeof n.key === 'string' ? n.key : '', label: n.label, quota: n.reason === 'quota' } : null))
    .filter(n => n && n.label)
  if (!items.length) return null
  const out = items.filter(n => !n.quota), quota = items.filter(n => n.quota)
  const both = out.length > 0 && quota.length > 0
  const kind = both ? 'both' : quota.length ? 'quota' : 'offline'
  const rows = [...out, ...quota].map(n => (both ? { key: n.key, label: t('group_head.tagged', { name: n.label, tag: n.quota ? HEAD_TEXT.both.quotaTag : HEAD_TEXT.both.offlineTag }) } : { key: n.key, label: n.label }))
  const lines = both ? [t('group_head.first_of_two', { first: HEAD_TEXT.offline.count(out.length) }), HEAD_TEXT.quota.count(quota.length)] : [HEAD_TEXT[kind].count(items.length)]
  const label = lines.join('')
  const text = HEAD_TEXT[kind]
  return { count: items.length, names: rows.map(n => n.label), items: rows, label, lines, aria: t('group_head.aria', { label }), title: text.title, menu: text.menu }
}
