import { oneLine } from '../chat/text.mjs'
import { CARD_EMPTY_TEXT, safeLabel } from './groups.mjs'

export const CARD_SUBMIT_TEXT = Object.freeze({ yes: '送出執行卡', no: '先不要', ok: '知道了', task: '要做的事', use: '會用掉' })

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const cardsOf = v => (Number.isInteger(v) && v > 0 ? v : 0)
const aiNameOf = req => oneLine(safeLabel(req?.ai_name)) || '這位 AI '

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

export function recallCards(st, id) {
  for (const [reqId, room] of Object.entries(st.cardLater ?? {})) if (room === id) delete st.cardLater[reqId]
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
    note: `按「${CARD_SUBMIT_TEXT.yes}」，${name}才會動手；按「${CARD_SUBMIT_TEXT.no}」就不做，也不扣卡。`,
    canSubmit: can,
    reason: can ? '' : CARD_EMPTY_TEXT,
  }
}

export function roomCardBridge({ hub, id, emit, ref }) {
  const roomCard = ref(null)
  hub.subscribe('asn:room', p => {
    if (p?.id === id) roomCard.value = p.cardView ?? null
  })
  const mark = patch => { if (roomCard.value) roomCard.value = { ...roomCard.value, ...patch } }
  return {
    roomCard,
    cardSubmit: (reqId, submit) => { mark({ busy: true }); emit('asn:cmd', { op: 'group-card-submit', id, reqId, submit: submit === true }) },
    cardSkip: reqId => { roomCard.value = null; emit('asn:cmd', { op: 'group-card-skip', id, reqId }) },
  }
}
