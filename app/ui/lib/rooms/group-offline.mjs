import { isAiMember, shownLabel, speakerLabels } from './groups.mjs'

export function offlineNames(members) {
  const list = (Array.isArray(members) ? members : []).filter(m => m && typeof m === 'object' && typeof m.key === 'string' && m.key)
  const labels = speakerLabels([], list)
  const out = []
  for (const m of list) {
    if (!isAiMember(m) || m.online !== false) continue
    out.push({ key: m.key, label: shownLabel(m.display_label, labels.get(m.key)) || '未知的成員' })
  }
  return out
}

export function quotaOutNames(members) {
  const list = (Array.isArray(members) ? members : []).filter(m => m && typeof m === 'object' && typeof m.key === 'string' && m.key)
  const labels = speakerLabels([], list)
  const out = []
  for (const m of list) {
    if (!isAiMember(m) || m.quota_out !== true || m.online === false) continue
    out.push({ key: m.key, label: shownLabel(m.display_label, labels.get(m.key)) || '未知的成員', reason: 'quota' })
  }
  return out
}

export const roomHeadList = friend => [
  ...(Array.isArray(friend?.offline) ? friend.offline : []),
  ...(Array.isArray(friend?.quotaOut) ? friend.quotaOut : []),
]

const HEAD_TEXT = Object.freeze({
  offline: { count: n => `${n} 人離線`, title: '目前沒有連線的成員', menu: '離線的成員' },
  quota: { count: n => `${n} 人額度用完`, title: '額度用完、暫時不會回應的成員', menu: '額度用完的成員' },
  both: { title: '沒有連線或額度用完的成員', menu: '離線或額度用完的成員', offlineTag: '離線', quotaTag: '額度用完' },
})

export function offlineView(list0) {
  const items = (Array.isArray(list0) ? list0 : [])
    .map(n => (typeof n === 'string' ? { key: '', label: n } : n && typeof n.label === 'string' ? { key: typeof n.key === 'string' ? n.key : '', label: n.label, quota: n.reason === 'quota' } : null))
    .filter(n => n && n.label)
  if (!items.length) return null
  const out = items.filter(n => !n.quota), quota = items.filter(n => n.quota)
  const both = out.length > 0 && quota.length > 0
  const kind = both ? 'both' : quota.length ? 'quota' : 'offline'
  const rows = [...out, ...quota].map(n => (both ? { key: n.key, label: `${n.label}（${n.quota ? HEAD_TEXT.both.quotaTag : HEAD_TEXT.both.offlineTag}）` } : { key: n.key, label: n.label }))
  const lines = both ? [`${HEAD_TEXT.offline.count(out.length)}、`, HEAD_TEXT.quota.count(quota.length)] : [HEAD_TEXT[kind].count(items.length)]
  const label = lines.join('')
  const text = HEAD_TEXT[kind]
  return { count: items.length, names: rows.map(n => n.label), items: rows, label, lines, aria: `${label}，查看是哪幾位`, title: text.title, menu: text.menu }
}
