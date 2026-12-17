import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { capturePng, closeTarget, evalValue, listenLocal, makeBrowserSession, openTarget } from '../app/test/smoke/lib/cdp-lib.mjs'
import { findBrowser } from '../app/test/smoke/smoke-lib.mjs'
import { eachFlag, printVerdict, takeDriverFlag } from '../build/lib/cli-flags.mjs'
import { writeFileDeep } from '../build/lib/file-out.mjs'
import { DIST } from './build.mjs'
import { linkGuardProblems } from './lib/link-guard-check.mjs'
import { makePreviewServer } from './serve.mjs'

const WAIT_MS = 30_000
const SETTLE_MS = 500   // 走到定位後再收一下遲到的錯誤
const nap = ms => new Promise(r => setTimeout(r, ms))

const readArgs = argv => {
  const opts = { only: [], skins: [], shots: '', out: '', timeoutMs: WAIT_MS, browser: '' }
  eachFlag(argv, (flag, value, raw) => {
    if (flag === '--skin') opts.skins.push(...String(value() ?? '').split(',').filter(Boolean))
    else if (flag === '--shots') opts.shots = path.resolve(value() ?? '')
    else if (!takeDriverFlag(opts, flag, value)) throw new Error(`看不懂的參數：${raw}`)
  })
  return opts
}

// 開一個分頁到 url，邊跑邊收錯誤與對外連線；body 做完就關掉
const withPage = async (cdp, { base, width, height, mobile }, body) => {
  const { targetId, sessionId, S } = await openTarget(cdp)
  const problems = []
  const off = cdp.on(d => {
    if (d.sessionId !== sessionId) return
    const p = d.params
    if (d.method === 'Runtime.exceptionThrown') problems.push(`未捕捉的錯誤：${p.exceptionDetails.exception?.description ?? p.exceptionDetails.text}`)
    if (d.method === 'Runtime.consoleAPICalled' && p.type === 'error') problems.push(`主控台錯誤：${p.args.map(a => a.value ?? a.description ?? '').join(' ')}`)
    if (d.method === 'Log.entryAdded' && p.entry.level === 'error') problems.push(`瀏覽器錯誤：${p.entry.text} ${p.entry.url ?? ''}`)
    if (d.method === 'Network.requestWillBeSent' && !/^(data|blob|about):/.test(p.request.url) && !p.request.url.startsWith(`${base}/`)) problems.push(`對外連線：${p.request.url}`)
    if (d.method === 'Network.webSocketCreated') problems.push(`對外連線：${p.url}`)
  })
  try {
    for (const domain of ['Runtime', 'Page', 'Log', 'Network']) await S(`${domain}.enable`)
    await S('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile })
    await body(S)
  } catch (e) {
    problems.push(`檢查本身出錯：${e.message}`)
  } finally {
    off()
    await closeTarget(cdp, targetId)
  }
  return problems
}

const until = async (S, expr, timeoutMs) => {
  const end = Date.now() + timeoutMs
  for (;;) {
    const v = await evalValue(S, expr).catch(() => null)
    if (v) return v
    if (Date.now() > end) return null
    await nap(100)
  }
}

const sizeOf = (base, state, view) => ({ base, width: view.width ?? state.width, height: view.height ?? state.height, mobile: false })

// 開到這個狀態、等它走到定位（失敗就丟錯），再收一下遲到的錯誤
const openState = async (S, { base, state, skin }, timeoutMs) => {
  await S('Page.navigate', { url: `${base}/${state.url}?skin=${skin}` })
  const result = await until(S, `document.documentElement.dataset.preview ?? ''`, timeoutMs)
  if (result !== 'ready') throw new Error((await evalValue(S, `document.documentElement.dataset.previewWhy ?? ''`)) || '一直沒有走到定位')
  await nap(SETTLE_MS)
}

// 每套外觀挑一個畫面：站外連結一律擋（window.open 空操作、點站外連結不導覽、不開新分頁）
const checkLinkGuard = async (cdp, base, { state, view, skin }, timeoutMs) => {
  let found = []
  const problems = await withPage(cdp, sizeOf(base, state, view), async S => {
    await openState(S, { base, state, skin }, timeoutMs)
    found = await linkGuardProblems(cdp, S)
  })
  return [...problems, ...found]
}

const checkState = async (cdp, base, { state, view, skin, file }, timeoutMs) => {
  let missing = []
  const problems = await withPage(cdp, sizeOf(base, state, view), async S => {
    await openState(S, { base, state, skin }, timeoutMs)
    const got = await evalValue(S, `({ app: document.querySelector('#app')?.innerText.trim().length ?? 0, raw: /\\{\\{/.test(document.querySelector('#app')?.innerHTML ?? ''), saved: document.documentElement.dataset.skin ?? '', frames: document.querySelectorAll('iframe').length, missing: [...new Set(window.__smokeMissing ?? [])] })`)
    if (!got.app || got.raw) throw new Error('畫面沒有畫出來')
    if (got.saved !== skin) throw new Error(`外觀沒有套上：要 ${skin}、畫面是 ${got.saved || '沒有標記'}`)
    if (got.frames) throw new Error('畫面裡還有外框')
    missing = got.missing
    if (file) writeFileDeep(file, await capturePng(S))
  })
  return { problems, missing }
}

// 目錄頁：每種版面各走一遍，左邊每一格情境都按一次，舞台要畫好。有給 shots 就每一格拍一張
const STAGE_READY = `(() => {
  const frames = [...document.querySelectorAll('.stage .frame iframe')];
  return frames.length > 0 && frames.every(f => f.contentDocument?.documentElement.dataset.preview === 'ready') ? 'frame' : '';
})()`
const checkCatalog = (cdp, base, { skin, shots, views }, timeoutMs) => withPage(cdp, { base, width: 1600, height: 900, mobile: false }, async S => {
  await S('Page.navigate', { url: `${base}/catalog.html?skin=${skin}` })
  const rows = await until(S, `document.querySelectorAll('.menu button').length`, timeoutMs)
  if (!rows) throw new Error('目錄頁左邊沒有任何情境可選')
  for (const { key: device } of views) {
    await evalValue(S, `document.querySelector('.devices button[data-key="${device}"]').click()`)
    for (let i = 0; i < rows; i++) {
      const at = await evalValue(S, `(() => { document.querySelectorAll('.menu button')[${i}].click(); const q = new URLSearchParams(location.search); return q.get('device') + '：' + q.get('at') })()`)
      if (!(await until(S, STAGE_READY, timeoutMs))) throw new Error(`「${at}」舞台上的畫面一直沒有畫好`)
      await nap(SETTLE_MS)
      if (shots) writeFileDeep(path.join(shots, `catalog-${skin}-${device}-${String(i).padStart(2, '0')}.png`), await capturePng(S))
    }
  }
})

const checkDemo = (cdp, base, demo, { skin, shots }, timeoutMs) => withPage(cdp, { base, width: 1400, height: 800, mobile: false }, async S => {
  await S('Page.navigate', { url: `${base}/?skin=${skin}` })
  const inside = `document.querySelector('.stage iframe')?.contentDocument`
  if (!(await until(S, `${inside}?.documentElement.dataset.preview === 'ready'`, timeoutMs))) throw new Error('示範頁裡的畫面一直沒有畫好')
  const hidden = `${inside}?.documentElement.classList.contains('frame-native')`
  const mark = `document.querySelector('.frame-opt button')?.getAttribute('aria-pressed')`
  const frameSteps = [
    ['桌面版面預設有視窗框', '', false],
    ['手機版面預設沒有視窗框', `document.querySelector('.devices button[data-key="phone"]').click()`, true],
    ['換回桌面版面又有視窗框', `document.querySelector('.devices button[data-key="desk"]').click()`, false],
    ['按「視窗框」收起來', `document.querySelector('.frame-opt button').click()`, true],
    ['再按一次又出現', `document.querySelector('.frame-opt button').click()`, false],
  ]
  for (const [what, act, gone] of frameSteps) {
    if (act) await evalValue(S, act)
    if (!(await until(S, `${hidden} === ${gone} && ${mark} === '${!gone}'`, timeoutMs))) throw new Error(`「視窗框」：${what}，畫面的標題列與按鈕的選取狀態不對`)
  }
  const pressIn = step => `(() => { const d = ${inside}; if (!d) return false; const b = [...d.querySelectorAll(${JSON.stringify(step.click)})].find(e => e.getClientRects().length > 0 && e.textContent.includes(${JSON.stringify(step.text ?? '')}) && (!${JSON.stringify(step.within?.[1] ?? '')} || e.closest(${JSON.stringify(step.within?.[0] ?? 'body')})?.textContent.includes(${JSON.stringify(step.within?.[1] ?? '')}))); if (!b) return false; b.click(); return true })()`
  for (const page of demo.pages) {
    for (const step of page.go ?? []) {
      if (!(await until(S, pressIn(step), timeoutMs))) throw new Error(`走不到「${page.title}」頁：按不到「${step.text ?? step.click}」`)
      await nap(SETTLE_MS)
    }
    if (page.go?.length && !(await until(S, `[...(${inside}?.querySelectorAll(${JSON.stringify(page.at)}) ?? [])].some(e => e.getClientRects().length > 0)`, timeoutMs))) throw new Error(`走不到「${page.title}」頁`)
    for (const v of [...page.variants, page.variants[0]]) {
      if (!(await until(S, `(() => { const b = document.querySelector('.panel button[data-key="${v.id}"]'); b?.click(); return !!b })()`, timeoutMs))) throw new Error(`右側沒有「${v.title}」`)
      const hit = sel => `[...(${inside}?.querySelectorAll(${JSON.stringify(sel)}) ?? [])].some(e => e.getClientRects().length > 0)`
      const want = [v.see && hit(v.see), v.gone && `!!${inside}?.querySelector(${JSON.stringify(page.at)}) && !${hit(v.gone)}`].filter(Boolean).join(' && ')
      if (!(await until(S, want, timeoutMs))) throw new Error(`按了「${v.title}」畫面沒有跟著換`)
      const marks = page.variants.map(x => `${x.id}:${x.id === v.id}`).join(',')
      const shown = `[...document.querySelectorAll('.panel button')].map(b => b.dataset.key + ':' + b.getAttribute('aria-pressed')).join(',')`
      if (!(await until(S, `${shown} === ${JSON.stringify(marks)}`, timeoutMs))) throw new Error(`按了「${v.title}」右側的「已選」標示沒有跟著換`)
      await nap(SETTLE_MS)
      if (shots) writeFileDeep(path.join(shots, `demo-${skin}-${page.key}-${v.id}.png`), await capturePng(S))
    }
  }
})

const checkDemoDevice = (cdp, base, demo, { skin }, timeoutMs) => withPage(cdp, { base, width: 430, height: 900, mobile: false }, async S => {
  const inside = `document.querySelector('.stage iframe')?.contentDocument`
  const press = (sel, text, rowText) => `(() => { const d = ${inside}; if (!d) return false; const b = [...d.querySelectorAll(${JSON.stringify(sel)})].find(e => e.getClientRects().length > 0 && e.textContent.includes(${JSON.stringify(text)}) && (!${JSON.stringify(rowText)} || e.closest('.m-dv-row')?.textContent.includes(${JSON.stringify(rowText)}))); if (!b) return false; b.click(); return true })()`
  const route = [['手機版面上方的「設定」', press('.ttab-settings, .m-tabs [data-tab="me"]', '')], ['設定裡的「設備」', press('.m-row-btn', '設備')], ['辦公室那一列的「詳情」', press('.m-dv-row button', '詳情', '辦公室')]]
  const loaded = `(() => { const t = ${inside}?.querySelector('.m-dv-node, .dv-set')?.innerText ?? ''; const name = ${inside}?.querySelector('.m-dv-headtx .m-title')?.textContent ?? ''; return t !== '' && (name + t).includes('辦公室') && !t.includes('正在讀取這台的帳號資料') })()`
  for (const v of demo.pages[0].variants) {
    await S('Page.navigate', { url: `${base}/?skin=${skin}&device=phone&sim=1` })
    if (!(await until(S, `${inside}?.documentElement.dataset.preview === 'ready'`, timeoutMs))) throw new Error('示範頁裡的畫面一直沒有畫好')
    if (!(await until(S, `(() => { const b = document.querySelector('.panel button[data-key="${v.id}"]'); b?.click(); return !!b })()`, timeoutMs))) throw new Error(`右側沒有「${v.title}」`)
    await nap(1500)
    for (const [what, step] of route) {
      if (!(await until(S, step, timeoutMs))) throw new Error(`選了「${v.title}」後，手機版面走不到${what}`)
      await nap(600)
    }
    if (!(await until(S, loaded, timeoutMs))) throw new Error(`選了「${v.title}」後，辦公室的設備詳情一直在讀取帳號資料`)
  }
})

const run = async () => {
  const opts = readArgs(process.argv.slice(2))
  if (!fs.existsSync(path.join(DIST, 'screens.js'))) throw new Error('site_demo/dist 還沒建：先跑 node site_demo/build.mjs')
  const { DEMO, SCREENS, SKINS, VIEWS } = await import(`${pathToFileURL(path.join(DIST, 'screens.js')).href}?t=${Date.now()}`)
  const skins = opts.skins.length ? opts.skins : SKINS.map(s => s.key)
  const jobs = skins.flatMap(skin => VIEWS.flatMap(view => SCREENS.filter(s => !opts.only.length || opts.only.includes(s.id)).flatMap(screen => screen.states.map(state => ({ screen, state, view, skin })))))
  const server = makePreviewServer(DIST)
  const failed = []
  const missing = new Set()
  const session = makeBrowserSession({ dirs: [], files: [] })
  await session.run({
    browserPath: findBrowser({ explicit: opts.browser }), tmpPrefix: 'asn-web-check-', fatal: m => { throw new Error(m) },
    onError: e => failed.push(`瀏覽器出錯：${e.message}`),
    body: async cdp => {
      const base = await listenLocal(server)
      for (const job of jobs) {
        const name = `${job.screen.id}／${job.state.id}（${job.view.label}、${job.skin}）`
        const file = opts.shots ? path.join(opts.shots, 'states', `${job.screen.id}-${job.state.id}-${job.view.key}-${job.skin}.png`) : ''
        const r = await checkState(cdp, base, { ...job, file }, opts.timeoutMs)
        r.missing.forEach(m => missing.add(m))
        failed.push(...r.problems.map(p => `${name} ${p}`))
        printVerdict({ ok: !r.problems.length, message: name })
      }
      for (const skin of skins) {
        const job = jobs.find(j => j.skin === skin) ?? { state: SCREENS[0].states[0], view: VIEWS[0], skin }
        const guard = await checkLinkGuard(cdp, base, job, opts.timeoutMs)
        failed.push(...guard.map(p => `擋站外連結（${skin}） ${p}`))
        printVerdict({ ok: !guard.length, message: `擋站外連結（${skin}）` })
      }
      for (const skin of skins) {
        failed.push(...(await checkCatalog(cdp, base, { skin, shots: opts.shots, views: VIEWS }, opts.timeoutMs)).map(p => `目錄頁（${skin}） ${p}`))
      }
      for (const skin of skins) {
        const demo = await checkDemo(cdp, base, DEMO, { skin, shots: opts.shots }, opts.timeoutMs)
        failed.push(...demo.map(p => `示範頁（${skin}） ${p}`))
        printVerdict({ ok: !demo.length, message: `示範頁（${skin}）` })
        const device = await checkDemoDevice(cdp, base, DEMO, { skin }, opts.timeoutMs)
        failed.push(...device.map(p => `示範頁的設備詳情（${skin}） ${p}`))
        printVerdict({ ok: !device.length, message: `示範頁的設備詳情（${skin}）` })
      }
    },
  })
  server.close()
  if (missing.size) console.log(`假後台沒有的指令（畫面當成呼叫失敗處理）：${[...missing].sort().join('、')}`)
  if (failed.length) console.error(failed.join('\n'))
  printVerdict({ ok: !failed.length, message: failed.length ? `${failed.length} 個問題` : `${jobs.length} 個畫面狀態與目錄頁，沒有錯誤、沒有對外連線` })
  process.exitCode = failed.length ? 1 : 0
}

run().catch(e => { console.error(e.message); process.exitCode = 1 })
