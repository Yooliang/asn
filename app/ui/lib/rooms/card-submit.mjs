import { t } from '../i18n/t.mjs'
import { oneLine } from '../chat/text.mjs'
import { CARD_EMPTY_TEXT, safeLabel } from './groups.mjs'

export const CARD_SUBMIT_TEXT = Object.freeze({
  get yes() { return t('card_submit.yes') },
  get no() { return t('common.not_now') },
  get ok() { return t('card_submit.ok') },
  get task() { return t('card_submit.task') },
  get use() { return t('card_submit.use') },
})

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const cardsOf = v => (Number.isInteger(v) && v > 0 ? v : 0)
const aiNameOf = req => oneLine(safeLabel(req?.ai_name)) || t('card_submit.this_ai')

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
    title: t('card_submit.title', { name }),
    summary: oneLine(req?.summary),
    use: can ? t('card_submit.use_left', { left: exec - 1 }) : t('card_submit.use_none'),
    note: t('card_submit.note', { yes: CARD_SUBMIT_TEXT.yes, no: CARD_SUBMIT_TEXT.no, name }),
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
