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
const { STATE, canUse } = await import('../../ui/lib/device/device-state.mjs')
const { AsnChoiceCard, AsnChoiceGroup } = await import('../../ui/parts/choice-card.mjs')
const { AsnVendorLogin } = await import('../../ui/parts/launch-dialogs.mjs')
const { AsnButton } = await import('../../ui/lib/core/ui-kit.mjs')
const { loggedOutFromCli, ownToolId } = await import('../../ui/lib/launch/auto-run.mjs')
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
  const ds = { id: 'deepseek', label: 'DeepSeek', toolId: 'deepseek', viaPiOnly: true }
  assert.deepEqual(vendorLoginPlan(ds, { local: true }), { tool: 'pi', canOpen: true, steps: [T.openPi, T.inPi('DeepSeek'), T.autoBack] })
  const there = vendorLoginPlan({ id: 'grok', label: 'Grok' }, { local: false, device: '家用機' })
  assert.deepEqual([there.canOpen, there.tool], [false, ''])
  assert.deepEqual(there.steps, [T.goThere('家用機'), T.runThere('grok login', 'Grok'), T.autoBackThere])
  assert.deepEqual(vendorLoginPlan(ds, { local: false, device: '家用機' }).steps[1], T.piThere('DeepSeek'))
  for (const [id, cmd] of Object.entries(VENDOR_LOGIN_CLI)) assert.equal(cmd, CATALOG.find(x => x.id === ownToolId(id)).loginCommand.join(' '), `${id} 的登入指令要跟工具目錄一樣`)
})

function pageTwo() {
  const from = html.indexOf('<asn-vendor-login ')
  const end = html.indexOf('</asn-choice-group>', from)
  assert.ok(from > 0 && end > from, '引導畫面跟廠牌清單在同一個對話框的第 2 頁')
  const prev = html.match(/<asn-button v-if="partnerDlg\.step > 1" ([^>]*)>〈 上一步<\/asn-button>/)
  assert.ok(prev, '清單頁的「上一步」')
  return `<div>${html.slice(from, end)}</asn-choice-group></div><asn-button class="next" :disabled="!partnerCanNext" @click="partnerNext">下一步</asn-button><asn-button class="prev" ${prev[1]}>上一步</asn-button></div>`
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
    assert.equal(v.row('Codex').closest('.partner-step').style.display, 'none', '引導中廠牌清單收起來')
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

test('#9174 等登入時才查到 Codex 接自己的供應商、不用登入：自動回來並選中 Codex', async () => {
  openHere('out')
  answers.ai_cli_status = () => status('out')
  const v = await mount()
  try {
    await v.click(v.row('Codex').lastElementChild)
    assert.equal(dlg.vendorLogin.state.id, 'codex')
    answers.ai_cli_status = () => status('not_needed')
    await v.click(v.btn('開登入視窗'))
    assert.equal(dlg.vendorLogin.state.id, '')
    assert.equal(dlg.partnerDlg.vendor, 'codex')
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
    assert.ok(v.row('Claude').classList.contains('off'))
    await v.click(v.row('Claude'))
    assert.equal(dlg.partnerDlg.vendor, '', '點了也選不起來')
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

test('#6599 樣式照真的樣式檔算：尚未登入的字是主色，跟尚未安裝不同；有箭頭的那列只有字變淡，箭頭不變淡', () => {
  const style = document.createElement('style')
  style.textContent = `:root{--accent:#123456}${read('../../ui/parts/choice-card.css')}`
  document.head.appendChild(style)
  const box = document.createElement('div')
  box.innerHTML = '<div class="asn-choice off has-go"><span class="asn-choice-lb">Codex</span><span class="asn-choice-tag is-accent">尚未登入</span><button class="asn-choice-go">〉</button></div><button class="asn-choice off"><span class="asn-choice-tag">尚未安裝</span></button>'
  document.body.appendChild(box)
  try {
    const css = q => getComputedStyle(box.querySelector(q))
    assert.equal(css('.is-accent').color, '#123456')
    assert.notEqual(css('.is-accent').color, css('button.off .asn-choice-tag').color)
    assert.equal(css('.has-go').opacity, '1')
    assert.equal(css('.has-go .asn-choice-lb').opacity, '.55')
    assert.notEqual(css('.asn-choice-go').opacity, '.55')
    assert.equal(css('button.off').opacity, '.55')
  } finally { box.remove(); style.remove() }
})

test('#6599 登入好的那一刻，對話框關了、換了設備、或那一家還是灰的：不替他選', async () => {
  const cases = { 照常: () => {}, 關了: () => { dlg.partnerDlg.open = false }, 換設備: () => { dlg.partnerDlg.node = 'desk3' }, 還是灰的: () => { dlg.dlgLoginOut.value = { claude: true } } }
  for (const [when, change] of Object.entries(cases)) {
    dlg.vendorLoginPorts.account = async () => {}
    dlg.vendorLoginPorts.accountIn = () => { void Promise.resolve().then(() => { dlg.dlgLoginOut.value = {}; change() }); return true }
    const profiles = [{ id: 'claude' }, { id: 'gemini' }]
    remoteLaunchers.value = { desk2: { profiles, cwd_allow: ['D:/work'] }, desk3: { profiles, cwd_allow: ['D:/work'] } }
    dlg.dlgLoginOut.value = { claude: true }
    Object.assign(dlg.partnerDlg, { open: true, node: 'desk2', deviceLabel: '家用機', step: 2, vendor: 'gemini', profile: 'gemini' })
    await Vue.nextTick()
    void dlg.startVendorLogin(dlg.dlgVendors.value.find(m => m.id === 'claude'))
    await settle(); await Vue.nextTick(); await settle()
    assert.equal(dlg.partnerDlg.vendor, when === '照常' ? 'claude' : 'gemini', when)
    await closeAll()
  }
})

test('#6599 畫面講白話、原文進記錄：檢查失敗、開不了視窗、五分鐘沒看到登入，按「重新檢查」再查一輪', async () => {
  const logged = []
  const realInfo = console.info
  console.info = (...a) => { logged.push(a.join(' ')) }
  openHere('out')
  answers.ai_cli_status = () => { throw new Error('spawn ENOENT raw-check') }
  answers.ai_cli_login = () => { throw new Error('ai_cli_login HTTP 500 raw-open') }
  const v = await mount()
  try {
    await v.click(v.row('Codex').lastElementChild)
    assert.equal(v.box.querySelector('.asn-lead').textContent, T.why('Codex'))
    assert.ok(v.box.textContent.includes(T.watching))
    assert.ok(logged.some(l => l.includes('raw-check')), logged.join('\n'))
    await v.click(v.btn('開登入視窗'))
    assert.ok(logged.some(l => l.includes('raw-open')), logged.join('\n'))
    assert.ok(v.box.textContent.includes('登入視窗沒有開起來：') && !v.box.textContent.includes('raw-open'), v.box.textContent)
    dlg.vendorLogin.state.gaveUp = true
    await v.tick()
    assert.ok(v.box.textContent.includes(T.gaveUp) && !v.box.textContent.includes(T.watching))
    calls.length = 0
    await v.click(v.btn(T.recheck))
    assert.equal(calls.filter(c => c[0] === 'ai_cli_status').length, 1)
    assert.equal(dlg.vendorLogin.state.gaveUp, false)
  } finally { console.info = realInfo; answers.ai_cli_login = undefined; v.done(); await closeAll() }
})

test('#6599 清單頁有註冊引導元件；檢查間隔與放棄時限照定案', () => {
  assert.match(read('../../ui/pages/list/list.js'), /app\.component\('asn-vendor-login', AsnVendorLogin\)/)
  assert.deepEqual([VENDOR_LOGIN_POLL_MS.here, VENDOR_LOGIN_POLL_MS.there, VENDOR_LOGIN_GIVE_UP_MS], [5_000, 15_000, 300_000])
})

test('#6599 別台的登入狀態：先問那一台再重讀；那台真的回了、而且寫已登入才算', async () => {
  const src = read('../../ui/pages/list/use-devices-voice.mjs')
  const block = src.split('\n').filter(l => /^ +vendorLoginPorts\.(account|accountIn) = /.test(l)).join('\n')
  const log = []
  const ports = {}
  let confirmed = false
  let states = { claude: STATE.LOGGED_IN }
  const deps = {
    vendorLoginPorts: ports, canUse, deviceTree: { value: [{ key: 'desk2' }, { key: 'self' }] }, vendorStatesOf: d => (d ? states : {}),
    accounts: { refresh: async () => { log.push('讀這台') }, loadReports: async n => { log.push(`重讀 ${n}`) } },
    loginAsk: { start: async n => { log.push(`問 ${n}`) }, confirmed: n => n === 'desk2' && confirmed },
  }
  new Function(...Object.keys(deps), block)(...Object.values(deps))
  await ports.account({ id: 'claude', node: 'desk2', local: false })
  await ports.account({ id: 'grok', node: 'self', local: true })
  assert.deepEqual(log, ['問 desk2', '重讀 desk2', '讀這台'])
  const there = { id: 'claude', node: 'desk2', local: false }
  assert.equal(ports.accountIn(there), false, '那台還沒回，不拿舊的回報當登入好')
  confirmed = true
  assert.equal(ports.accountIn(there), true)
  states = { claude: STATE.LOGGED_OUT }
  assert.equal(ports.accountIn(there), false)
  states = { claude: STATE.NOT_NEEDED }
  assert.equal(ports.accountIn(there), true, '#9303 接自己的供應商，不用登入也算可以用')
  states = { grok: STATE.LOGGED_IN }
  assert.equal(ports.accountIn({ id: 'grok', node: 'self', local: true }), true, '這台不用等別台回')
})

test.after(() => stopWatch())
