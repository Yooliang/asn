import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { connect, listenLocal, sleep } from '../app/test/smoke/lib/cdp-lib.mjs'
import { findBrowser } from '../app/test/smoke/smoke-lib.mjs'
import { isMainScript } from '../build/lib/root.mjs'
import { RELAY_URL } from '../shared/backend-config.mjs'
import { DIST } from './build.mjs'
import { makeWebappServer } from './serve.mjs'

export const HOUR_MS = 60 * 60_000
export const STEP_MS = 60_000
const RELAY = new URL(RELAY_URL)
const NODE = 'w-measure01'
const USER = '11111111-1111-4111-8111-111111111111'

const b64url = s => Buffer.from(s).toString('base64url')
export const fakeJwt = (nowMs, email = 'measure@example.com') =>
  [b64url('{"alg":"HS256","typ":"JWT"}'), b64url(JSON.stringify({ sub: USER, email, exp: Math.floor(nowMs / 1000) + 30 * 86400, role: 'authenticated' })), b64url('sig')].join('.')

export function answerOf(action, body, { rooms = [] } = {}) {
  switch (action) {
    case 'whoami': return { node: NODE, tenant: 't-measure', user: USER, kind: 'web', web_link: true, web_uplink: false, bell_topic: `bell-${NODE}` }
    case 'web_login': case 'web_register': return { ok: true, node: NODE, bell_topic: `bell-${NODE}` }
    case 'link_token': return { token: 'link-token-measure', push: true }
    case 'list': return { members: [{ id: NODE, name: '網頁', kind: 'web', agents: [] }] }
    case 'room_list': return { rooms }
    case 'inbox': case 'inbox_peek': return { messages: [] }
    case 'resume': return { v: 1, mail: [], rooms: [], cursor: { v: 1, mail: body?.cursor?.mail ?? null, rooms: body?.cursor?.rooms ?? {} }, has_more: false }
    case 'read_sync': return { marks: {} }
    case 'sent_status': return { status: [] }
    case 'asn_presence': return { ok: true }
    case 'launchers': return { launchers: [] }
    case 'account_device_prefs': return { prefs: null }
    case 'account_chat_pins': return { pins: null }
    case 'account_projects': return { projects: [] }
    case 'account_settings': return { ai_wake_limit: 3, other_account_auto: false, web_idle_minutes: 240 }
    case 'account_name': return { name: '量測' }
    case 'quota_read': return { accounts: [] }
    case '/rest/v1/asn_site_releases': return []
    default: return {}
  }
}

const FAKE_SOCKET = String.raw`(() => {
  const real = globalThis.WebSocket
  const tally = globalThis.__linkTally = { opened: 0, bells: 0, sent: {}, req: {}, bell: {} }
  class FakeLink extends EventTarget {
    constructor(url, protocols) {
      super()
      this.url = url; this.protocol = Array.isArray(protocols) ? protocols[0] ?? '' : protocols ?? ''; this.readyState = 0; this.binaryType = 'blob'; this.bufferedAmount = 0
      this.bell = new URL(url).pathname.includes('/realtime/')
      if (this.bell) tally.bells++
      else tally.opened++
      setTimeout(() => { this.readyState = 1; this.#fire('open', new Event('open')) }, 50)
    }
    #fire(type, ev) { const h = this['on' + type]; if (typeof h === 'function') h.call(this, ev); this.dispatchEvent(ev) }
    #reply(frame) { setTimeout(() => { if (this.readyState === 1) this.#fire('message', new MessageEvent('message', { data: JSON.stringify(frame) })) }, 20) }
    send(data) {
      let f = null
      try { f = JSON.parse(typeof data === 'string' ? data : new TextDecoder().decode(data)) } catch { tally.unreadable = (tally.unreadable ?? 0) + 1; return }
      if (this.bell) {
        tally.bell[f.event] = (tally.bell[f.event] ?? 0) + 1
        if (f.event === 'phx_join' || f.event === 'heartbeat') this.#reply({ topic: f.topic, event: 'phx_reply', payload: { status: 'ok', response: {} }, ref: f.ref, join_ref: f.join_ref ?? f.ref })
        return
      }
      tally.sent[f.t] = (tally.sent[f.t] ?? 0) + 1
      if (f.t === 'hello') this.#reply({ v: 1, t: 'hello' })
      else if (f.t === 'ping') this.#reply({ v: 1, t: 'pong' })
      else if (f.t === 'req') { tally.req[f.a] = (tally.req[f.a] ?? 0) + 1; this.#reply({ v: 1, t: 'res', id: f.id, status: 200, b: {} }) }
    }
    close(code = 1000, reason = '') { if (this.readyState >= 2) return; this.readyState = 3; this.#fire('close', new CloseEvent('close', { code, reason, wasClean: true })) }
  }
  for (const k of ['CONNECTING', 'OPEN', 'CLOSING', 'CLOSED']) FakeLink[k] = real[k]
  globalThis.WebSocket = function (url, protocols) {
    return new URL(url).host === ${JSON.stringify(RELAY.host)} ? new FakeLink(url, protocols) : new real(url, protocols)
  }
  Object.assign(globalThis.WebSocket, { CONNECTING: 0, OPEN: 1, CLOSING: 2, CLOSED: 3 })
})()`

const seedCredential = nowMs => `(() => {
  if (location.hostname === '127.0.0.1' && !localStorage.getItem('asnBrowserCredential')) localStorage.setItem('asnBrowserCredential', ${JSON.stringify(JSON.stringify({ access: fakeJwt(nowMs), refresh: 'refresh-measure', expiresAt: nowMs + 6 * HOUR_MS, loginAt: nowMs, lastUsedAt: nowMs }))})
})()`

const actionOf = url => {
  const u = new URL(url)
  return u.searchParams.get('action') ?? `${u.pathname}`
}

function launch(browserPath) {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'asn-measure-'))
  const root = typeof process.getuid === 'function' && process.getuid() === 0
  const child = spawn(browserPath, ['--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--disable-extensions', '--disable-background-networking', ...(root ? ['--no-sandbox'] : []), `--user-data-dir=${profile}`, '--remote-debugging-port=0', 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] })
  const portFile = path.join(profile, 'DevToolsActivePort')
  const ready = (async () => {
    for (let i = 0; i < 200 && !fs.existsSync(portFile) && child.exitCode === null; i++) await sleep(150)
    if (!fs.existsSync(portFile)) throw new Error('瀏覽器沒有開出偵錯連線')
    const [port, wsPath] = fs.readFileSync(portFile, 'utf8').trim().split('\n')
    return `ws://127.0.0.1:${port}${wsPath}`
  })()
  return { child, profile, ready }
}

export async function measureHour({ browserPath, minutes = 60, page = '/', rooms = [], log = () => {} } = {}) {
  const server = makeWebappServer(DIST)
  const base = await listenLocal(server)
  const browser = launch(browserPath)
  const counts = {}
  const problems = []
  let cdp = null
  try {
    cdp = await connect(await browser.ready)
    const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank' })
    const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true })
    const S = (method, params = {}) => cdp.send(method, params, sessionId)
    let budgetDone = null
    cdp.on(async d => {
      if (d.sessionId !== sessionId) return
      if (d.method === 'Emulation.virtualTimeBudgetExpired') budgetDone?.()
      if (d.method === 'Runtime.consoleAPICalled' && ['warning', 'error', 'log'].includes(d.params.type)) {
        const text = d.params.args.map(a => a.value ?? a.description ?? '').join(' ').slice(0, 240)
        if (!problems.includes(text)) problems.push(text)
      }
      if (d.method === 'Runtime.exceptionThrown') problems.push(d.params.exceptionDetails.exception?.description ?? d.params.exceptionDetails.text)
      if (d.method !== 'Fetch.requestPaused') return
      const { requestId, request } = d.params
      const action = actionOf(request.url)
      if (request.method === 'OPTIONS') {
        await S('Fetch.fulfillRequest', { requestId, responseCode: 204, responseHeaders: [{ name: 'access-control-allow-origin', value: base }, { name: 'access-control-allow-headers', value: '*' }, { name: 'access-control-allow-methods', value: 'GET, POST, OPTIONS' }, { name: 'access-control-allow-credentials', value: 'true' }] }).catch(e => problems.push(`回應 ${action} 失敗：${e.message}`))
        return
      }
      counts[action] = (counts[action] ?? 0) + 1
      let body = null
      try { body = request.postData ? JSON.parse(request.postData) : null } catch (e) { problems.push(`${action} 的請求本文讀不懂：${e.message}`) }
      const out = JSON.stringify(answerOf(action, body, { rooms }))
      await S('Fetch.fulfillRequest', { requestId, responseCode: 200, responseHeaders: [{ name: 'content-type', value: 'application/json' }, { name: 'access-control-allow-origin', value: base }, { name: 'access-control-allow-credentials', value: 'true' }], body: Buffer.from(out).toString('base64') }).catch(e => problems.push(`回應 ${action} 失敗：${e.message}`))
    })
    for (const domain of ['Runtime', 'Page', 'Network']) await S(`${domain}.enable`)
    await S('Fetch.enable', { patterns: [{ urlPattern: `${RELAY.origin}/*` }] })
    const start = Date.now()
    await S('Page.addScriptToEvaluateOnNewDocument', { source: FAKE_SOCKET })
    await S('Page.addScriptToEvaluateOnNewDocument', { source: seedCredential(start) })
    await S('Emulation.setDeviceMetricsOverride', { width: 1200, height: 800, deviceScaleFactor: 1, mobile: false })
    await S('Emulation.setFocusEmulationEnabled', { enabled: true })
    await S('Page.navigate', { url: `${base}${page}` })
    await sleep(5000)
    if (process.env.MEASURE_DEBUG) log((await S('Runtime.evaluate', { expression: 'location.href + " | " + document.body.innerText.slice(0, 600)', returnByValue: true })).result.value)
    const before = { ...counts }
    log(`開頁後 5 秒（真時間）：${JSON.stringify(before)}`)
    for (const k of Object.keys(counts)) counts[k] = 0
    for (let m = 0; m < minutes; m++) {
      const done = new Promise(r => { budgetDone = r })
      await S('Emulation.setVirtualTimePolicy', { policy: 'pauseIfNetworkFetchesPending', budget: STEP_MS })
      await Promise.race([done, sleep(20_000)])
      if ((m + 1) % 10 === 0) log(`快轉 ${m + 1} 分鐘：${JSON.stringify(counts)}`)
    }
    const link = await S('Runtime.evaluate', { expression: 'JSON.stringify(globalThis.__linkTally ?? null)', returnByValue: true })
    return { startup: before, hour: { ...counts }, link: JSON.parse(link.result.value ?? 'null'), problems }
  } finally {
    cdp?.close()
    if (browser.child.exitCode === null) {
      const gone = new Promise(r => browser.child.once('exit', r))
      browser.child.kill('SIGKILL')
      await Promise.race([gone, sleep(5000)])
    }
    server.close()
    try { fs.rmSync(browser.profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }) } catch (e) { console.warn(`暫存的瀏覽器資料夾沒刪乾淨：${browser.profile}（${e.code ?? e.message}）`) }
  }
}

if (isMainScript(import.meta.url)) {
  const arg = k => process.argv.find(a => a.startsWith(`--${k}=`))?.slice(k.length + 3)
  const browserPath = arg('browser') || findBrowser()
  const minutes = Number(arg('minutes') ?? 60)
  const r = await measureHour({ browserPath, minutes, page: arg('page') ?? '/', log: s => console.log(s) })
  const total = Object.values(r.hour).reduce((a, b) => a + b, 0)
  console.log(JSON.stringify({ ...r, total }, null, 2))
}
