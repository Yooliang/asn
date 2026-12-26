import { accountOfToken } from '../web/web-session.mjs'
import { timeoutSignal } from '../web/timeout-signal.mjs'

export const LIFF_LOGIN_LOCK = 'asn-liff-login'
export const LIFF_OPEN_LOCK = 'asn-liff-open'
export const LIFF_ASK_MS = 500
export const LIFF_TURN_MS = 10_000
export const shareChannel = who => `asn-liff-login:${who}`

export function createLiffShare({
  locks = globalThis.navigator?.locks,
  makeChannel = typeof globalThis.BroadcastChannel === 'function' ? name => new globalThis.BroadcastChannel(name) : null,
  setTimer = (fn, ms) => setTimeout(fn, ms), clearTimer = id => clearTimeout(id), turnMs = LIFF_TURN_MS, log = console.warn,
} = {}) {
  const able = typeof locks?.request === 'function' && makeChannel !== null
  const failed = (what, e) => log('[ASN]', `LINE 入口的視窗之間${what}：${e?.name ?? 'Error'}`)
  let seat = null
  let marked = false
  let stale = -Infinity

  const whoOf = (idToken, device) => {
    if (!able) return ''
    try {
      const account = accountOfToken(idToken)
      return account ? `${device}/${account}` : ''
    } catch (e) { failed('認不出是哪個 LINE 帳號，各自登入', e); return '' }
  }
  const mark = () => {
    if (marked) return
    marked = true
    locks.request(LIFF_OPEN_LOCK, { mode: 'shared' }, () => new Promise(() => {})).catch(e => { marked = false; failed('留不下記號', e) })
  }
  const answer = (channel, after, current) => {
    const mine = current()
    if (!mine) return
    if (mine.at <= after) stale = mine.at
    if (mine.at > stale) channel.postMessage({ token: mine.token, at: mine.at })
  }
  const waitReply = (who, after) => new Promise(resolve => {
    const channel = makeChannel(shareChannel(who))
    const timer = setTimer(() => done(null), LIFF_ASK_MS)
    const done = got => {
      clearTimer(timer)
      channel.close()
      resolve(got)
    }
    channel.onmessage = ({ data }) => { if (typeof data?.token === 'string' && data.token && Number.isFinite(data.at) && data.at > after) done({ token: data.token, at: data.at }) }
    channel.postMessage({ ask: true, after })
  })
  return {
    whoOf,
    offer(who, current) {
      if (!who || seat?.who === who) return
      try {
        seat?.channel.close()
        const channel = makeChannel(shareChannel(who))
        channel.onmessage = ({ data }) => { if (data?.ask === true) answer(channel, data.after, current) }
        seat = { who, channel }
        mark()
      } catch (e) { failed('不能共用登入', e) }
    },
    async ask(who, after) {
      if (!who) return null
      try {
        const alone = await locks.request(LIFF_OPEN_LOCK, { ifAvailable: true }, lock => lock !== null)
        return alone ? null : await waitReply(who, after)
      } catch (e) { failed('問不到登入，各自登入', e); return null }
    },
    async inTurn(run) {
      if (!able) return run()
      let entered = false
      try {
        return await locks.request(LIFF_LOGIN_LOCK, { signal: timeoutSignal(turnMs) }, () => { entered = true; return run() })
      } catch (e) {
        if (entered) throw e
        failed('排不到登入的順序，直接登入', e)
        return run()
      }
    },
  }
}
