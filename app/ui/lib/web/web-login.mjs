import { newClientId } from '../core/client-id.mjs'
import { sinceMs } from '../core/paced-query.mjs'
import { timeoutSignal } from './timeout-signal.mjs'
import { LOGIN_CANNOT_STORE, startBrowserLogin, finishBrowserLogin } from '../account/browser-login.mjs'
import { createCredentialStore, renewCredential, CREDENTIAL_KEY, RENEW_MARGIN_MS } from '../account/browser-credential.mjs'
import { CONNECT_FAILED, OFFLINE_TEXT } from '../notice/plain-errors.mjs'
import { SUSPENDED_CODE, SUSPENDED_TEXT, TENANT_INACTIVE_CODE } from '../notice/suspended.mjs'
import { accountOfToken, emailOfToken } from './web-session.mjs'
import { FORBIDDEN_CODE, SIGNED_OUT_CODE, WEB_FULL_CODE, signedOutError } from './web-backend.mjs'
import { PIN_TEXT, pinAnswer, pinState } from './web-pin.mjs'
import { t } from '../i18n/t.mjs'
import { getLocal, removeLocal, setLocal } from '../settings/local-prefs.mjs'

export const SIGNED_OUT_NOTICE = '已登出，請重新登入'
export const LAPSED_NOTICE = { idle_max: '超過 7 天沒有打開，請重新登入', login_max: '登入滿 14 天，請重新登入' }
export const WEB_FULL_NOTICE = '這個帳號已經在 10 個瀏覽器登入了。請到其中一個瀏覽器的「設定」→「設備」，把用不到的「網頁登入」登出，再回來登入。'
export const RENEW_TIMEOUT_MS = 8_000
export const RENEW_RETRY_MS = 5_000
export const NOTICE_KEY = 'asnWebLoginNotice'
export const SHARED_NOTICE_KEY = 'asnWebSignedOutReason'
export const FORGOT_KEY = 'asnWebPinForgot'
export const LOGIN_FAILED_TEXT = {
  state: '登入沒有完成：這次登入的驗證對不上，請再登入一次',
  denied: '登入被取消了，請再登入一次',
  network: '登入沒有完成：連不上 ASN。網路好了之後，重新整理這一頁就會接著登入',
  token: '登入沒有完成，請再登入一次',
  banned: SUSPENDED_TEXT,
  get email() { return t('login.failed_email') },
  get expired() { return t('login.failed_expired') },
  get provider() { return t('login.failed_provider') },
}
export const LOGIN_TOKEN_FAILED = LOGIN_FAILED_TEXT.token
export const LOCK_NOTICE = '很久沒有人使用。重新登入就能接著用，夥伴照常工作。'
export const LOCK_TITLE = '畫面已鎖住'
export const LOCK_WAIT_MS = 2_000

export function createWebLogin({ session, store = createCredentialStore(), base, anon, fetchFn, page, backend = null, idle = null, locks = globalThis.navigator?.locks, now = () => Date.now(), timers = globalThis, log = console.warn, onLogout = () => {}, onEnd = () => {}, local = undefined }) {
  let reason = '', locking = false
  const remember = (why, key = NOTICE_KEY) => { try { if (why) page.session.setItem(key, why); else page.session.removeItem(key) } catch (e) { log('[ASN]', `網頁登入說明存不進分頁暫存：${String(e?.message ?? e)}`) } }
  const recall = (key = NOTICE_KEY) => { try { return page.session.getItem(key) ?? '' } catch (e) { log('[ASN]', `網頁登入說明讀不到：${String(e?.message ?? e)}`); return '' } }
  const emailNow = () => { try { return emailOfToken(session.token()) } catch (e) { log('[ASN]', `登入憑證裡讀不到帳號信箱：${String(e?.message ?? e)}`); return '' } }
  const canKeep = () => {
    try {
      const why = page.session.getItem(NOTICE_KEY)
      page.session.setItem(NOTICE_KEY, why ?? '')
      if (why === null) page.session.removeItem(NOTICE_KEY)
    } catch (e) { log('[ASN]', `瀏覽器不讓存資料：${String(e?.message ?? e)}`); return false }
    return store.works()
  }
  let failure = ''
  let halfway = false
  let pin = null
  let createKey = ''
  let timer = null
  let due = ''
  const watchers = new Set()
  const changed = () => { for (const fn of [...watchers]) fn() }
  const stopTimer = () => { if (timer !== null) { timers.clearTimeout(timer); timer = null } }
  const accountOf = token => { try { return accountOfToken(token) } catch (e) { log('[ASN]', `登入憑證裡讀不到帳號：${String(e?.message ?? e)}`); return '' } }
  const otherAccount = access => session.signedIn() && accountOf(access) !== accountOf(session.token())
  const sharedReason = () => [SUSPENDED_TEXT, WEB_FULL_NOTICE].includes(getLocal(SHARED_NOTICE_KEY, local)) ? getLocal(SHARED_NOTICE_KEY, local) : ''
  const shareReason = why => { if ([SUSPENDED_TEXT, WEB_FULL_NOTICE].includes(why)) setLocal(SHARED_NOTICE_KEY, why, local); else removeLocal(SHARED_NOTICE_KEY, local) }
  const replacedSince = used => used !== '' && (store.load()?.access ?? used) !== used
  const expire = why => {
    stopTimer()
    if (why === SIGNED_OUT_NOTICE && sharedReason()) why = sharedReason()
    shareReason(why)
    store.clear()
    session.clearToken()
    onEnd()
    reason = why
    remember(why)
    changed()
  }
  const signedOut = raw => LAPSED_NOTICE[store.lapsed(raw)] ?? (sharedReason() || SIGNED_OUT_NOTICE)
  const arm = () => {
    stopTimer()
    const c = store.load()
    if (!c) return
    timer = timers.setTimeout(() => { due = c.access; void renew() }, Math.max(1000, c.expiresAt - now() - RENEW_MARGIN_MS))
  }
  const boundedFetch = (url, init) => fetchFn(url, { ...init, signal: timeoutSignal(RENEW_TIMEOUT_MS) })
  let renewing = null
  let failedAt = -Infinity
  const renew = () => (renewing ??= renewOnce().finally(() => { renewing = null }))
  async function renewOnce() {
    const out = await renewCredential({ base, anon, store, fetchFn: boundedFetch, locks, now, due })
    if (out.ok) {
      if (otherAccount(out.access)) { page.reload(); return false }
      session.setToken(out.access)
      arm()
      return true
    }
    if (out.code === 'signed_out') { if (session.signedIn()) expire(signedOut()); return false }
    failedAt = now()
    log('[ASN]', `網頁登入續期沒成功：${out.code}`)
    return false
  }
  const tellBackend = async () => {
    if (!backend) return
    const c = store.load()
    const token = c?.expiresAt > now() ? c.access : await freshToken()
    try { if (token) await backend.ping('web_logout', { body: {}, token, keepalive: true, timeoutMs: RENEW_TIMEOUT_MS }) } catch (e) { log('[ASN]', `網頁登出通知後台失敗：${String(e?.message ?? e)}`) }
  }
  const within = work => Promise.race([work, new Promise(done => timers.setTimeout(done, LOCK_WAIT_MS))])
  const freshToken = async () => {
    const out = await renewCredential({ base, anon, store, fetchFn: boundedFetch, locks, now })
    return out.ok ? out.access : store.load()?.access ?? ''
  }
  const askPin = async () => {
    try {
      const token = backend ? await freshToken() : ''
      if (!token) return { gate: null }
      const got = await backend.call('web_lock', { body: {}, token })
      return { gate: pinState(got) }
    } catch (e) {
      if (e?.code === FORBIDDEN_CODE || e?.code === SUSPENDED_CODE || e?.backendCode === WEB_FULL_CODE) return { gate: null }
      log('[ASN]', `網頁鎖住沒有告訴後台：${String(e?.message ?? e)}`)
      return undefined
    }
  }
  const pinGate = async () => {
    const got = await within(askPin())
    if (got) idle?.knowPin(got.gate ? (got.gate.kind === 'create' ? 'create' : 'enter') : '')
    const gate = got ? got.gate : idle?.pin() && store.load() ? { kind: idle.pin(), seconds: 0 } : null
    if (!gate) return false
    pin = gate.kind !== 'create' && recall(FORGOT_KEY) ? { kind: 'forgot', seconds: 0 } : gate
    idle?.seal()
    stopTimer()
    session.clearToken()
    return true
  }
  const release = why => {
    expire(why)
    idle?.knowPin('')
    idle?.begin()
  }
  const dropPin = why => {
    release(why)
    page.reload()
  }
  const pinCall = async (action, value, extra = {}) => {
    const token = await freshToken()
    const out = why => { remember('', FORGOT_KEY); dropPin(why); return null }
    if (!token) return out(signedOut())
    try { await backend.call(action, { body: { pin: value, ...extra }, token }) } catch (e) {
      if (e?.code === SIGNED_OUT_CODE) return out(signedOut())
      if (e?.code === SUSPENDED_CODE) return out(SUSPENDED_TEXT)
      if (e?.backendCode === WEB_FULL_CODE) return out(WEB_FULL_NOTICE)
      const known = pinAnswer(e)
      if (known?.kind) remember('', FORGOT_KEY)
      if (known) return known
      throw e
    }
    remember('', FORGOT_KEY)
    idle?.knowPin('enter')
    idle?.begin()
    page.reload()
    return null
  }
  const leavePin = async why => {
    await within(tellBackend())
    dropPin(why)
  }
  const stillLocked = async () => {
    const c = store.load()
    if (!idle?.over(c?.lastUsedAt) || !(idle.sealed() || c)) return false
    idle.seal()
    if (c && await pinGate()) return true
    expire(LOCK_NOTICE)
    return true
  }
  const dropReturn = () => {
    if (halfway) page.clean()
    halfway = false
  }
  let booting = null
  const bootOnce = async () => {
    reason = recall()
    const search = page.search()
    if (/[?&](state|code|error)=/.test(search)) {
      const out = await finishBrowserLogin({ base, anon, storage: page.session, search, fetchFn: boundedFetch, now: now() })
      halfway = out.code === 'network'
      if (!halfway) page.clean()
      if (out.ok && store.save(out)) {
        onEnd()
        idle?.begin()
        reason = ''
        remember('')
        shareReason('')
        if (await pinGate()) return
        session.setToken(out.access)
        arm()
        changed()
      } else {
        failure = out.ok || !canKeep() ? LOGIN_CANNOT_STORE : LOGIN_FAILED_TEXT[out.code] ?? LOGIN_FAILED_TEXT.token
        log('[ASN]', `網頁登入沒完成：${out.code ?? '登入憑證存不進去'}`)
        changed()
      }
      return
    }
    if (!store.load() && store.lapsed()) { release(signedOut()); return }
    if (await stillLocked()) return
    const c = store.load()
    if (!c) {
      onEnd()
      if (!canKeep()) { failure = LOGIN_CANNOT_STORE; changed() }
      return
    }
    if (store.needsRenew(c)) {
      if (await renew()) return
      if (store.load()) { session.setToken(c.access); changed() } else expire(signedOut())
      return
    }
    shareReason('')
    session.setToken(c.access)
    arm()
    changed()
  }
  return {
    boot: () => (booting ??= bootOnce()),
    status: () => ({ signed_in: session.signedIn(), email: emailNow(), reason, failure, ...(pin ? { pin } : {}) }),
    onChange(fn) { watchers.add(fn); return () => watchers.delete(fn) },
    async login(provider) {
      failure = ''
      reason = ''
      remember('')
      shareReason('')
      if (!store.works()) throw new Error(LOGIN_CANNOT_STORE)
      const url = await startBrowserLogin({ base, provider, storage: page.session, origin: page.origin(), pathname: page.pathname() })
      if (!url) throw new Error('不支援這種登入方式')
      dropReturn()
      page.assign(url)
    },
    async logout() {
      if (pin) {
        remember('', FORGOT_KEY)
        onLogout()
        await leavePin('')
        return
      }
      await within(tellBackend())
      onLogout()
      expire('')
    },
    setPin: value => pinCall('web_pin_set', value, pin?.kind === 'forgot' ? { forgot: true, client_id: recall(FORGOT_KEY) } : { client_id: createKey ||= newClientId() }),
    openPin: value => pinCall('web_pin_open', value),
    async forgotPin() {
      if (!pin) return
      remember(newClientId(), FORGOT_KEY)
      await leavePin(PIN_TEXT.again)
    },
    pinFromBackend(data) {
      if (!session.signedIn()) return
      page.cover()
      idle?.knowPin(pinState(data)?.kind === 'create' ? 'create' : 'enter')
      idle?.seal()
      session.clearToken()
      page.reload()
    },
    pinOpened() { if (pin && idle && !idle.sealed()) page.reload() },
    async lock() {
      locking = true
      page.cover()
      if (await pinGate()) { page.reload(); return }
      await within(tellBackend())
      expire(LOCK_NOTICE)
      page.reload()
    },
    expireFromBackend: (code, used = '') => { if (session.signedIn() && !replacedSince(used)) expire(code === WEB_FULL_CODE ? WEB_FULL_NOTICE : code === TENANT_INACTIVE_CODE ? SUSPENDED_TEXT : SIGNED_OUT_NOTICE) },
    async prepare(action) {
      if (!session.signedIn()) return
      if (locking && action !== 'web_logout') throw signedOutError()
      store.touch()
      const c = store.load()
      if (!c) { expire(signedOut()); return }
      if (otherAccount(c.access)) { page.reload(); throw signedOutError() }
      if (c.access !== due && !store.needsRenew(c)) return
      if (sinceMs(failedAt, now()) >= RENEW_RETRY_MS && await renew()) return
      if (session.signedIn() && c.expiresAt <= now()) throw new Error(`${CONNECT_FAILED}：${OFFLINE_TEXT}`)
    },
    networkBack() { failedAt = -Infinity },
    storageChanged({ key, newValue, oldValue = null }) {
      if (locking || (key !== CREDENTIAL_KEY && key !== null)) return
      const c = newValue ? store.load() : null
      if (pin) { if (!c && store.lapsed(oldValue)) dropPin(signedOut(oldValue)); else if (!c) page.reload(); return }
      if (!c) { if (session.signedIn()) expire(signedOut(oldValue)); return }
      if (!session.signedIn() || otherAccount(c.access)) { dropReturn(); page.reload(); return }
      if (c.access === session.token()) return
      session.setToken(c.access)
      arm()
    },
  }
}
