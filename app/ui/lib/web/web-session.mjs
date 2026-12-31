import { getLocal, setLocal } from '../settings/local-prefs.mjs'
import { base64Bytes } from './web-attach.mjs'

export const WEB_DEVICE_KEY = 'asnWebDevice'
export const WEB_DEVICE_PATTERN = /^[A-Za-z0-9_-]{16,64}$/
export const WEB_DEVICE_LENGTH = 32
const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-'

export const newWebDeviceId = (random = globalThis.crypto) => Array.from(random.getRandomValues(new Uint8Array(WEB_DEVICE_LENGTH)), n => ALPHABET[n % ALPHABET.length]).join('')

function claimsOfToken(token) {
  const parts = typeof token === 'string' ? token.split('.') : []
  if (parts.length !== 3) return null
  const padded = parts[1].replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(parts[1].length / 4) * 4, '=')
  return JSON.parse(new TextDecoder().decode(base64Bytes(padded)))
}

export function emailOfToken(token) {
  const claims = claimsOfToken(token)
  return typeof claims?.email === 'string' ? claims.email : ''
}

export function accountOfToken(token) {
  const claims = claimsOfToken(token)
  return typeof claims?.sub === 'string' && claims.sub ? claims.sub : emailOfToken(token)
}

export function loginOfToken(token) {
  const claims = claimsOfToken(token)
  return typeof claims?.session_id === 'string' ? claims.session_id : ''
}

export function createWebSession({ storage = undefined, random = globalThis.crypto } = {}) {
  let device = null
  let token = ''
  const watchers = new Set()
  const notify = () => { for (const fn of [...watchers]) fn(token !== '') }
  return {
    deviceId() {
      if (device) return device
      const saved = getLocal(WEB_DEVICE_KEY, storage)
      device = saved && WEB_DEVICE_PATTERN.test(saved) ? saved : newWebDeviceId(random)
      if (device !== saved) setLocal(WEB_DEVICE_KEY, device, storage)
      return device
    },
    token: () => token,
    signedIn: () => token !== '',
    setToken(value) { token = typeof value === 'string' ? value : ''; notify() },
    clearToken() { token = ''; notify() },
    onChange(fn) { watchers.add(fn); return () => watchers.delete(fn) },
  }
}

export const webSession = createWebSession()
