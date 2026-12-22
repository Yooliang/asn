import { oneLine } from '../chat/text.mjs'
import { CARD_EMPTY_TEXT, safeLabel } from './groups.mjs'

export const CARD_SUBMIT_TEXT = Object.freeze({ yes: '送出執行卡', no: '先不要', task: '要做的事', use: '會用掉' })

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const cardsOf = v => (Number.isInteger(v) && v > 0 ? v : 0)
const aiNameOf = req => oneLine(safeLabel(req?.ai_name)) || 'AI'

export function nextCardRequest(list, seen = new Set(), now = Date.now()) {
  for (const r of Array.isArray(list) ? list : []) {
    if (!UUID_RE.test(String(r?.id ?? '')) || seen.has(r.id)) continue
    if (!oneLine(r.summary)) continue
    const until = Date.parse(r.expires_at)
    if (Number.isFinite(until) && until <= now) continue
    return r
  }
  return null
}

export function cardSubmitView(req) {
  const name = aiNameOf(req)
  const exec = cardsOf(req?.exec)
  const can = exec > 0
  return {
    id: String(req?.id ?? ''),
    title: `${name}想幫你做這件事`,
    summary: oneLine(req?.summary),
    use: can ? `1 張執行卡（送出後剩 ${exec - 1} 張）` : '1 張執行卡（目前沒有）',
    note: `送出後${name}就會動手；需要問主人的，${name}會自己去問。沒送出就不會做。`,
    canSubmit: can,
    reason: can ? '' : CARD_EMPTY_TEXT,
  }
}

export function roomCardBridge({ hub, id, emit, ref }) {
  const cardAsk = ref(null)
  const cardBusy = ref(false)
  const cardErr = ref('')
  hub.subscribe('asn:room', p => {
    if (p?.id !== id) return
    cardAsk.value = p.cardAsk ?? null
    cardBusy.value = p.cardBusy === true
    cardErr.value = typeof p.cardErr === 'string' ? p.cardErr : ''
  })
  return {
    cardAsk, cardBusy, cardErr,
    cardSubmit: (reqId, submit) => { cardBusy.value = true; emit('asn:cmd', { op: 'group-card-submit', id, reqId, submit: submit === true }) },
    cardSkip: reqId => { cardAsk.value = null; emit('asn:cmd', { op: 'group-card-skip', id, reqId }) },
  }
}
