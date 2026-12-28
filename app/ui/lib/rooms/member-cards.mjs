import { isPartnerId } from '../partner-id.mjs'

export const CARDS_FOR_YOUR_AI = '對你的 AI 還有幾張'
export const CARD_GRANT_NOTE = '卡片不會自動補，用完要你補；想讓這位暫時不能用你的 AI，就選「直接改成」改成 0 張。'
export const CARDS_LOAD_FAILED = '讀不到成員還有幾張卡，晚點再打開看看。'
export const CARD_GRANT = '補卡'
export const CARD_KIND_TEXT = Object.freeze({ ask: '詢問卡', exec: '執行卡' })
export const CARD_MODE_TEXT = Object.freeze({ add: '加上', set: '直接改成' })

const KEY_RE = /^x:[0-9a-f-]{36}$/
const count = v => (Number.isInteger(v) && v >= 0 ? v : null)
export const shownCount = v => (v === null || v === undefined ? '讀不到' : `${v} 張`)

export function memberCards(notes) {
  const out = {}
  for (const n of Array.isArray(notes) ? notes : []) {
    if (!n || typeof n.key !== 'string' || !KEY_RE.test(n.key) || !Array.isArray(n.cards)) continue
    const rows = n.cards
      .filter(c => c && isPartnerId(c.partner_id))
      .map(c => ({ partnerId: c.partner_id, ai: typeof c.ai === 'string' ? c.ai : '', name: String(c.name ?? '').trim() || 'AI', ask: count(c.ask), exec: count(c.exec) }))
    if (rows.length) out[n.key] = rows
  }
  return out
}

export function memberNotes(notes) {
  const out = {}
  for (const n of Array.isArray(notes) ? notes : []) {
    if (!n || typeof n.key !== 'string' || !KEY_RE.test(n.key) || n.invited_by_me !== true) continue
    out[n.key] = { invitedByMe: true, aiNote: typeof n.ai_note === 'string' ? n.ai_note : '' }
  }
  return out
}

export const cardRowText = c => `${c.name}：詢問 ${shownCount(c.ask)}、執行 ${shownCount(c.exec)}`
export const grantTitle = g => `幫 ${g.who} 補 ${g.aiName} 的卡`

export function grantProblem(g) {
  if (!g) return ''
  const raw = String(g.count ?? '').trim()
  if (!raw) return '請填張數。'
  if (/^-/.test(raw)) return '張數不能是負的。'
  if (!/^[0-9]+$/.test(raw)) return '張數要填整數。'
  if (g.mode !== 'set' && Number(raw) < 1) return '至少補 1 張；要改成 0 張，請選「直接改成」。'
  return ''
}

export const grantBody = (room, g) => ({ room, member: g.ref, ai: g.partnerId, kind: g.kind, count: Number(String(g.count).trim()), set: g.mode === 'set', client_id: g.clientId })

export function grantDoneText(g, res) {
  const left = count(res?.remaining)
  if (res?.repeat === true && (res.kind !== g.kind || res.count !== Number(g.count) || (g.mode === 'set' && left !== res.count))) {
    return `剛才那次其實已經補好了，${g.who} 對 ${g.aiName} 的${CARD_KIND_TEXT[res.kind]}那時是 ${shownCount(left)}。這次改的沒有再補，要改請再按一次「${CARD_GRANT}」。`
  }
  return left === null ? `已幫 ${g.who} 補好 ${g.aiName} 的${CARD_KIND_TEXT[g.kind]}。` : `${g.who} 對 ${g.aiName} 的${CARD_KIND_TEXT[g.kind]}現在有 ${left} 張。`
}

export function withAiLabels(cards, members) {
  const label = new Map((Array.isArray(members) ? members : []).filter(m => m?.kind === 'ai').map(m => [m.ref, m.label]))
  return Object.fromEntries(Object.entries(cards).map(([k, rows]) => [k, rows.map(r => (label.get(r.ai) ? { ...r, name: label.get(r.ai) } : r))]))
}
