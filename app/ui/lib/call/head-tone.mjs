import { isDisplayOnly } from '../partner/display-only.mjs'
import { warnKindOf } from '../partner/partner-status.mjs'
import { vendorOfEngine } from '../partner/partner-vendor.mjs'
import { t } from '../i18n/t.mjs'

export function headTone(status, friend = null) {
  if (isDisplayOnly(friend)) return 'normal'
  return status === 'busy' ? 'busy' : status === 'offline' ? 'offline' : 'normal'
}

export function loginNote(friend) {
  const device = String(friend?.device ?? '').trim()
  const agy = /gemini|agy|antigravity/.test(`${friend?.engine ?? ''} ${friend?.agent ?? ''}`.toLowerCase())
  const say = {
    name: String(friend?.nick ?? '').trim() || t('partner_login.somebody'),
    place: device ? t('partner_login.place', { device }) : t('partner_login.somewhere'),
  }
  if (agy) return t('partner_login.note_agy', say)
  return vendorOfEngine(friend?.engine) === 'muse' ? t('partner_login.note_muse', say) : t('partner_login.note', say)
}

export function warnKind(status, { hideBusy = false } = {}) {
  const kind = warnKindOf(status)   // 對照在 partner-status.mjs（唯一一份）
  if (kind === 'status' && status === 'busy' && hideBusy) return null
  return kind
}
