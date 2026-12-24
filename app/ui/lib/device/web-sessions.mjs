import { t } from '../i18n/t.mjs'
import { agoText } from '../account/cloud-invite.mjs'
import { stripCode } from '../notice/err-head.mjs'
import { codedText, msgOf, plainChineseError } from '../notice/plain-errors.mjs'
import { trimmed as str } from '../core/value.mjs'
import { webSessionsApi } from '../core/tauri.mjs'

export const WEB_SESSIONS_TEXT = Object.freeze({
  get title() { return t('web_sessions.title') },
  get current() { return t('web_sessions.current') },
  get empty() { return t('web_sessions.empty') },
  get refresh() { return t('common.refresh') },
  get logout() { return t('web_sessions.logout') },
  get logoutAll() { return t('web_sessions.logout_all') },
  askOne: label => t('web_sessions.ask_single', { label }),
  get askAll() { return t('web_sessions.ask_all') },
  get unknownBrowser() { return t('web_sessions.unknown_browser') },
  lastSeen: ago => (ago ? t('web_sessions.last_seen', { ago }) : ''),
  doneOne: label => t('web_sessions.done_single', { label }),
  doneAll: count => (count > 0 ? t('web_sessions.done_all', { count }) : t('web_sessions.none_to_sign_out')),
  get readFailed() { return t('web_sessions.read_failed') },
  get failed() { return t('web_sessions.failed') },
})

export const ALL_KEY = '*'

const INTERNAL_DETAIL = /\bHTTP\b|\b\d{3}\b|\b[a-z]+_[a-z_]+\b|\[[a-z]+:[a-z_]+\]|[A-Za-z]{3,}Error|\bundefined\b|\bnull\b/i

export function sessionsView(raw, now = Date.now()) {
  const list = Array.isArray(raw?.sessions) ? raw.sessions : []
  return list
    .filter(s => s && typeof s.node === 'string' && s.node && !s.signed_out_at)
    .map(s => ({
      node: s.node,
      label: str(s.browser) || WEB_SESSIONS_TEXT.unknownBrowser,
      current: s.current === true,
      lastText: WEB_SESSIONS_TEXT.lastSeen(agoText(s.last_seen_at, now)),
    }))
}

export const sessionRowOf = r => ({
  d: { key: r.node, label: r.current ? `${r.label}${WEB_SESSIONS_TEXT.current}` : r.label, self: true, online: true, hidden: false, reportTag: '' },
  line: r.lastText,
  label: r.label,
  current: r.current,
})

export const plainError = (e, fallback) => {
  const said = codedText(e)
  if (said) return said
  const plain = plainChineseError(stripCode(msgOf(e)), fallback)
  return INTERNAL_DETAIL.test(plain) ? fallback : plain
}

export const newWebSessionsState = () => ({ raw: null, busy: '', ask: '', error: '', note: '' })

export function createWebSessions({ state, api = webSessionsApi, log = console.info, now = () => Date.now() }) {
  const view = () => sessionsView(state.raw, now())
  const text = plainError
  async function load() {
    if (state.busy) return false
    state.busy = 'load'; state.error = ''
    try {
      state.raw = await api.list()
      return true
    } catch (e) {
      log('[ASN] 讀不到網頁登入清單', msgOf(e))
      state.error = text(e, WEB_SESSIONS_TEXT.readFailed)
      return false
    } finally { state.busy = '' }
  }
  const ask = key => { if (state.busy) return; state.ask = key; state.error = ''; state.note = '' }
  const cancel = () => { state.ask = '' }
  async function run(key, call, done) {
    if (state.busy || state.ask !== key) return false
    state.busy = key; state.error = ''; state.note = ''
    try {
      done(await call())
    } catch (e) {
      log('[ASN] 登出網頁沒成功', msgOf(e))
      state.error = text(e, WEB_SESSIONS_TEXT.failed)
      state.busy = ''; state.ask = ''
      return false
    }
    state.busy = ''; state.ask = ''
    await load()
    return true
  }
  const logout = node => {
    const label = view().find(r => r.node === node)?.label ?? WEB_SESSIONS_TEXT.unknownBrowser
    return run(node, () => api.logout(node), () => { state.note = WEB_SESSIONS_TEXT.doneOne(label) })
  }
  const logoutAll = () => run(ALL_KEY, () => api.logoutAll(), r => { state.note = WEB_SESSIONS_TEXT.doneAll(Number.isFinite(r?.count) ? r.count : 0) })
  return { view, load, ask, cancel, logout, logoutAll }
}
