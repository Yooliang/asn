import { STATE, hasLoginPhone } from '../device/device-state.mjs'
import { ENTRY_TEXT } from './auth-words.mjs'

const NEEDS_AUTH = Object.freeze([STATE.LOGGED_OUT, STATE.INSTALLED_LOGGED_OUT, STATE.LOGIN_FAILED])
const HIDDEN = Object.freeze({ show: false, enabled: false, reason: '', route: '', label: '' })

export const claudeStateOf = dev => [...(dev?.vendors ?? []), ...(dev?.missing ?? [])].find(v => v.key === 'claude')?.state ?? ''

export const authRouteOf = dev => (hasLoginPhone(dev?.caps) ? 'device' : 'legacy')

export function reloginAskRoute({ kind, dev, api } = {}) {
  if (kind === 'local') return 'confirm'
  if (api?.supported?.() !== true) return 'auth-page'
  if (authRouteOf(dev) === 'legacy' && api.legacy === false) return 'confirm'
  return 'drawer'
}

export async function pressReloginAsk(value, { api, devOf, confirm, drawer, authPage, show }) {
  const node = String(value?.node ?? '')
  const kind = value?.kind === 'local' ? 'local' : 'remote'
  const dev = devOf(node)
  const to = reloginAskRoute({ kind, dev, api })
  if (to === 'confirm') return confirm(node, kind)
  if (to === 'auth-page') return authPage(node)
  drawer({ node, label: String(value?.label ?? ''), account: String(value?.account ?? ''), route: authRouteOf(dev) })
  try { await show() } catch (e) { console.info('[ASN] 開了授權抽屜，但主視窗沒叫到前面', String(e?.message ?? e)) }
}

export const localReloginOf = (dev, account) => dev?.self === true && dev.phone !== true && dev.cloud !== true && account?.loginFailed === true && [...(dev.vendors ?? [])].find(v => v.key === 'claude')?.relogin?.kind === 'local'

export const localReloginRowOf = (dev, account) => localReloginOf(dev, account) && [...(dev.vendors ?? [])].find(v => v.key === 'claude').accounts.find(a => a.loginFailed === true)?.email === account.email

export function authEntryOf(dev, { supported = true, legacy = true, account = null } = {}) {
  if (localReloginOf(dev, account)) return { show: true, enabled: true, reason: '', route: 'local', label: ENTRY_TEXT.rowButton }
  if (!dev || dev.self === true || dev.phone === true || dev.cloud === true) return HIDDEN
  const state = claudeStateOf(dev)
  const row = account !== null
  const failed = row && account.loginFailed === true
  const online = dev.online === true && dev.asnOnline === true
  const caps = hasLoginPhone(dev.caps)
  const another = !row && supported && caps && state === STATE.LOGGED_IN
  const label = row ? ENTRY_TEXT.rowButton : another ? ENTRY_TEXT.anotherButton : ENTRY_TEXT.newButton
  const wanted = row || another || NEEDS_AUTH.includes(state) || state === STATE.NOT_INSTALLED
  if (!wanted) return HIDDEN
  const grey = reason => (row && !failed ? HIDDEN : { show: true, enabled: false, reason, route: '', label })
  if (dev.authState?.phase === 'pending') return { show: true, enabled: false, reason: dev.authState.text, route: '', label }
  if (!supported) return grey(ENTRY_TEXT.desktop)
  if (!online) return grey(ENTRY_TEXT.offline)
  if (state === STATE.NOT_INSTALLED) return grey(ENTRY_TEXT.notInstalled)
  if (caps) return { show: true, enabled: true, reason: '', route: 'device', label }
  if (failed) return legacy ? { show: true, enabled: true, reason: '', route: 'legacy', label } : grey(ENTRY_TEXT.desktop)
  return grey(ENTRY_TEXT.noCaps)
}
