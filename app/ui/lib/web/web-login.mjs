import { sinceMs } from '../core/paced-query.mjs'
import { LOGIN_CANNOT_STORE, startBrowserLogin, finishBrowserLogin } from '../account/browser-login.mjs'
import { createCredentialStore, renewCredential, CREDENTIAL_KEY, RENEW_MARGIN_MS } from '../account/browser-credential.mjs'
import { CONNECT_FAILED, OFFLINE_TEXT } from '../notice/plain-errors.mjs'
import { accountOfToken, emailOfToken } from './web-session.mjs'
import { WEB_FULL_CODE, TENANT_INACTIVE_CODE, SUSPENDED_TEXT, signedOutError } from './web-backend.mjs'

export const SIGNED_OUT_NOTICE = '已登出，請重新登入'
export const WEB_FULL_NOTICE = '這個帳號已經在 10 個瀏覽器登入了。請到其中一個瀏覽器的「設定」→「設備」，把用不到的「網頁登入」登出，再回來登入。'
export const RENEW_TIMEOUT_MS = 8_000
export const RENEW_RETRY_MS = 5_000
export const NOTICE_KEY = 'asnWebLoginNotice'
export const LOGIN_FAILED_TEXT = {
  state: '登入沒有完成：這次登入的驗證對不上，請再登入一次',
  denied: '登入被取消了，請再登入一次',
  network: '登入沒有完成：連不上 ASN，請檢查網路後再登入一次',
  token: '登入沒有完成，請再登入一次',
}
export const LOGIN_TOKEN_FAILED = LOGIN_FAILED_TEXT.token
export const LOCK_NOTICE = '很久沒有人使用。重新登入就能接著用，夥伴照常工作。'
export const LOCK_TITLE = '畫面已鎖住'
export const LOCK_WAIT_MS = 2_000

export function createWebLogin({ session, store = createCredentialStore(), base, anon, fetchFn, page, backend = null, idle = null, locks = globalThis.navigator?.locks, now = () => Date.now(), timers = globalThis, log = console.warn, onLogout = () => {} }) {
  let reason = '', locking = false
  const remember = why => { try { if (why) page.session.setItem(NOTICE_KEY, why); else page.session.removeItem(NOTICE_KEY) } catch (e) { log('[ASN]', `網頁登入說明存不進分頁暫存：${String(e?.message ?? e)}`) } }
  const recall = () => { try { return page.session.getItem(NOTICE_KEY) ?? '' } catch (e) { log('[ASN]', `網頁登入說明讀不到：${String(e?.message ?? e)}`); return '' } }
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
  let timer = null
  let due = ''
  const watchers = new Set()
  const changed = () => { for (const fn of [...watchers]) fn() }
  const stopTimer = () => { if (timer !== null) { timers.clearTimeout(timer); timer = null } }
  const accountOf = token => { try { return accountOfToken(token) } catch (e) { log('[ASN]', `登入憑證裡讀不到帳號：${String(e?.message ?? e)}`); return '' } }
  const otherAccount = access => session.signedIn() && accountOf(access) !== accountOf(session.token())
  const expire = why => {
    stopTimer()
    store.clear()
    session.clearToken()
    reason = why
    remember(why)
    changed()
  }
  const arm = () => {
    stopTimer()
    const c = store.load()
    if (!c) return
    timer = timers.setTimeout(() => { due = c.access; void renew() }, Math.max(1000, c.expiresAt - now() - RENEW_MARGIN_MS))
  }
  const boundedFetch = (url, init) => fetchFn(url, { ...init, signal: AbortSignal.timeout(RENEW_TIMEOUT_MS) })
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
    if (out.code === 'signed_out') { if (session.signedIn()) expire(SIGNED_OUT_NOTICE); return false }
    failedAt = now()
    log('[ASN]', `網頁登入續期沒成功：${out.code}`)
    return false
  }
  const tellBackend = async () => {
    if (!backend || !session.signedIn()) return
    try { await backend.ping('web_logout', { body: {} }) } catch (e) { log('[ASN]', `網頁登出通知後台失敗：${String(e?.message ?? e)}`) }
  }
  const stillLocked = () => {
    const c = store.load()
    if (!idle?.over(c?.lastUsedAt) || !(idle.sealed() || c)) return false
    idle.seal()
    expire(LOCK_NOTICE)
    return true
  }
  let booting = null
  const bootOnce = async () => {
    reason = recall()
    const search = page.search()
    if (/[?&](state|code|error)=/.test(search)) {
      const out = await finishBrowserLogin({ base, anon, storage: page.session, search, fetchFn, now: now() })
      page.clean()
      if (out.ok && store.save(out)) {
        idle?.begin()
        session.setToken(out.access)
        reason = ''
        remember('')
        arm()
        changed()
      } else {
        failure = out.ok || !canKeep() ? LOGIN_CANNOT_STORE : LOGIN_FAILED_TEXT[out.code] ?? LOGIN_FAILED_TEXT.token
        log('[ASN]', `網頁登入沒完成：${out.code ?? '登入憑證存不進去'}`)
        changed()
      }
      return
    }
    if (stillLocked()) return
    const c = store.load()
    if (!c) {
      if (!canKeep()) { failure = LOGIN_CANNOT_STORE; changed() }
      return
    }
    if (store.needsRenew(c)) {
      if (await renew()) return
      if (store.load()) { session.setToken(c.access); changed() } else expire(SIGNED_OUT_NOTICE)
      return
    }
    session.setToken(c.access)
    arm()
    changed()
  }
  return {
    boot: () => (booting ??= bootOnce()),
    status: () => ({ signed_in: session.signedIn(), email: emailNow(), reason, failure }),
    onChange(fn) { watchers.add(fn); return () => watchers.delete(fn) },
    async login(provider) {
      failure = ''
      reason = ''
      remember('')
      if (!store.works()) throw new Error(LOGIN_CANNOT_STORE)
      const url = await startBrowserLogin({ base, provider, storage: page.session, origin: page.origin(), pathname: page.pathname() })
      if (!url) throw new Error('不支援這種登入方式')
      page.assign(url)
    },
    async logout() {
      await tellBackend()
      onLogout()
      expire('')
    },
    async lock() {
      locking = true
      page.cover()
      await Promise.race([tellBackend(), new Promise(done => timers.setTimeout(done, LOCK_WAIT_MS))])
      expire(LOCK_NOTICE)
      page.reload()
    },
    expireFromBackend: code => { if (session.signedIn()) expire(code === WEB_FULL_CODE ? WEB_FULL_NOTICE : code === TENANT_INACTIVE_CODE ? SUSPENDED_TEXT : SIGNED_OUT_NOTICE) },
    async prepare(action) {
      if (!session.signedIn()) return
      if (locking && action !== 'web_logout') throw signedOutError()
      store.touch()
      const c = store.load()
      if (!c) { expire(SIGNED_OUT_NOTICE); return }
      if (otherAccount(c.access)) { page.reload(); throw signedOutError() }
      if (c.access !== due && !store.needsRenew(c)) return
      if (sinceMs(failedAt, now()) >= RENEW_RETRY_MS && await renew()) return
      if (session.signedIn() && c.expiresAt <= now()) throw new Error(`${CONNECT_FAILED}：${OFFLINE_TEXT}`)
    },
    networkBack() { failedAt = -Infinity },
    storageChanged({ key, newValue }) {
      if (locking || (key !== CREDENTIAL_KEY && key !== null)) return
      const c = newValue ? store.load() : null
      if (!c) { if (session.signedIn()) expire(SIGNED_OUT_NOTICE); return }
      if (!session.signedIn() || otherAccount(c.access)) { page.reload(); return }
      if (c.access === session.token()) return
      session.setToken(c.access)
      arm()
    },
  }
}
