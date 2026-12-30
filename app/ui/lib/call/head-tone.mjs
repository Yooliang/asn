import { isDisplayOnly } from '../partner/display-only.mjs'
import { warnKindOf } from '../partner/partner-status.mjs'
import { t } from '../i18n/t.mjs'

/** 標題列色調：忙碌＝'busy'（疊黃色半透明）、離線＝'offline'（疊灰色半透明），其餘（線上、暫離）＝'normal'。 */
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
  return agy ? t('partner_login.note_agy', say) : t('partner_login.note', say)
}

export function warnKind(status, { hideBusy = false } = {}) {
  const kind = warnKindOf(status)   // 對照在 partner-status.mjs（唯一一份）
  if (kind === 'status' && status === 'busy' && hideBusy) return null
  return kind
}
