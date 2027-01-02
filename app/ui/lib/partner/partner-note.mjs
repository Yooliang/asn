import { t } from '../i18n/t.mjs'
import { UNKNOWN_PARTNER_PLAIN, notPairedYetText, partnerEngine } from './partner-ops.mjs'

export const NOTE_KEY = 'note'

export function noteMenuItems(friend, ctx = {}) {
  if (partnerEngine(friend) === 'cloud') return []
  const reason = friend?.partnerId ? '' : notPairedYetText(ctx)
  return [{ key: NOTE_KEY, label: t('partner.note_label'), ok: !reason, reason }]
}

export function withNoteItem(items, friend, ctx = {}) {
  const after = items.findIndex(i => i.key === 'info') + 1
  return [...items.slice(0, after), ...noteMenuItems(friend, ctx), ...items.slice(after)]
}

const pad = n => String(n).padStart(2, '0')
export function noteTime(at) {
  const d = new Date(at ?? NaN)
  return Number.isNaN(d.getTime()) ? '' : `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

export function noteErrorText(e) {
  const m = String(e?.message ?? e ?? '')
  if (/HTTP 404 ?partner_not_found/.test(m)) return UNKNOWN_PARTNER_PLAIN
  if (/HTTP 40[04]\b/.test(m)) return t('partner.note_not_yet')
  return t('partner.note_failed')
}

export async function readPartnerNote(api, partnerId) {
  try {
    const r = await api.partnerNote(partnerId)
    if (r?.partner_id !== partnerId) throw new Error('partner_note bad answer')
    const text = typeof r.note === 'string' ? r.note.trim() : ''
    return { state: 'ready', text, time: text ? noteTime(r.note_at) : '', why: '' }
  } catch (e) {
    console.info('[ASN] partner_note', String(e?.message ?? e))
    return { state: 'failed', text: '', time: '', why: noteErrorText(e) }
  }
}
