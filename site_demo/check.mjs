import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { capturePng, closeTarget, evalValue, listenLocal, makeBrowserSession, openTarget } from '../app/test/smoke/lib/cdp-lib.mjs'
import { runLanes, shareOf } from '../app/test/smoke/lib/lanes.mjs'
import { findBrowser } from '../app/test/smoke/smoke-lib.mjs'
import { eachFlag, laneCount, printVerdict, takeDriverFlag } from '../build/lib/cli-flags.mjs'
import { writeFileDeep } from '../build/lib/file-out.mjs'
import { DIST } from './build.mjs'
import { linkGuardProblems } from './lib/link-guard-check.mjs'
import { REFUSED_KEY, SCENARIOS, SCENARIO_KEY } from './lib/scenarios.mjs'
import { makePreviewServer } from './serve.mjs'

const WAIT_MS = 30_000
const SETTLE_MS = 500   // 走到定位後再收一下遲到的錯誤
const nap = ms => new Promise(r => setTimeout(r, ms))

const readArgs = argv => {
  const opts = { only: [], skins: [], shots: '', out: '', timeoutMs: WAIT_MS, browser: '', lanes: 1 }
  eachFlag(argv, (flag, value, raw) => {
    if (flag === '--skin') opts.skins.push(...String(value() ?? '').split(',').filter(Boolean))
    else if (flag === '--lanes') { if (!(opts.lanes = laneCount(value()))) throw new Error(`--lanes 要是 1 以上的整數，收到：${raw}`) }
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
    const want = state.skin ?? skin
    if (got.saved !== want) throw new Error(`外觀沒有套上：要 ${want}、畫面是 ${got.saved || '沒有標記'}`)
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
const checkCatalog = (cdp, base, { skin, shots, views, part, parts }, timeoutMs) => withPage(cdp, { base, width: 1600, height: 900, mobile: false }, async S => {
  await S('Page.navigate', { url: `${base}/catalog.html?skin=${skin}` })
  const rows = await until(S, `document.querySelectorAll('.menu button').length`, timeoutMs)
  if (!rows) throw new Error('目錄頁左邊沒有任何情境可選')
  for (const { key: device } of views) {
    await evalValue(S, `document.querySelector('.devices button[data-key="${device}"]').click()`)
    for (const i of shareOf(rows, part, parts)) {
      const at = await evalValue(S, `(() => { document.querySelectorAll('.menu button')[${i}].click(); const q = new URLSearchParams(location.search); return q.get('device') + '：' + q.get('at') })()`)
      if (!(await until(S, STAGE_READY, timeoutMs))) throw new Error(`「${at}」舞台上的畫面一直沒有畫好`)
      await nap(SETTLE_MS)
      if (shots) writeFileDeep(path.join(shots, `catalog-${skin}-${device}-${String(i).padStart(2, '0')}.png`), await capturePng(S))
    }
  }
})

const DEMO_SIZES = [{ width: 1400, height: 800 }, { width: 1000, height: 700 }, { width: 390, height: 800 }]

const FILLS_WINDOW = `(() => {
  const box = document.querySelector('.win')?.getBoundingClientRect();
  const bar = document.querySelector('.titlebar');
  const full = !!box && box.left === 0 && box.top === 0 && box.width === innerWidth && box.height === innerHeight;
  return full && !!bar && bar.getClientRects().length === 0 && document.documentElement.scrollWidth <= innerWidth && window === window.top;
})()`

const AT_MAIN_LIST = `(() => {
  const shown = sel => [...document.querySelectorAll(sel)].some(e => e.getClientRects().length > 0);
  return shown('.buddy') && !shown('.dv-set, .dv-acctpage, .m-dv-my');
})()`

const demoOpened = (demo, skin) => `location.pathname === ${JSON.stringify(`/${demo.url}`)} && document.documentElement.dataset.preview === 'ready' && document.documentElement.dataset.skin === ${JSON.stringify(skin)}`

const checkDemo = (cdp, base, demo, { skin, shots }, timeoutMs) => withPage(cdp, { base, ...DEMO_SIZES[0], mobile: false }, async S => {
  await S('Page.navigate', { url: `${base}/?skin=${skin}` })
  const opened = demoOpened(demo, skin)
  if (!(await until(S, opened, timeoutMs))) throw new Error('打開首頁沒有進到主程式，或主程式沒有照指定的外觀畫好')
  await nap(SETTLE_MS)
  if (!(await until(S, AT_MAIN_LIST, timeoutMs))) throw new Error('打開首頁沒有停在主清單')
  for (const size of [...DEMO_SIZES, DEMO_SIZES[0]]) {
    await S('Emulation.setDeviceMetricsOverride', { ...size, deviceScaleFactor: 1, mobile: false })
    if (!(await until(S, FILLS_WINDOW, timeoutMs))) throw new Error(`視窗 ${size.width}×${size.height}：主程式沒有佔滿整頁，或畫出了自畫的標題列`)
    await nap(SETTLE_MS)
    if (shots) writeFileDeep(path.join(shots, `demo-${skin}-${size.width}x${size.height}.png`), await capturePng(S))
  }
})

const SHELL_KIND = `import('/app/shells/current-shell.mjs').then(m => m.shellKind)`

const expectShell = async (S, { base, path: where, demo, skin, want }, timeoutMs) => {
  await S('Page.navigate', { url: `${base}/${where}` })
  if (!(await until(S, demoOpened(demo, skin), timeoutMs))) throw new Error(`打開 ${where || '首頁'} 沒有進到主程式`)
  await nap(SETTLE_MS)
  const got = await evalValue(S, `Promise.all([window.__demoScenario, ${SHELL_KIND}, document.querySelector('#app')?.innerText.trim().length ?? 0]).then(([scenario, shell, text]) => ({ scenario, shell, text }))`, true)
  if (got.scenario !== want || got.shell !== want) throw new Error(`情境要 ${want}：首頁認到 ${got.scenario}、殼是 ${got.shell}`)
  if (!got.text) throw new Error(`情境 ${want} 下畫面沒有畫出來`)
}

const pickScenario = async (S, { base, id }, timeoutMs) => {
  await S('Page.navigate', { url: `${base}/scenario.html` })
  if ((await until(S, `document.querySelectorAll('.scenarios button').length`, timeoutMs)) !== SCENARIOS.length) throw new Error('情境頁的按鈕數量跟情境表對不上')
  await evalValue(S, `document.querySelector('.scenarios button[data-key="${id}"]').click()`)
  const saved = await evalValue(S, `[localStorage.getItem(${JSON.stringify(SCENARIO_KEY)}), document.querySelector('.scenarios button[aria-pressed="true"]')?.dataset.key]`)
  if (saved[0] !== id || saved[1] !== id) throw new Error(`按下「${id}」之後，存的是 ${saved[0]}、標出來的是 ${saved[1]}`)
}

const checkScenarios = (cdp, base, demo, { skin }, timeoutMs) => withPage(cdp, { base, ...DEMO_SIZES[0], mobile: false }, async S => {
  try {
    await expectShell(S, { base, path: `?scenario=web&skin=${skin}`, demo, skin, want: 'web' }, timeoutMs)
    const refusal = await evalValue(S, `import('/app/lib/core/host.mjs').then(m => m.host.invoke('term_list')).then(() => '沒有被拒絕', e => String(e.message))`, true)
    if (!refusal.includes('網頁版還沒有這個功能')) throw new Error(`網頁情境下不支援的指令沒有被拒絕：${refusal}`)
    await pickScenario(S, { base, id: 'web' }, timeoutMs)
    const listed = await until(S, `document.querySelector('.refused')?.innerText.includes('term_list')`, timeoutMs)
    if (!listed) throw new Error('情境頁沒有列出剛被拒絕的指令')
    await evalValue(S, `document.querySelector('.refused-clear').click()`)
    if (await evalValue(S, `document.querySelectorAll('.refused li').length + (document.querySelector('.refused-empty').hidden ? 1 : 0)`)) throw new Error('按清除之後情境頁還列著被拒絕的指令')
    await expectShell(S, { base, path: `?skin=${skin}`, demo, skin, want: 'web' }, timeoutMs)
    await pickScenario(S, { base, id: 'desktop' }, timeoutMs)
    await expectShell(S, { base, path: `?skin=${skin}`, demo, skin, want: 'desktop' }, timeoutMs)
  } finally {
    await S('Page.navigate', { url: `${base}/scenario.html` })
    await until(S, `document.querySelectorAll('.scenarios button').length`, timeoutMs)
    await evalValue(S, `localStorage.removeItem(${JSON.stringify(SCENARIO_KEY)}); localStorage.removeItem(${JSON.stringify(REFUSED_KEY)})`)
  }
})

const run = async () => {
  const opts = readArgs(process.argv.slice(2))
  if (!fs.existsSync(path.join(DIST, 'screens.js'))) throw new Error('site_demo/dist 還沒建：先跑 node site_demo/build.mjs')
  const { DEMO, SCREENS, SKINS, VIEWS } = await import(`${pathToFileURL(path.join(DIST, 'screens.js')).href}?t=${Date.now()}`)
  const skins = opts.skins.length ? opts.skins : SKINS.map(s => s.key)
  const jobs = skins.flatMap(skin => VIEWS.flatMap(view => SCREENS.filter(s => !opts.only.length || opts.only.includes(s.id)).flatMap(screen => screen.states.map(state => ({ screen, state, view, skin })))))
  const browserPath = findBrowser({ explicit: opts.browser })
  const server = makePreviewServer(DIST)
  const base = await listenLocal(server)
  const failed = []
  const missing = new Set()
  const noteMissing = r => { r.missing.forEach(m => missing.add(m)); return r.problems }
  const parts = [...Array(opts.lanes).keys()]
  const tasks = [
    ...skins.flatMap(skin => [
      { name: `情境設定（${skin}）`, check: cdp => checkScenarios(cdp, base, DEMO, { skin }, opts.timeoutMs) },
      ...parts.map(part => ({ name: `目錄頁 ${part + 1}/${parts.length}（${skin}）`, check: cdp => checkCatalog(cdp, base, { skin, shots: opts.shots, views: VIEWS, part, parts: parts.length }, opts.timeoutMs) })),
      { name: `示範頁（${skin}）`, check: cdp => checkDemo(cdp, base, DEMO, { skin, shots: opts.shots }, opts.timeoutMs) },
      { name: `擋站外連結（${skin}）`, check: cdp => checkLinkGuard(cdp, base, jobs.find(j => j.skin === skin) ?? { state: SCREENS[0].states[0], view: VIEWS[0], skin }, opts.timeoutMs) },
    ]),
    ...jobs.map(job => ({
      name: `${job.screen.id}／${job.state.id}（${job.view.label}、${job.skin}）`,
      check: async cdp => noteMissing(await checkState(cdp, base, { ...job, file: opts.shots ? path.join(opts.shots, 'states', `${job.screen.id}-${job.state.id}-${job.view.key}-${job.skin}.png`) : '' }, opts.timeoutMs)),
    })),
  ]
  await runLanes({
    lanes: opts.lanes, jobs: tasks, alive: cdp => cdp.alive(), onError: e => failed.push(e.message),
    open: body => {
      const session = makeBrowserSession({ dirs: [] })
      return session.run({ browserPath, tmpPrefix: 'asn-web-check-', fatal: m => { throw new Error(m) }, onError: e => { throw e }, body })
    },
    work: async (cdp, { name, check }) => {
      const problems = await check(cdp)
      failed.push(...problems.map(p => `${name} ${p}`))
      printVerdict({ ok: !problems.length, message: name })
    },
  })
  server.close()
  if (missing.size) console.log(`假後台沒有的指令（畫面當成呼叫失敗處理）：${[...missing].sort().join('、')}`)
  if (failed.length) console.error(failed.join('\n'))
  printVerdict({ ok: !failed.length, message: failed.length ? `${failed.length} 個問題` : `${jobs.length} 個畫面狀態與目錄頁，沒有錯誤、沒有對外連線` })
  process.exitCode = failed.length ? 1 : 0
}

run().catch(e => { console.error(e.message); process.exitCode = 1 })
