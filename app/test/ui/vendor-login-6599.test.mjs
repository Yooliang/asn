import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import { Window } from 'happy-dom'

const require = createRequire(import.meta.url)
const win = new Window({ url: 'http://localhost/' })
const Vue = new Function('window', 'document', 'navigator', `${fs.readFileSync(require.resolve('vue/dist/vue.global.prod.js'), 'utf8')}\nreturn Vue`)(win, win.document, win.navigator)
const realSetInterval = globalThis.setInterval
const realSetTimeout = globalThis.setTimeout
globalThis.setInterval = (fn, ms) => { const t = realSetInterval(fn, ms); t.unref?.(); return t }
globalThis.setTimeout = (fn, ms, ...a) => { const t = realSetTimeout(fn, ms, ...a); t.unref?.(); return t }
for (const k of ['window', 'document', 'navigator', 'location', 'localStorage', 'Node', 'Element', 'HTMLElement', 'SVGElement', 'Text', 'Comment', 'DocumentFragment', 'Event', 'CustomEvent', 'MouseEvent', 'KeyboardEvent', 'getComputedStyle', 'addEventListener', 'removeEventListener']) {
  const v = k === 'window' ? win : win[k]
  Object.defineProperty(globalThis, k, { value: typeof v === 'function' && !/^[A-Z]/.test(k) ? v.bind(win) : v, configurable: true, writable: true })
}
globalThis.Vue = Vue
const calls = []
const answers = {}
globalThis.__TAURI__ = {
  core: { invoke: async (cmd, args) => { calls.push([cmd, args]); if (cmd === 'startup_info') return { node: 'self', version: 'test' }; const a = answers[cmd]; return typeof a === 'function' ? a(args) : a ?? null } },
  event: { listen: async () => () => {}, emit: async () => {} },
}

const dlg = await import('../../ui/pages/list/partner-dialog.mjs')
const { cliStatus, cliTools, remoteLaunchers } = await import('../../ui/pages/list/launch-state.mjs')
const { AsnChoiceCard, AsnChoiceGroup } = await import('../../ui/parts/choice-card.mjs')
const { AsnVendorLogin } = await import('../../ui/parts/launch-dialogs.mjs')
const { AsnButton } = await import('../../ui/lib/core/ui-kit.mjs')
const { loggedOutFromCli } = await import('../../ui/lib/launch/auto-run.mjs')
const { VENDOR_LOGIN_CLI, VENDOR_LOGIN_GIVE_UP_MS, VENDOR_LOGIN_POLL_MS, VENDOR_LOGIN_TEXT: T, createVendorLogin, vendorLoginPlan } = await import('../../ui/lib/launch/vendor-login.mjs')

const read = f => fs.readFileSync(new URL(f, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const html = read('../../ui/pages/list/list.html')
const CATALOG = JSON.parse(read('../../../shared/agent-tools.catalog.json')).tools
const piFixture = read('../fixtures/pi-list-models-30home.txt')
const PI_MODELS = piFixture.split('\n').slice(1).filter(l => l.trim()).map(l => { const c = l.trim().split(/\s+/); return { provider: c[0], model: c[1], thinking: c[4] === 'yes', images: c[5] === 'yes' } })
const CODEX = { id: 'codex', label: 'Codex', toolId: 'codex' }
const settle = async () => { for (let i = 0; i < 12; i++) await Promise.resolve() }

function rig(over = {}) {
  let t = 0
  let timers = []
  const log = { checks: 0, opened: [], done: [], logged: [] }
  const st = { inNow: false }
  const flow = createVendorLogin({
    open: async tool => { log.opened.push(tool) },
    check: async () => { log.checks++ },
    isIn: () => st.inNow,
    onDone: x => log.done.push(x),
    log: (m, e) => log.logged.push([m, String(e?.message ?? e)]),
    now: () => t,
    setTimer: (fn, ms) => { const o = { fn, at: t + ms }; timers.push(o); return o },
    clearTimer: o => { timers = timers.filter(x => x !== o) },
    ...over,
  })
  const pass = async ms => {
    const end = t + ms
    for (;;) {
      const next = timers.filter(x => x.at <= end).sort((a, b) => a.at - b.at)[0]
      if (!next) break
      t = next.at
      timers = timers.filter(x => x !== next)
      next.fn()
      await settle()
    }
    t = end
  }
  return { flow, log, st, pass, waiting: () => timers.length }
}

test('#6599 開登入視窗帶的是那一家自己的工具；看到登入好了就回列表並停止檢查', async () => {
  const r = rig()
  void r.flow.start(CODEX, { node: 'self', local: true, device: '工作機' })
  await settle()
  assert.equal(r.log.checks, 1, '一進來先查一次')
  await r.flow.openWindow()
  await settle()
  assert.deepEqual(r.log.opened, ['codex'])
  const before = r.log.checks
  await r.pass(VENDOR_LOGIN_POLL_MS.here * 2)
  assert.equal(r.log.checks, before + 2, '每 5 秒查一次')
  assert.equal(r.flow.state.id, 'codex', '還沒登入就留在引導畫面')
  r.st.inNow = true
  await r.pass(VENDOR_LOGIN_POLL_MS.here)
  assert.deepEqual(r.log.done.map(x => x.id), ['codex'])
  assert.equal(r.flow.state.id, '')
  const end = r.log.checks
  await r.pass(VENDOR_LOGIN_GIVE_UP_MS)
  assert.equal(r.log.checks, end, '回列表之後不再查')
  assert.equal(r.waiting(), 0)
})

test('#6599 前一次還沒回來不疊第二次；中途回列表，晚到的結果不會替他換選擇', async () => {
  let release
  let started = 0
  const r = rig({ check: () => { started++; return new Promise(res => { release = res }) } })
  void r.flow.start(CODEX, { node: 'self', local: true })
  await settle()
  await r.pass(VENDOR_LOGIN_POLL_MS.here * 6)
  assert.equal(started, 1)
  r.flow.back()
  r.st.inNow = true
  release()
  await settle()
  assert.deepEqual(r.log.done, [])
  assert.equal(r.waiting(), 0)
})

test('#6599 滿 5 分鐘停下來，按「重新檢查」再查一輪；別台 15 秒查一次', async () => {
  const r = rig()
  void r.flow.start(CODEX, { node: 'self', local: true })
  await settle()
  await r.pass(VENDOR_LOGIN_GIVE_UP_MS + VENDOR_LOGIN_POLL_MS.here)
  assert.equal(r.flow.state.gaveUp, true)
  const n = r.log.checks
  assert.equal(n, VENDOR_LOGIN_GIVE_UP_MS / VENDOR_LOGIN_POLL_MS.here + 1)
  await r.pass(VENDOR_LOGIN_GIVE_UP_MS)
  assert.equal(r.log.checks, n, '停了就不再查')
  void r.flow.recheck()
  await settle()
  assert.equal(r.flow.state.gaveUp, false)
  assert.equal(r.log.checks, n + 1)
  r.flow.back()
  void r.flow.start({ id: 'claude', label: 'Claude' }, { node: 'desk2', local: false, device: '家用機' })
  await settle()
  const m = r.log.checks
  await r.pass(VENDOR_LOGIN_POLL_MS.there * 2)
  assert.equal(r.log.checks, m + 2)
})

test('#6599 登入視窗開不起來：講原因、原文進記錄，照樣等他自己登入；檢查出錯不中斷', async () => {
  const r = rig({ open: async () => { throw new Error('找不到圖形終端機') } })
  void r.flow.start(CODEX, { node: 'self', local: true })
  await settle()
  await r.flow.openWindow()
  assert.equal(r.flow.state.error, T.openFailed('找不到圖形終端機'))
  assert.equal(r.flow.state.opening, false)
  assert.equal(r.log.logged.length, 1)
  await r.pass(VENDOR_LOGIN_POLL_MS.here)
  assert.equal(r.log.checks, 2)
  let n = 0
  const bad = rig({ check: async () => { n++; throw new Error('讀不到') } })
  void bad.flow.start(CODEX, { node: 'self', local: true })
  await settle()
  await bad.pass(VENDOR_LOGIN_POLL_MS.here * 2)
  assert.equal(n, 3)
  assert.equal(bad.flow.state.id, 'codex')
})

test('#6599 三個步驟照「哪一家、哪一台」：別台沒有開登入視窗的鈕，寫出去那台要輸入什麼', () => {
  assert.deepEqual(vendorLoginPlan(CODEX, { local: true }), { tool: 'codex', canOpen: true, steps: [T.openHere, T.onScreen('Codex'), T.autoBack] })
  const ds = { id: 'deepseek', label: 'DeepSeek', toolId: 'pi', viaPiOnly: true }
  assert.deepEqual(vendorLoginPlan(ds, { local: true }), { tool: 'pi', canOpen: true, steps: [T.openPi, T.inPi('DeepSeek'), T.autoBack] })
  const there = vendorLoginPlan({ id: 'grok', label: 'Grok' }, { local: false, device: '家用機' })
  assert.deepEqual([there.canOpen, there.tool], [false, ''])
  assert.deepEqual(there.steps, [T.goThere('家用機'), T.runThere('grok login', 'Grok'), T.autoBackThere])
  assert.deepEqual(vendorLoginPlan(ds, { local: false, device: '家用機' }).steps[1], T.piThere('DeepSeek'))
  for (const [id, cmd] of Object.entries(VENDOR_LOGIN_CLI)) assert.equal(cmd, CATALOG.find(x => x.id === id).loginCommand.join(' '), `${id} 的登入指令要跟工具目錄一樣`)
})

function pageTwo() {
  const from = html.indexOf('<asn-vendor-login ')
  const end = html.indexOf('</asn-choice-group>', from)
  assert.ok(from > 0 && end > from, '引導畫面跟廠牌清單在同一個對話框的第 2 頁')
  return `<div>${html.slice(from, end)}</asn-choice-group></div><asn-button class="next" :disabled="!partnerCanNext" @click="partnerNext">下一步</asn-button><asn-button class="prev" @click="partnerBack">上一步</asn-button></div>`
}

async function mount() {
  const box = document.createElement('div')
  document.body.appendChild(box)
  const app = Vue.createApp({
    components: { 'asn-choice-group': AsnChoiceGroup, 'asn-choice-card': AsnChoiceCard, 'asn-vendor-login': AsnVendorLogin, 'asn-button': AsnButton },
    setup: () => ({ ...dlg }),
    template: `<div>${pageTwo()}`,
  })
  app.mount(box)
  const tick = async () => { await settle(); await Vue.nextTick(); await settle(); await Vue.nextTick() }
  await tick()
  const click = async el => { el.dispatchEvent(new win.MouseEvent('click', { bubbles: true })); await tick() }
  const row = label => [...box.querySelectorAll('.asn-choice')].find(r => r.querySelector('.asn-choice-lb')?.textContent === label)
  const btn = text => [...box.querySelectorAll('button')].find(b => b.textContent.trim() === text)
  return { box, tick, click, row, btn, done: () => { app.unmount(); box.remove() } }
}

const TOOLS = { claude: { binary_found: true }, codex: { binary_found: true }, agy: { binary_found: true }, pi: { binary_found: true } }
const status = codex => ({ tools: [{ id: 'claude', installed: true, login: 'in' }, { id: 'codex', installed: true, login: codex }] })
function openHere(codex) {
  cliTools.value = TOOLS
  cliStatus.value = Object.fromEntries(status(codex).tools.map(t => [t.id, t]))
  dlg.dlgLoginOut.value = loggedOutFromCli(cliStatus.value)
  Object.assign(dlg.piInfo, { models: PI_MODELS, providers: { deepseek: 'ready', minimax: 'ready' }, at: Date.now(), done: true })
  Object.assign(dlg.partnerDlg, { open: true, node: 'self', deviceLabel: '工作機', step: 2, vendor: 'claude', profile: 'claude' })
}
const stopWatch = Vue.watch(cliStatus, v => { dlg.dlgLoginOut.value = loggedOutFromCli(v) })
const closeAll = async () => { dlg.partnerDlg.open = false; await Vue.nextTick(); dlg.partnerDlg.node = ''; dlg.dlgLoginOut.value = {}; cliTools.value = {}; cliStatus.value = {}; remoteLaunchers.value = {} }

test('#6581、#6599 真的畫面：Codex 尚未登入那列反灰、點了選不起來，最後面的箭頭進引導；登入好自動回來並選中 Codex', async () => {
  openHere('out')
  answers.ai_cli_status = () => status('out')
  const v = await mount()
  try {
    const codex = v.row('Codex')
    assert.ok(codex.classList.contains('off') && !codex.classList.contains('on'))
    assert.equal(codex.querySelector('.asn-choice-tag').textContent, '尚未登入')
    const arrow = codex.lastElementChild
    assert.equal(arrow.tagName, 'BUTTON')
    assert.equal(arrow.getAttribute('aria-label'), '去登入 Codex')
    assert.equal(v.row('Claude').querySelectorAll('button').length, 0, '登入了的那幾列沒有箭頭')
    await v.click(codex)
    assert.equal(dlg.partnerDlg.vendor, 'claude', '點列本身不會選到')
    await v.click(arrow)
    assert.equal(dlg.vendorLogin.state.id, 'codex')
    assert.ok(v.btn('開登入視窗'))
    assert.deepEqual([...v.box.querySelectorAll('ol li')].map(li => li.textContent), [T.openHere, T.onScreen('Codex'), T.autoBack])
    assert.equal(v.box.querySelector('.next').disabled, true, '引導中不能下一步')
    calls.length = 0
    answers.ai_cli_status = () => status('in')
    await v.click(v.btn('開登入視窗'))
    assert.deepEqual(calls.find(c => c[0] === 'ai_cli_login'), ['ai_cli_login', { toolId: 'codex' }])
    assert.deepEqual(calls.find(c => c[0] === 'ai_cli_status'), ['ai_cli_status', { force: false }], '不略過最新版的快取，免得每 5 秒連一次廠商網站')
    assert.equal(dlg.vendorLogin.state.id, '')
    assert.equal(dlg.partnerDlg.vendor, 'codex')
    assert.ok(v.row('Codex').classList.contains('on'))
    assert.equal(v.box.querySelector('.next').disabled, false)
  } finally { v.done(); await closeAll() }
})

test('#6599 讀不到登入狀態不算登入好；按「回廠牌列表」「上一步」、換設備、關對話框都離開引導', async () => {
  for (const leave of ['back', 'prev', 'node', 'close']) {
    openHere('out')
    answers.ai_cli_status = () => { if (leave === 'back') return status('unknown'); throw new Error('讀不到') }
    const v = await mount()
    try {
      await v.click(v.row('Codex').lastElementChild)
      assert.equal(dlg.vendorLogin.state.id, 'codex', '讀不到時留在引導畫面')
      if (leave === 'back') await v.click(v.btn(T.back))
      if (leave === 'prev') await v.click(v.box.querySelector('.prev'))
      if (leave === 'node') dlg.partnerDlg.node = 'desk2'
      if (leave === 'close') dlg.partnerDlg.open = false
      await v.tick()
      assert.equal(dlg.vendorLogin.state.id, '', leave)
      assert.equal(dlg.partnerDlg.step, 2, '回到第 2 頁的清單，不是退到選設備')
    } finally { v.done(); await closeAll() }
  }
})

test('#6581 每一家都還沒登入：沒有一列被選起來，「下一步」不能按', async () => {
  cliTools.value = { claude: { binary_found: true } }
  cliStatus.value = { claude: { id: 'claude', login: 'out' } }
  dlg.dlgLoginOut.value = { claude: true }
  Object.assign(dlg.piInfo, { models: [], providers: {}, at: Date.now(), done: true })
  Object.assign(dlg.partnerDlg, { open: true, node: 'self', step: 2, vendor: '', profile: 'claude' })
  const v = await mount()
  try {
    assert.equal(v.box.querySelectorAll('.asn-choice.on').length, 0)
    assert.equal(v.box.querySelector('.next').disabled, true)
  } finally { v.done(); await closeAll() }
})

test('#6581 還沒安裝的那一列就算是預設那一家，也不會顯示成選起來', async () => {
  cliTools.value = { claude: { binary_found: false }, codex: { binary_found: true } }
  cliStatus.value = { claude: { id: 'claude', installed: false }, codex: { id: 'codex', login: 'in' } }
  dlg.dlgLoginOut.value = {}
  Object.assign(dlg.partnerDlg, { open: true, node: 'self', step: 2, vendor: '', profile: 'claude' })
  const v = await mount()
  try {
    assert.equal(v.row('Claude').disabled, true)
    assert.ok(!v.row('Claude').classList.contains('on'))
  } finally { v.done(); await closeAll() }
})

test('#6599 替別台開：Claude 沒登入時寫到那台去登入，沒有會失敗的「開登入視窗」；那台回報登入好了就選中', async () => {
  let reported = false
  let asked = 0
  dlg.vendorLoginPorts.account = async t => { asked++; assert.deepEqual([t.id, t.node, t.local], ['claude', 'desk2', false]) }
  dlg.vendorLoginPorts.accountIn = () => reported
  remoteLaunchers.value = { desk2: { profiles: [{ id: 'claude' }, { id: 'gemini' }], cwd_allow: ['D:/work'] } }
  dlg.dlgLoginOut.value = { claude: true }
  Object.assign(dlg.partnerDlg, { open: true, node: 'desk2', deviceLabel: '家用機', step: 2, vendor: 'gemini', profile: 'gemini' })
  const v = await mount()
  try {
    await v.click(v.row('Claude').lastElementChild)
    assert.equal(asked, 1)
    assert.ok(!v.btn('開登入視窗'))
    assert.match(v.box.querySelector('ol').textContent, /家用機/)
    reported = true
    dlg.dlgLoginOut.value = {}
    void dlg.vendorLogin.recheck()
    await v.tick()
    assert.equal(dlg.vendorLogin.state.id, '')
    assert.equal(dlg.partnerDlg.vendor, 'claude')
  } finally { v.done(); await closeAll() }
})

test('#6599 開登入視窗還沒回來時再按一次，不會開第二個', async () => {
  let release
  const r = rig({ open: tool => { r.log.opened.push(tool); return new Promise(ok => { release = ok }) } })
  void r.flow.start(CODEX, { node: 'self', local: true, device: '測試機' })
  await settle()
  const first = r.flow.openWindow()
  void r.flow.openWindow()
  assert.equal(r.log.opened.length, 1)
  release()
  await first
})

test('#6599 經 pi 的廠牌每次檢查都向 pi 重問，不拿一分鐘內的舊答案', async () => {
  Object.assign(dlg.piInfo, { models: [], providers: {}, at: Date.now(), done: true })
  calls.length = 0
  void dlg.vendorLogin.start({ id: 'deepseek', label: 'DeepSeek', viaPiOnly: true }, { node: 'self', local: true })
  await settle()
  dlg.vendorLogin.back()
  assert.ok(calls.some(c => c[0] === 'pi_models'))
})

test.after(() => stopWatch())
