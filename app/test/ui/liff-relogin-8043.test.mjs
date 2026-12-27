import { test } from 'node:test'
import assert from 'node:assert/strict'
import { LIFF_AGAIN_REASON, LIFF_TEXT, LIFF_TRIP_KEY, LIFF_TRIP_MS, createLiffLogin } from '../../ui/lib/liff/liff-login.mjs'
import { LiffApp, createLiffApp } from '../../ui/lib/liff/liff-app.mjs'
import { createLiffHost } from '../../ui/lib/liff/liff-host.mjs'
import { mountLiff } from '../../ui/lib/liff/liff-boot.mjs'
import { createLiffShare } from '../../ui/lib/liff/liff-share.mjs'
import { browserLocks } from '../helpers/browser-locks.mjs'
import { mountComponent } from '../helpers/render.mjs'

const AGAIN = '重新登入'
const HOUR = 3_600_000
const INVITE = '/i/Ab3dEf9hIjKlMn0pQrStUv'
const START = Date.UTC(2026, 11, 26)
const MINUTE = 60_000
const NET_DOWN = Object.assign(new Error('Failed to fetch'), { name: 'TypeError' })
const sdkError = (code, text = code) => Object.assign(new Error(text), { code })
const shelf = () => { const kept = new Map(); return { getItem: k => kept.get(k) ?? null, setItem: (k, v) => { kept.set(k, v) } } }

function world({ inClient = false, stale = false, forgets = false, trips = shelf() } = {}) {
  const w = { at: START, path: INVITE, code: false, line: 0, reloads: 0, logs: [], broken: null }
  let kept = null
  let verifier = false
  let left = false
  const issue = () => ({ accessEnds: w.at + 12 * HOUR, exp: Math.floor((stale ? w.at - HOUR : w.at + HOUR) / 1000) })
  const leave = path => { left = true; w.path = path }
  const sdk = {
    init: async () => {
      if (w.broken) {
        if (w.code) verifier = false
        throw w.broken
      }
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

test('#8043 在 LINE 按取消、或這台時間快一小時以上：在 LINE 停多久回來都寫沒登入成功，可重新登入；沒去過 LINE 的照舊寫無法使用', async () => {
  for (const why of [sdkError('INIT_FAILED', 'access_denied: User canceled'), sdkError('INVALID_ID_TOKEN', 'Invalid "exp" value in ID_TOKEN')]) {
    for (const stay of [5_000, 10 * MINUTE]) {
      const w = world()
      assert.equal((await w.page().boot()).reason, 'redirecting')
      w.broken = why
      w.at += stay
      const back = w.page()
      assert.equal((await back.boot()).reason, LIFF_AGAIN_REASON, `${why.code} ${stay}`)
      w.broken = null
      assert.deepEqual([(await w.settle(back, back.again())).got, w.line], [{ ok: true }, 2])
    }
    const fresh = world()
    fresh.broken = why
    assert.equal((await fresh.page().boot()).reason, 'unusable')
  }
})

test('#8043 從 LINE 回來時斷線或 LINE 太忙：給「重試」；隔多久、試幾次才接上，都不會自己又跳去 LINE，要按「重新登入」才去', async () => {
  for (const [why, reason] of [[NET_DOWN, 'offline'], [sdkError('UNKNOWN'), 'busy']]) {
    const w = world()
    assert.equal((await w.page().boot()).reason, 'redirecting')
    w.broken = why
    w.at += 5_000
    let page = w.page()
    for (let i = 0; i < 3; i++) {
      assert.deepEqual([(await page.boot()).reason, page.stopped(), w.line], [reason, false, 1], `第 ${i + 1} 次`)
      w.at += 10 * MINUTE
      page.holdTrip()
      w.at += 5_000
      page = w.page()
    }
    w.broken = null
    assert.deepEqual([(await page.boot()).reason, page.stopped(), w.line], [LIFF_AGAIN_REASON, true, 1])
    assert.deepEqual([(await w.settle(page, page.again())).got, w.line, w.path], [{ ok: true }, 2, INVITE])
  }
})

test('#8043 還沒去過 LINE 就斷線：重試接上後照常去登入一次', async () => {
  const w = world()
  w.broken = NET_DOWN
  const first = w.page()
  assert.equal((await first.boot()).reason, 'offline')
  first.holdTrip()
  w.broken = null
  assert.deepEqual([(await w.settle()).got, w.line], [{ ok: true }, 1])
})

test('#8043 登入成功就不算剛去過，在 LINE 停很久才回來也一樣：馬上又到期會自己再去一次；馬上重新整理連不上 LINE，是檢查網路、可重試', async () => {
  for (const stay of [5_000, 10 * MINUTE]) {
    const w = world()
    assert.equal((await w.page().boot()).reason, 'redirecting')
    w.at += stay
    const { login, got } = await w.settle()
    assert.deepEqual([got, w.line], [{ ok: true }, 1])
    login.holdTrip()
    w.sdk.logout()
    assert.deepEqual([(await w.settle()).got, w.line], [{ ok: true }, 2])
    w.broken = NET_DOWN
    assert.equal((await w.page().boot()).reason, 'offline')
    w.broken = sdkError('INVALID_CONFIG')
    assert.equal((await w.page().boot()).reason, 'unusable')
  }
})

test('#8043 這台的時間往回調過：不算剛去過，照樣自己去一次', async () => {
  const w = world()
  assert.equal((await w.page().boot()).reason, 'redirecting')
  w.sdk.logout()
  w.at -= HOUR
  assert.deepEqual([(await w.page().boot()).reason, w.line], ['redirecting', 2])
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

const openPage = async login => {
  let made = null
  const where = { pathname: INVITE, reload: () => { where.reloads() }, reloads: () => {} }
  const Vue = { reactive: x => globalThis.Vue?.reactive?.(x) ?? x, createApp: (_c, props) => { made = props; return { component() {}, mount() {} } } }
  const page = { location: where, history: { state: null, pushState() {}, replaceState() {} }, addEventListener() {} }
  await mountLiff({ Vue, login, hostCall: async () => ({}), page, log: () => {} }).done
  return { props: made, where }
}

test('#8043 從 LINE 回來時斷線：畫面只有「重試」；按了重新載入，接上後畫面只有「重新登入」，按了才去 LINE', async () => {
  const w = world()
  assert.equal((await w.page().boot()).reason, 'redirecting')
  w.broken = NET_DOWN
  w.at += 5_000
  const lost = await openPage(w.page())
  const buttons = m => [...m.container.querySelectorAll('button')].map(b => b.textContent.trim())
  let next = null
  lost.where.reloads = () => { next = w.page() }
  const m = mountComponent(LiffApp, lost.props)
  try {
    assert.deepEqual(buttons(m), ['重試'])
    w.at += 10 * MINUTE
    w.broken = null
    m.find('button').click()
  } finally { m.unmount() }
  const n = mountComponent(LiffApp, (await openPage(next)).props)
  try {
    assert.ok(n.container.textContent.includes(LIFF_TEXT[LIFF_AGAIN_REASON]))
    assert.deepEqual([buttons(n), w.line], [[AGAIN], 1])
    n.find('button').click()
    assert.equal(w.line, 2)
  } finally { n.unmount() }
})

function twoWindows() {
  const b = { at: START, kept: null, verifier: 0, codes: 0, logins: 0, live: '', name: `${process.pid}-${Math.random()}` }
  const locks = browserLocks()
  const makeChannel = name => { const c = new BroadcastChannel(`${b.name}/${name}`); c.unref(); return c }
  const idToken = () => `${btoa('{}')}.${btoa(JSON.stringify({ sub: 'Uabc', n: b.codes }))}.s`
  b.open = () => {
    const w = { line: 0, code: 0, away: false, trips: shelf() }
    let token = ''
    const session = { deviceId: () => 'D', setToken: t => { token = t }, clearToken: () => { token = '' }, signedIn: () => token !== '', token: () => token }
    const sdk = {
      init: async () => {
        if (b.kept && b.kept.accessEnds <= b.at) b.kept = null
        const { code } = w
        w.code = 0
        if (b.kept || !code || !b.verifier) return
        const mine = code === b.verifier
        b.verifier = 0
        if (!mine) throw sdkError('INIT_FAILED', 'code_verifier does not match')
        b.kept = { accessEnds: b.at + 12 * HOUR, exp: Math.floor((b.at + HOUR) / 1000), id: idToken() }
      },
      isLoggedIn: () => b.kept !== null,
      isInClient: () => false,
      logout: () => { b.kept = null; b.verifier = 0 },
      login: () => { w.line += 1; w.code = b.verifier = b.codes += 1; w.away = true },
      getIDToken: () => b.kept?.id ?? null,
      getDecodedIDToken: () => b.kept,
    }
    w.load = () => {
      token = ''
      w.away = false
      w.login = createLiffLogin({
        sdk, liffId: 'x', base: 'https://relay.example.test', session, trips: w.trips, now: () => b.at, here: () => 'https://line.example.test/', reload: () => { w.away = true }, log: () => {},
        fetchFn: async () => ({ ok: true, status: 200, json: async () => ({ access_token: b.live = `T${b.logins += 1}` }) }),
        share: createLiffShare({ locks, makeChannel, setTimer: (fn, ms) => setTimeout(fn, ms / 10), log: () => {} }),
      })
      return w.login.boot()
    }
    return w
  }
  b.calm = async (windows, outs) => {
    const got = await Promise.all(outs)
    for (let i = 0; i < 20 && windows.some(w => w.away); i++) {
      b.at += 5_000
      await Promise.all(windows.map(async (w, n) => { if (w.away) got[n] = await w.load() }))
    }
    return got.map(x => (x.ok ? 'ok' : x.reason))
  }
  return b
}

test('#8043 兩個視窗同時到期：各去 LINE 最多一次，不會輪流把對方登出一直跳；沒接上的按「重新登入」就好', async () => {
  for (const [hours, how] of [[2, 'load'], [13, 'load'], [2, 'renew'], [13, 'renew']]) {
    const b = twoWindows()
    const windows = [b.open(), b.open()]
    await b.calm(windows, [windows[0].load()])
    await b.calm(windows, [Promise.resolve({ ok: true }), windows[1].load()])
    for (const w of windows) w.line = 0
    b.at += hours * HOUR
    const got = await b.calm(windows, windows.map(w => (how === 'load' ? w.load() : w.login.renew())))
    const why = `${hours} ${how} ${got}`
    assert.ok(windows.every(w => w.line <= 1 && !w.away), why)
    assert.ok(got.every(x => x === 'ok' || x === LIFF_AGAIN_REASON), why)
    for (const [n, w] of windows.entries()) {
      if (got[n] === 'ok') continue
      assert.deepEqual(await b.calm(windows, windows.map((_, i) => (i === n ? w.login.again() : { ok: true }))), ['ok', 'ok'], why)
      assert.equal(w.line, 2, why)
    }
  }
})

test('#8043 去過 LINE 回來，拿到別的視窗的登入也算成功：下次到期照樣自己去', async () => {
  const b = twoWindows()
  const [x, y] = [b.open(), b.open()]
  await b.calm([x], [x.load()])
  y.trips.setItem(LIFF_TRIP_KEY, String(b.at))
  b.at += 5_000
  assert.deepEqual([await y.load(), y.line, y.trips.getItem(LIFF_TRIP_KEY)], [{ ok: true, shared: true }, 0, ''])
})
