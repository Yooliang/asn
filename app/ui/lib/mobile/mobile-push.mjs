import { sinceMs } from '../core/paced-query.mjs'
import { t } from '../i18n/t.mjs'

export const PUSH_RETRY_MS = 15_000
export const PUSH_MAX_RETRY = 8
export const PUSH_UNREGISTER_MS = 5_000
export const PUSH_SYNC_MIN_MS = 60_000

export const PUSH_TEXT = {
  label: 'App 關著時也通知我',
  note: 'App 關著時，有新訊息會在手機上跳通知，只告訴你「有新訊息」，內容要打開 App 才看得到。',
  denied: '手機的通知權限是關的。要收到通知，請到手機的「設定」→「應用程式」→「ASN」→「通知」打開，再回到這裡。',
}

export function pushSettingView(state, on, stuck = false) {
  if (state !== 'ask' && state !== 'granted' && state !== 'denied') return { show: false, checked: false, note: '', denied: '' }
  return { show: true, checked: on === true, note: PUSH_TEXT.note, denied: on === true && state === 'denied' ? PUSH_TEXT.denied : on !== true && stuck ? t('push.off_waiting') : '' }
}

const TOKEN_RE = /^[A-Za-z0-9_:-]{32,1024}$/
export const isPushToken = t => typeof t === 'string' && TOKEN_RE.test(t)

export function createPushSync({ native, register, unregister, signedIn = () => true, enabled = () => true, onChange = () => {}, now = Date.now, setTimer = setTimeout, clearTimer = clearTimeout, log = () => {}, node = '', owed = { get: () => '', set: () => {} } }) {
  let lastTry = -Infinity, retries = 0, timer = 0, off = null, stopped = false, closing = false, stuck = false, registered = false
  const stopTimer = () => { clearTimer(timer); timer = 0 }
  const retryLater = () => {
    if (retries >= PUSH_MAX_RETRY || timer) return
    retries++
    timer = setTimer(() => { timer = 0; if (!stopped && signedIn() && enabled()) native.requestToken() }, PUSH_RETRY_MS)
  }
  async function onToken(token) {
    if (!isPushToken(token)) { registered = false; log('push: 權杖格式不對，不送'); return }
    try {
      await register(token)
      registered = true
      retries = 0; stopTimer()
      log('push: 已註冊')
    } catch (e) {
      registered = false
      const code = String(e?.message ?? e)
      if (code === 'not_ready') { log('push: 在線回報還沒成功，稍後再試'); retryLater() } else log('push: 註冊失敗')
    }
  }
  function onEvent(e) {
    if (!e || stopped) return
    if (e.t === 'perm') onChange()
    if (!enabled()) return   // 使用者關掉了：不管外殼推什麼進來都不註冊
    if (e.t === 'token') void onToken(e.token)
    else if (e.t === 'perm') { if (e.granted === true) sync(true) }
    else if (e.t === 'refresh') { registered = false; sync(true) }
    else if (e.t === 'token-error') { registered = false; log('push: 取不到權杖'); retryLater() }
  }
  function sync(force = false) {
    if (stopped || !signedIn()) return
    if (!enabled()) { void settleOff(); return }
    const at = now()
    if (!force && sinceMs(lastTry, at) < PUSH_SYNC_MIN_MS) return
    lastTry = at
    const st = native.state()
    if (st === 'ask') native.askPermission()
    else if (st === 'granted') native.requestToken()
  }
  async function teardown(off = false) {
    stopTimer(); retries = 0; registered = false
    let giveUp = 0, done = false
    try {
      await Promise.race([unregister(), new Promise((_, rej) => { giveUp = setTimer(() => rej(new Error('timeout')), PUSH_UNREGISTER_MS) })])
      done = true
    } catch { log('push: 取消註冊沒成功') } finally { clearTimer(giveUp) }
    if (off && enabled()) return
    stuck = off && !done
    if (done) owed.set('')
    else if (off) owed.set(node)
    dropToken()
  }
  function dropToken() { try { native.deleteToken() } catch { log('push: delete failed') } }
  async function settleOff() {
    const left = owed.get()
    if (!left || closing || stopped || !signedIn() || enabled()) return
    closing = true
    try {
      if (left === node) await teardown(true)
      else { owed.set(''); dropToken() }
    } finally { closing = false }
    onChange()
  }
  async function logout() {
    stopped = true
    await teardown()
  }
  function resume() {
    if (!stopped) return
    stopped = false
    lastTry = -Infinity
    sync(true)
  }
  async function disable() { await teardown(true); onChange() }
  function enable() { stuck = false; lastTry = -Infinity; sync(true); onChange() }
  function start() { off = native.onEvent(onEvent); return api }
  function stop() { stopped = true; stopTimer(); off?.(); off = null }
  const api = { settleOff, offStuck: () => stuck, registered: () => registered && !stopped && enabled() && native.state() === 'granted', sync, logout, resume, disable, enable, start, stop, onEvent }
  return api
}
