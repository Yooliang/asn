import { test } from 'node:test'
import assert from 'node:assert/strict'
import { LIFF_AGAIN_REASON, LIFF_TEXT, LIFF_TRIP_MS, createLiffLogin } from '../../ui/lib/liff/liff-login.mjs'
import { LiffApp, createLiffApp } from '../../ui/lib/liff/liff-app.mjs'
import { createLiffHost } from '../../ui/lib/liff/liff-host.mjs'

const AGAIN = '重新登入'
const HOUR = 3_600_000
const INVITE = '/i/Ab3dEf9hIjKlMn0pQrStUv'
const START = Date.UTC(2026, 11, 26)
const shelf = () => { const kept = new Map(); return { getItem: k => kept.get(k) ?? null, setItem: (k, v) => { kept.set(k, v) } } }

function world({ inClient = false, stale = false, forgets = false, trips = shelf() } = {}) {
  const w = { at: START, path: INVITE, code: false, line: 0, reloads: 0, logs: [], broken: '' }
  let kept = null
  let verifier = false
  let left = false
  const issue = () => ({ accessEnds: w.at + 12 * HOUR, exp: Math.floor((stale ? w.at - HOUR : w.at + HOUR) / 1000) })
  const leave = path => { left = true; w.path = path }
  const sdk = {
    init: async () => {
      if (w.broken) throw new Error(w.broken)
      if (kept && kept.accessEnds <= w.at) { kept = null; verifier = false }
      if (w.code && !kept && verifier) { kept = issue(); verifier = false }
      if (forgets) kept = null
    },
    isLoggedIn: () => kept !== null,
    isInClient: () => inClient,
    logout: () => { kept = null; verifier = false },
    login: ({ redirectUri }) => { w.line += 1; verifier = true; w.code = true; leave(new URL(redirectUri).pathname) },
    getIDToken: () => (kept ? 'a.b.c' : null),
    getDecodedIDToken: () => (kept ? { exp: kept.exp } : null),
  }
  let token = ''
  const session = { deviceId: () => 'D', setToken: t => { token = t }, clearToken: () => { token = '' }, signedIn: () => token !== '' }
  w.sdk = sdk
  w.signIn = () => { kept = issue() }
  w.page = () => {
    left = false
    return createLiffLogin({
      sdk, liffId: 'x', base: 'https://relay.example.test', session, trips,
      fetchFn: async () => (kept && kept.exp * 1000 > w.at ? { ok: true, status: 200, json: async () => ({ access_token: 'T' }) } : { ok: false, status: 401, json: async () => ({ error: 'invalid_id_token' }) }),
      now: () => w.at, here: () => `https://line.example.test${w.path}`, reload: () => { w.reloads += 1; leave(w.path) }, log: (...a) => w.logs.push(a.join(' ')),
    })
  }
  w.settle = async (login = w.page(), out = null) => {
    let got = out ?? await login.boot()
    for (let i = 0; i < 20 && left; i++) {
      w.at += 5_000
      login = w.page()
      got = await login.boot()
    }
    return { login, got, still: left }
  }
  return w
}

test('#8043 登入後 1 到 12 小時重新整理：去 LINE 一次就回到同一個邀請，不會一直跳', async () => {
  const w = world()
  w.signIn()
  w.at += 2 * HOUR
  const { got, still } = await w.settle()
  assert.deepEqual([got, still, w.line, w.path], [{ ok: true }, false, 1, INVITE])
})

test('#8043 超過 12 小時才回來：也只去 LINE 一次', async () => {
  const w = world()
  w.signIn()
  w.at += 13 * HOUR
  assert.deepEqual([(await w.settle()).got, w.line, w.path], [{ ok: true }, 1, INVITE])
})

test('#8043 頁面開著時 ASN 要換新登入、或要建立帳號時登入到期：去 LINE 一次就回來', async () => {
  for (const [step, hours] of [['renew', 2], ['renew', 13], ['signup', 2]]) {
    const w = world()
    w.signIn()
    const { login } = await w.settle()
    w.at += hours * HOUR
    assert.deepEqual([(await w.settle(login, await login[step]())).got, w.line, w.path], [{ ok: true }, 1, INVITE], `${step} ${hours}`)
  }
})

test('#8043 第一次打開：去 LINE 登入一次就進得去；幾小時後再到期照樣自己去', async () => {
  const w = world()
  assert.deepEqual([(await w.settle()).got, w.line], [{ ok: true }, 1])
  w.at += 2 * HOUR
  assert.deepEqual([(await w.settle()).got, w.line], [{ ok: true }, 2])
})

test('#8043 從 LINE 回來還是沒登入：停下來，不再自動跳；按「重新登入」才再去一次，停留的頁面不變', async () => {
  for (const [why, w] of [['LINE 給的還是過期的', world({ stale: true })], ['瀏覽器留不住登入', world({ forgets: true })]]) {
    const first = await w.settle()
    assert.deepEqual([first.got, first.still, w.line, w.path], [{ ok: false, reason: LIFF_AGAIN_REASON }, false, 1, INVITE], why)
    assert.equal(first.login.failure(), LIFF_AGAIN_REASON, why)
    const second = await w.settle(first.login, first.login.again())
    assert.deepEqual([second.got, second.still, w.line, w.path], [{ ok: false, reason: LIFF_AGAIN_REASON }, false, 2, INVITE], why)
    w.at += LIFF_TRIP_MS
    await w.settle()
    assert.equal(w.line, 3, `${why}：隔一陣子再打開，照樣先自己去一次`)
  }
})

test('#8043 去 LINE 回來時 LINE 說沒成功：寫沒登入成功並可重新登入；沒去過 LINE 的照舊寫無法使用', async () => {
  const w = world()
  assert.equal((await w.page().boot()).reason, 'redirecting')
  w.broken = 'access_denied'
  w.at += 5_000
  const back = w.page()
  assert.equal((await back.boot()).reason, LIFF_AGAIN_REASON)
  w.broken = ''
  assert.deepEqual([(await w.settle(back, back.again())).got, w.line], [{ ok: true }, 2])
  const fresh = world()
  fresh.broken = 'bad id'
  assert.equal((await fresh.page().boot()).reason, 'unusable')
})

test('#8043 登入成功就不算剛去過：馬上又到期會自己再去一次；馬上重新整理連不上 LINE，照舊寫無法使用', async () => {
  const w = world()
  await w.settle()
  w.sdk.logout()
  assert.deepEqual([(await w.settle()).got, w.line], [{ ok: true }, 2])
  w.broken = 'Failed to fetch'
  assert.equal((await w.page().boot()).reason, 'unusable')
})

test('#8043 還沒離開這一頁又有動作要換登入：照樣是要去 LINE，不會先換成停下來的畫面', async () => {
  const w = world()
  w.signIn()
  const { login } = await w.settle()
  w.at += 2 * HOUR
  assert.equal((await login.renew()).reason, 'redirecting')
  assert.equal((await login.renew()).reason, 'redirecting')
})

test('#8043 另一個視窗去 LINE 重新登入、還沒登完：這個視窗要換登入時也去 LINE，不會停在讀不到登入資料', async () => {
  const w = world()
  w.signIn()
  const { login } = await w.settle()
  w.sdk.logout()
  assert.deepEqual([(await w.settle(login, await login.renew())).got, w.line], [{ ok: true }, 1])
})

test('#8043 在 LINE 裡面到期：照舊重新載入，不登出、不去 LINE 登入、不記去過', async () => {
  const seen = []
  const w = world({ inClient: true, trips: { getItem: () => null, setItem: (...a) => seen.push(a) } })
  w.signIn()
  const { login } = await w.settle()
  w.sdk.logout = () => seen.push('logout')
  w.at += 2 * HOUR
  assert.equal((await login.renew()).reason, 'redirecting')
  assert.equal((await w.page().boot()).reason, 'noToken')
  assert.deepEqual([w.reloads, w.line, seen], [1, 0, []])
})

test('#8043 分頁暫存讀寫都失敗：照樣登入得了，而且有留紀錄', async () => {
  const deny = () => { throw new Error('denied') }
  const w = world({ trips: { getItem: deny, setItem: deny } })
  assert.deepEqual([(await w.settle()).got, w.line], [{ ok: true }, 1])
  assert.match(w.logs.join('\n'), /讀不到：denied[\s\S]*存不進去：denied/)
})

const show = async app => {
  const Vue = globalThis.Vue ?? (globalThis.Vue = await import('vue'))
  const { renderToString } = await import('vue/server-renderer')
  return renderToString(Vue.createSSRApp(LiffApp, { app }))
}

test('#8043 停下來的畫面寫清楚原因、有一顆「重新登入」；其他用不了的畫面沒有這顆', async () => {
  const w = world({ stale: true })
  const { login, got } = await w.settle()
  const app = createLiffApp({ hostCall: async () => ({}), nav: () => {}, login, log: () => {} })
  app.unusable(got.reason)
  const html = await show(app)
  assert.ok(html.includes(LIFF_TEXT[LIFF_AGAIN_REASON]))
  assert.match(html, new RegExp(`<button[^>]*>[^<]*(<[^/][^>]*>)*${AGAIN}`))
  app.loginAgain()
  assert.equal(w.line, 2)
  const other = createLiffApp({ hostCall: async () => ({}), nav: () => {}, login: { failure: () => 'busy', stopped: () => false }, log: () => {} })
  other.unusable('busy')
  assert.ok(!(await show(other)).includes(AGAIN))
})

test('#8043 用到一半停下來：群組畫面換成同一句話和「重新登入」', async () => {
  const w = world({ stale: true })
  const { login } = await w.settle()
  const signedOut = Object.assign(new Error('x'), { code: (await import('../../ui/lib/web/web-backend.mjs')).SIGNED_OUT_CODE })
  const host = createLiffHost({ backend: { call: async () => { throw signedOut } }, login })
  const app = createLiffApp({ hostCall: host.invoke, nav: () => {}, login, log: () => {} })
  await app.open({ kind: 'list' })
  assert.deepEqual([app.state.page, app.state.text, app.needLogin(), w.line], ['unusable', LIFF_TEXT[LIFF_AGAIN_REASON], true, 1])
})
