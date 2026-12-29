import { connect, openTarget, sleep } from './lib/cdp-lib.mjs'
import { injectSource, tableFor, findBrowser } from './smoke-lib.mjs'
import { makeStaticServer } from './lib/cdp-lib.mjs'
import { listenLocal } from './lib/cdp-lib.mjs'
import { spawn } from 'node:child_process'
import { uiDir } from '../../../build/lib/root.mjs'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const arg = k => process.argv.find(a => a.startsWith(`--${k}=`))?.slice(k.length + 3)
const minutes = Number(arg('minutes') ?? 60)
const paceOn = arg('pace') ?? 'caught'
const PACE = {
  caught: { mail_ms: 600000, for_ms: 150000, pull: false, list_ms: 300000, resume_ms: 600000 },
  slow: { mail_ms: 600000, for_ms: 150000, pull: false, list_ms: 300000 },
  none: null,
}[paceOn]
if (PACE && arg('mail')) PACE.mail_ms = Number(arg('mail'))

const COUNT = `(() => {
  const n = (globalThis.__deskCalls = {})
  globalThis.__smokeAround.push(async (c, a, next) => {
    n[c] = (n[c] || 0) + 1
    if (${JSON.stringify(arg('tells') === '1')} && c === 'update_remote_status') return { nodes: [], tells: true }
    try { return await next(c, a) } catch (e) { if (String(e).includes('not found')) return null; throw e }
  })
  const pace = ${JSON.stringify(PACE)}
  if (pace) {
    const tell = () => { for (const fn of ((globalThis.__smokeListeners || {})['relay-pace'] || [])) fn({ event: 'relay-pace', payload: JSON.parse(JSON.stringify(pace)) }) }
    setTimeout(tell, 1500)
    setInterval(tell, 60000)
  }
})()`

const server = makeStaticServer(uiDir)
const base = await listenLocal(server)
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'asn-measure-desk-'))
const browser = { child: spawn(findBrowser({ explicit: arg('browser') || '' }), ['--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--disable-extensions', '--disable-background-networking', ...(process.getuid?.() === 0 ? ['--no-sandbox'] : []), `--user-data-dir=${profile}`, '--remote-debugging-port=0', 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] }) }
const portFile = path.join(profile, 'DevToolsActivePort')
for (let i = 0; i < 200 && !fs.existsSync(portFile); i++) await sleep(150)
const [port, wsPath] = fs.readFileSync(portFile, 'utf8').trim().split('\n')
const cdp = await connect(`ws://127.0.0.1:${port}${wsPath}`)
const problems = []
try {
  const { S, sessionId } = await openTarget(cdp)
  let budgetDone = null
  cdp.on(d => {
    if (d.sessionId !== sessionId) return
    if (d.method === 'Emulation.virtualTimeBudgetExpired') budgetDone?.()
    if (d.method === 'Runtime.exceptionThrown') problems.push(d.params.exceptionDetails.exception?.description ?? d.params.exceptionDetails.text)
  })
  await S('Runtime.enable'); await S('Page.enable')
  await S('Emulation.setDeviceMetricsOverride', { width: 1200, height: 800, deviceScaleFactor: 1, mobile: false })
  await S('Emulation.setFocusEmulationEnabled', { enabled: true })
  await S('Page.addScriptToEvaluateOnNewDocument', { source: injectSource(tableFor({ state: { signedIn: true } })) })
  await S('Page.addScriptToEvaluateOnNewDocument', { source: COUNT })
  await S('Page.navigate', { url: `${base}/${arg('page') ?? 'pages/list/list.html'}` })
  await sleep(6000)
  const read = async () => JSON.parse((await S('Runtime.evaluate', { expression: 'JSON.stringify(globalThis.__deskCalls || {})', returnByValue: true })).result.value)
  const startup = await read()
  await S('Runtime.evaluate', { expression: 'for (const k of Object.keys(globalThis.__deskCalls)) globalThis.__deskCalls[k] = 0' })
  for (let m = 0; m < minutes; m++) {
    const done = new Promise(r => { budgetDone = r })
    await S('Emulation.setVirtualTimePolicy', { policy: 'pauseIfNetworkFetchesPending', budget: 60000 })
    await Promise.race([done, sleep(20000)])
  }
  const hour = Object.fromEntries(Object.entries(await read()).filter(([, v]) => v > 0))
  const mounted = (await S('Runtime.evaluate', { expression: '!!document.querySelector("#app.win")', returnByValue: true })).result.value
  console.log(JSON.stringify({ pace: paceOn, minutes, mounted, startup, hour, problems: problems.slice(0, 8) }, null, 2))
} finally {
  cdp.close()
  browser.child.kill('SIGKILL')
  server.close()
}
