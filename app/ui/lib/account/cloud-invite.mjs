import { msgOf } from '../notice/plain-errors.mjs'

export const DEFAULT_NAME = '雲端代理'
export const POLL_MS = 20000
export const KEY_ENV = 'ASN_RELAY_KEY'
export const NETWORK_KEY_NOTE = '平台有「網路密鑰」時，存成網路密鑰：主機填 ASN 後端的主機，標頭名填 x-relay-key，由平台代帶，代理讀不到密碼。'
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

export const cloudErrorText = e => msgOf(e).trim() || '沒有成功，請再試一次'

export function cleanName(raw) {
  const s = String(raw ?? '').trim()
  const n = [...s].length
  return n >= 1 && n <= 40 && !/[\u0000-\u001f\u007f-\u009f]/.test(s) ? s : ''
}

export function agoText(iso, now = Date.now()) {
  const t = Date.parse(iso ?? '')
  if (!Number.isFinite(t)) return ''
  const s = Math.max(0, Math.round((now - t) / 1000))
  if (s < 60) return '不到 1 分鐘前'
  if (s < 3600) return `${Math.floor(s / 60)} 分鐘前`
  if (s < 86400) return `${Math.floor(s / 3600)} 小時前`
  return `${Math.floor(s / 86400)} 天前`
}

export function rowView(n, now = Date.now()) {
  const name = typeof n?.name === 'string' && n.name ? n.name : DEFAULT_NAME
  if (!n?.last_seen_at) return { id: n?.id ?? '', name, state: 'waiting', status: '等代理上線', title: '代理還沒有用金鑰連上來' }
  if (n.online === true) return { id: n.id, name, state: 'online', status: '在線', title: '' }
  const ago = agoText(n.last_seen_at, now)
  return { id: n.id, name, state: 'offline', status: ago ? `離線，最後上線：${ago}` : '離線', title: '' }
}

export function rowsFromList(res, now = Date.now()) {
  return (Array.isArray(res?.nodes) ? res.nodes : []).filter(n => n && typeof n.id === 'string' && n.id).map(n => rowView(n, now))
}

export const joined = (rows, id) => rows.some(r => r.id === id && r.state !== 'waiting')
