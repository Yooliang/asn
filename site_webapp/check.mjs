import path from 'node:path'
import { isMainScript } from '../build/lib/root.mjs'
import { closeTarget, evalValue, listenLocal, makeBrowserSession, openTarget, sleep } from '../app/test/smoke/lib/cdp-lib.mjs'
import { findBrowser } from '../app/test/smoke/smoke-lib.mjs'
import { eachFlag, printVerdict, takeDriverFlag } from '../build/lib/cli-flags.mjs'
import { RELAY_URL } from '../shared/backend-config.mjs'
import { MISSING_TEMPLATE_TEXT, ROOT_RENDER_NAME } from '../build/lib/precompile-templates.mjs'
import { DIST } from './build.mjs'
import { makeWebappServer } from './serve.mjs'

const WAIT_MS = 30_000
const RELAY_HOST = new URL(RELAY_URL).host

export const CSP_WORDS = /Content Security Policy|Refused to|unsafe-eval|EvalError/i

export const judgeEvent = (method, p, base) => {
  if (method === 'Runtime.exceptionThrown') {
    const text = p.exceptionDetails.exception?.description ?? p.exceptionDetails.text
    return `未捕捉的錯誤：${text}`
  }
  if (method === 'Runtime.consoleAPICalled' && p.type === 'error') return `主控台錯誤：${p.args.map(a => a.value ?? a.description ?? '').join(' ')}`
  if (method === 'Log.entryAdded' && (p.entry.level === 'error' || CSP_WORDS.test(p.entry.text))) return `瀏覽器錯誤：${p.entry.text} ${p.entry.url ?? ''}`
  if (method === 'Network.requestWillBeSent') {
    const url = p.request.url
    if (/^(data|blob|about):/.test(url) || url.startsWith(`${base}/`)) return ''
    return new URL(url).host === RELAY_HOST ? '' : `對外連線：${url}`
  }
  if (method === 'Network.webSocketCreated') return new URL(p.url).host === RELAY_HOST ? '' : `對外連線：${p.url}`
  return ''
}

const PRECOMPILED_PROBE = `(async () => {
  const kit = await import('/lib/core/ui-kit.mjs')
  const box = document.createElement('div')
  const app = Vue.createApp(kit.AsnButton, { type: 'button' })
  app.mount(box)
  const drawn = box.querySelector('button') !== null
  let refused = ''
  try { Vue.createApp({ template: '<i>__none__</i>' }).mount(document.createElement('div')) } catch (e) { refused = String(e.message ?? e) }
  return { drawn, rootRender: typeof globalThis.${ROOT_RENDER_NAME}, refused, loginButtons: document.querySelectorAll('#web-login .login-btn').length }
})()`

const readArgs = argv => {
  const opts = { only: [], timeoutMs: WAIT_MS, browser: '' }
  eachFlag(argv, (flag, value, raw) => {
    if (!takeDriverFlag(opts, flag, value)) throw new Error(`看不懂的參數：${raw}`)
  })
  return opts
}

const checkPage = async (cdp, base, timeoutMs) => {
  const { targetId, sessionId, S } = await openTarget(cdp)
  const problems = []
  const off = cdp.on(d => {
    if (d.sessionId !== sessionId) return
    const p = judgeEvent(d.method, d.params, base)
    if (p) problems.push(p)
  })
  try {
    for (const domain of ['Runtime', 'Page', 'Log', 'Network']) await S(`${domain}.enable`)
    await S('Emulation.setDeviceMetricsOverride', { width: 1200, height: 800, deviceScaleFactor: 1, mobile: false })
    await S('Page.navigate', { url: `${base}/` })
    const end = Date.now() + timeoutMs
    let loaded = false
    while (!loaded && Date.now() < end) {
      loaded = Boolean(await evalValue(S, `typeof globalThis.${ROOT_RENDER_NAME} === 'function' && typeof Vue !== 'undefined'`).catch(() => false))
      if (!loaded) await sleep(200)
    }
    if (!loaded) throw new Error('網頁啟動後一直沒有載入預先編譯的畫面樣板')
    await sleep(1500)
    const got = await evalValue(S, PRECOMPILED_PROBE, true)
    if (!got.drawn) problems.push('預先編譯的元件（共用按鈕）沒有畫出來')
    if (got.rootRender !== 'function') problems.push('根畫面的預先編譯函式不見了')
    if (got.loginButtons !== 2) problems.push(`沒登入時應該出現登入畫面（Google 與 GitHub 兩顆按鈕），實際有 ${got.loginButtons} 顆`)
    if (!got.refused.includes(MISSING_TEMPLATE_TEXT)) problems.push(`沒預先編譯的樣板應該被拒絕，實際是：${got.refused || '沒有丟錯'}`)
  } catch (e) {
    problems.push(`檢查本身出錯：${e.message}`)
  } finally {
    off()
    await closeTarget(cdp, targetId)
  }
  return problems
}

const SIGNED_OUT_NOTICE = '已登出，請重新登入'

const SEED_CREDENTIAL = `(() => { const t = Date.now(); localStorage.setItem('asnBrowserCredential', JSON.stringify({ access: 'seed', refresh: 'seed', expiresAt: t + 3600000, loginAt: t, lastUsedAt: t })) })()`

const CORS = [
  { name: 'access-control-allow-origin', value: '*' },
  { name: 'access-control-allow-headers', value: '*' },
  { name: 'access-control-allow-methods', value: '*' },
]

const checkSignedOut = async (cdp, base, timeoutMs) => {
  const { targetId, sessionId, S } = await openTarget(cdp)
  const problems = []
  const off = cdp.on(d => {
    if (d.sessionId !== sessionId) return
    if (d.method === 'Fetch.requestPaused') {
      const preflight = d.params.request.method === 'OPTIONS'
      void S('Fetch.fulfillRequest', {
        requestId: d.params.requestId,
        responseCode: preflight ? 204 : 401,
        responseHeaders: preflight ? CORS : [...CORS, { name: 'content-type', value: 'application/json' }],
        body: preflight ? '' : Buffer.from('{"error":"unauthorized"}').toString('base64'),
      }).catch(() => {})
      return
    }
    const p = judgeEvent(d.method, d.params, base)
    if (p && !/^瀏覽器錯誤：Failed to load resource: the server responded with a status of 401/.test(p)) problems.push(p)
  })
  try {
    for (const domain of ['Runtime', 'Page', 'Log', 'Network']) await S(`${domain}.enable`)
    await S('Fetch.enable', { patterns: [{ urlPattern: `${RELAY_URL}/*` }] })
    await S('Page.addScriptToEvaluateOnNewDocument', { source: SEED_CREDENTIAL })
    await S('Page.navigate', { url: `${base}/` })
    const end = Date.now() + timeoutMs
    let seen = { buttons: 0, text: '', stored: true }
    while (Date.now() < end) {
      seen = await evalValue(S, `({ buttons: document.querySelectorAll('#web-login .login-btn').length, text: document.querySelector('#web-login')?.textContent ?? '', stored: localStorage.getItem('asnBrowserCredential') !== null })`).catch(() => seen)
      if (seen.buttons === 2) break
      await sleep(300)
    }
    if (seen.buttons !== 2) problems.push(`後台回 401 之後畫面要回到登入畫面（兩顆登入按鈕），實際有 ${seen.buttons} 顆`)
    if (!seen.text.includes(SIGNED_OUT_NOTICE)) problems.push(`後台回 401 之後登入畫面要寫「${SIGNED_OUT_NOTICE}」，實際是：${seen.text.slice(0, 80)}`)
    if (seen.stored) problems.push('後台回 401 之後本機的登入憑證要清掉')
  } catch (e) {
    problems.push(`登入被清掉的檢查本身出錯：${e.message}`)
  } finally {
    off()
    await closeTarget(cdp, targetId)
  }
  return problems
}

const run = async () => {
  const opts = readArgs(process.argv.slice(2))
  const server = makeWebappServer(DIST)
  const failed = []
  const session = makeBrowserSession({ dirs: [] })
  await session.run({
    browserPath: findBrowser({ explicit: opts.browser }), tmpPrefix: 'asn-webapp-check-', fatal: m => { throw new Error(m) },
    onError: e => failed.push(`瀏覽器出錯：${e.message}`),
    body: async cdp => {
      const base = await listenLocal(server)
      failed.push(...await checkPage(cdp, base, opts.timeoutMs))
      failed.push(...await checkSignedOut(cdp, base, opts.timeoutMs))
    },
  })
  server.close()
  if (failed.length) console.error(failed.join('\n'))
  printVerdict({ ok: !failed.length, message: failed.length ? `${failed.length} 個問題` : `網頁版打開起得來，預先編譯的樣板可用，沒有安全政策違規、沒有對外連線（輸出：${path.relative(process.cwd(), DIST) || DIST}）` })
  process.exitCode = failed.length ? 1 : 0
}

if (isMainScript(import.meta.url)) {
  run().catch(e => { console.error(e.message); process.exitCode = 1 })
}
