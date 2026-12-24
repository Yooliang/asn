import { t } from '../i18n/t.mjs'
import { codedText, msgOf } from '../notice/plain-errors.mjs'

export const DEFAULT_NAME = '雲端代理'
export const POLL_MS = 20000
export const KEY_ENV = 'ASN_RELAY_KEY'
export const CLOUD_SKILL_URL = 'https://relay.myasn.app/skill/asn-cloud-agent.md'

export function startCloudPoll({ load, screen = null, ms = POLL_MS, every = setInterval, cancel = clearInterval }) {
  let missed = false, stopped = false
  const id = every(async () => {
    missed = false
    if (screen) {
      await screen.refresh?.()
      if (stopped) return
      if (!screen.visible()) { missed = true; return }
    }
    void load()
  }, ms)
  const off = screen?.onVisibility(() => {
    if (stopped || !missed || !screen.visible()) return
    missed = false
    void load()
  })
  return () => { stopped = true; cancel(id); if (typeof off === 'function') off() }
}

export const cloudErrorText = e => codedText(e) || msgOf(e).trim() || t('common.failed_retry')

export function cleanName(raw) {
  const s = String(raw ?? '').trim()
  const n = [...s].length
  return n >= 1 && n <= 40 && !/[\u0000-\u001f\u007f-\u009f]/.test(s) ? s : ''
}

export function agoText(iso, now = Date.now()) {
  const at = Date.parse(iso ?? '')
  if (!Number.isFinite(at)) return ''
  const s = Math.max(0, Math.round((now - at) / 1000))
  if (s < 60) return t('ago.just_now')
  if (s < 3600) return t('ago.minutes', { count: Math.floor(s / 60) })
  if (s < 86400) return t('ago.hours', { count: Math.floor(s / 3600) })
  return t('ago.days', { count: Math.floor(s / 86400) })
}

export function rowView(n, now = Date.now()) {
  const name = typeof n?.name === 'string' && n.name ? n.name : DEFAULT_NAME
  if (!n?.last_seen_at) return { id: n?.id ?? '', name, state: 'waiting', status: t('cloud_agent.waiting'), title: t('cloud_agent.waiting_tip') }
  if (n.online === true) return { id: n.id, name, state: 'online', status: t('cloud_agent.online'), title: '' }
  const ago = agoText(n.last_seen_at, now)
  return { id: n.id, name, state: 'offline', status: ago ? t('cloud_agent.last_online', { ago }) : t('group_head.offline_tag'), title: '' }
}

export function rowsFromList(res, now = Date.now()) {
  return (Array.isArray(res?.nodes) ? res.nodes : []).filter(n => n && typeof n.id === 'string' && n.id).map(n => rowView(n, now))
}

export const joined = (rows, id) => rows.some(r => r.id === id && r.state !== 'waiting')
