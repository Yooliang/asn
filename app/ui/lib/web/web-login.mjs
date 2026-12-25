import { startBrowserLogin, finishBrowserLogin } from '../account/browser-login.mjs'
import { createCredentialStore, renewCredential, RENEW_MARGIN_MS } from '../account/browser-credential.mjs'
import { signedOutError } from './web-backend.mjs'
import { emailOfToken } from './web-session.mjs'

export const SIGNED_OUT_NOTICE = '已登出，請重新登入'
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

export function createWebLogin({ session, store = createCredentialStore(), base, anon, fetchFn, page, backend = null, idle = null, locks = globalThis.navigator?.locks, now = () => Date.now(), timers = globalThis, log = console.warn }) {
  let reason = '', locking = false
  const remember = why => { try { if (why) page.session.setItem(NOTICE_KEY, why); else page.session.removeItem(NOTICE_KEY) } catch (e) { log('[ASN]', `網頁登入說明存不進分頁暫存：${String(e?.message ?? e)}`) } }
  const recall = () => { try { return page.session.getItem(NOTICE_KEY) ?? '' } catch (e) { log('[ASN]', `網頁登入說明讀不到：${String(e?.message ?? e)}`); return '' } }
  const emailNow = () => { try { return emailOfToken(session.token()) } catch (e) { log('[ASN]', `登入憑證裡讀不到帳號信箱：${String(e?.message ?? e)}`); return '' } }
  let failure = ''
  let timer = null
  const watchers = new Set()
  const changed = () => { for (const fn of [...watchers]) fn() }
  const stopTimer = () => { if (timer !== null) { timers.clearTimeout(timer); timer = null } }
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
    timer = timers.setTimeout(() => { void renew() }, Math.max(1000, c.expiresAt - now() - RENEW_MARGIN_MS))
  }
  async function renew() {
    const out = await renewCredential({ base, anon, store, fetchFn, locks, now })
    if (out.ok) { session.setToken(out.access); arm(); return true }
    if (out.code === 'signed_out') { if (session.signedIn()) expire(SIGNED_OUT_NOTICE); return false }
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
      if (out.ok) {
        store.save(out)
        idle?.begin()
        session.setToken(out.access)
        reason = ''
        remember('')
        arm()
        changed()
      } else {
        failure = LOGIN_FAILED_TEXT[out.code] ?? LOGIN_FAILED_TEXT.token
        log('[ASN]', `網頁登入沒完成：${out.code}`)
        changed()
      }
      return
    }
    if (stillLocked()) return
    const c = store.load()
    if (!c) return
    if (store.needsRenew(c)) { await renew(); return }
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
      const url = await startBrowserLogin({ base, provider, storage: page.session, origin: page.origin(), pathname: page.pathname() })
      if (!url) throw new Error('不支援這種登入方式')
      page.assign(url)
    },
    async logout() {
      await tellBackend()
      expire('')
    },
    async lock() {
      locking = true
      page.cover()
      await Promise.race([tellBackend(), new Promise(done => timers.setTimeout(done, LOCK_WAIT_MS))])
      expire(LOCK_NOTICE)
      page.reload()
    },
    expireFromBackend: () => { if (session.signedIn()) expire(SIGNED_OUT_NOTICE) },
    async prepare(action) {
      if (!session.signedIn()) return
      if (locking && action !== 'web_logout') throw signedOutError()
      store.touch()
      const c = store.load()
      if (!c) { expire(SIGNED_OUT_NOTICE); return }
      if (store.needsRenew(c)) await renew()
    },
  }
}
