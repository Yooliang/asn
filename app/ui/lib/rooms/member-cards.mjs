export const CARD_MAX = 99
export const CARDS_FOR_YOUR_AI = '對你的 AI 還有幾張'
export const CARD_GRANT_NOTE = '卡片不會自動補，用完要你補；想讓這位只能看，就把張數補成 0。'
export const CARDS_LOAD_FAILED = '讀不到成員還有幾張卡，晚點再打開看看。'
export const CARD_GRANT = '補卡'
export const CARD_KIND_TEXT = Object.freeze({ ask: '詢問卡', exec: '執行卡' })
export const CARD_MODE_TEXT = Object.freeze({ add: '加上', set: '直接改成' })

const KEY_RE = /^x:[0-9a-f-]{36}$/
const PARTNER_RE = /^p_[0-9a-f]{20}$/
const count = v => (Number.isInteger(v) && v >= 0 ? v : null)
const shown = v => (v === null ? '?' : String(v))

export function memberCards(notes) {
  const out = {}
  for (const n of Array.isArray(notes) ? notes : []) {
    if (!n || typeof n.key !== 'string' || !KEY_RE.test(n.key) || !Array.isArray(n.cards)) continue
    const rows = n.cards
      .filter(c => c && typeof c.partner_id === 'string' && PARTNER_RE.test(c.partner_id))
      .map(c => ({ partnerId: c.partner_id, name: String(c.name ?? '').trim() || 'AI', ask: count(c.ask), exec: count(c.exec) }))
    if (rows.length) out[n.key] = rows
  }
  return out
}

export const cardRowText = c => `${c.name}：詢問 ${shown(c.ask)} 張、執行 ${shown(c.exec)} 張`
export const grantTitle = g => `幫 ${g.who} 補 ${g.aiName} 的卡`

export function grantProblem(g) {
  if (!g) return ''
  const raw = String(g.count ?? '').trim()
  if (!raw) return '請填張數。'
  if (!/^[0-9]+$/.test(raw)) return '張數要填整數。'
  const n = Number(raw)
  if (g.mode === 'set') return n > CARD_MAX ? `最多只能改成 ${CARD_MAX} 張。` : ''
  if (n < 1) return '至少補 1 張；要改成 0 張，請選「直接改成」。'
  const now = g.kind === 'exec' ? g.exec : g.ask
  if (Number.isInteger(now) && now + n > CARD_MAX) return `補完會超過 ${CARD_MAX} 張，最多再補 ${Math.max(CARD_MAX - now, 0)} 張。`
  return n > CARD_MAX ? `一次最多補 ${CARD_MAX} 張。` : ''
}

export const grantBody = (room, g) => ({ room, member: g.ref, ai: g.partnerId, kind: g.kind, count: Number(String(g.count).trim()), set: g.mode === 'set' })

export function grantDoneText(g, res) {
  const left = count(res?.remaining)
  return left === null ? `已幫 ${g.who} 補好 ${g.aiName} 的${CARD_KIND_TEXT[g.kind]}。` : `${g.who} 對 ${g.aiName} 的${CARD_KIND_TEXT[g.kind]}現在有 ${left} 張。`
}
