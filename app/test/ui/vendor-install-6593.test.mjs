import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { assertNoEl } from '../helpers/render.mjs'
import { Vue, answers, listHtml, settle, win } from '../helpers/list-page-rig.mjs'

const dlg = await import('../../ui/pages/list/partner-dialog.mjs')
const { cliStatus, cliTools, remoteLaunchers } = await import('../../ui/pages/list/launch-state.mjs')
const { AsnChoiceCard, AsnChoiceGroup } = await import('../../ui/parts/choice-card.mjs')
const { AsnVendorLogin } = await import('../../ui/parts/launch-dialogs.mjs')
const { AsnButton, AsnStatus, AsnNote } = await import('../../ui/lib/core/ui-kit.mjs')
const { loggedOutFromCli } = await import('../../ui/lib/launch/auto-run.mjs')
const { setNodePlatforms } = await import('../../ui/lib/device/node-platform.mjs')
const { GUIDE_TEXT, GUIDE_VENDORS } = await import('../../ui/lib/device/new-computer-guide.mjs')
const { modelUiRow } = await import('../../ui/lib/partner/partner.mjs')
const { VENDOR_INSTALL_TEXT: I, VENDOR_LOGIN_TEXT: T, vendorInstallPlan } = await import('../../ui/lib/launch/vendor-login.mjs')

const read = f => fs.readFileSync(new URL(f, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const CATALOG = JSON.parse(read('../../../shared/agent-tools.catalog.json')).tools
const PI_MODELS = read('../fixtures/pi-list-models-30home.txt').split('\n').slice(1).filter(l => l.trim()).map(l => { const c = l.trim().split(/\s+/); return { provider: c[0], model: c[1] } })
const asked = []
const answer = (cmd, fn) => { answers[cmd] = a => { asked.push(cmd); return fn(a) } }
const times = cmd => asked.filter(c => c === cmd).length
Vue.watch(cliStatus, v => { dlg.dlgLoginOut.value = loggedOutFromCli(v) })

async function mount() {
  const from = listHtml.indexOf('<asn-vendor-login '), end = listHtml.indexOf('</asn-choice-group>', from)
  assert.ok(from > 0 && end > from)
  const box = win.document.body.appendChild(win.document.createElement('div'))
  const app = Vue.createApp({
    components: { AsnChoiceGroup, AsnChoiceCard, AsnVendorLogin, AsnButton, AsnStatus, AsnNote },
    setup: () => ({ ...dlg }),
    template: `<div><div>${listHtml.slice(from, end).replaceAll('&amp;', '&')}</asn-choice-group></div></div><asn-button class="next" :disabled="!partnerCanNext" @click="partnerNext">下一步</asn-button></div>`,
  })
  app.mount(box)
  await settle()
  const click = async el => { el.dispatchEvent(new win.MouseEvent('click', { bubbles: true })); await settle() }
  const row = label => [...box.querySelectorAll('.asn-choice')].find(r => r.querySelector('.asn-choice-lb')?.textContent === label)
  const btn = text => [...box.querySelectorAll('button')].find(b => b.textContent.trim() === text)
  return { box, click, row, btn, done: () => { app.unmount(); box.remove() } }
}

const status = codex => ({ tools: [{ id: 'claude', installed: true, login: 'in' }, { id: 'codex', installed: true, login: codex }] })

const detected = here => ({ tools: CATALOG.map(c => ({ ...c, binary_found: here.includes(c.id) })) })
const listed = d => Object.fromEntries(d.tools.map(x => [x.id, x]))
const linkOf = v => v.box.querySelector('.ng-link')
const stepsOf = v => [...v.box.querySelectorAll('ol li')].map(li => li.textContent)
async function openWithout(here) {
  cliTools.value = listed(detected(here))
  cliStatus.value = { claude: { id: 'claude', login: 'in' } }
  dlg.dlgLoginOut.value = {}
  dlg.vendorLoginPorts.account = async () => {}
  dlg.vendorLoginPorts.accountIn = () => false
  Object.assign(dlg.piInfo, { models: here.includes('pi') ? PI_MODELS : [], providers: {}, at: Date.now(), done: true })
  Object.assign(dlg.partnerDlg, { open: true, node: 'self', deviceLabel: '工作機', step: 2, vendor: 'claude', profile: 'claude' })
  answer('ai_cli_detect', () => detected(here))
}
async function shut(v) {
  v.done()
  dlg.partnerDlg.open = false
  await settle()
  dlg.partnerDlg.node = ''
  remoteLaunchers.value = {}
  for (const k of ['ai_cli_detect', 'ai_cli_status', 'pi_models', 'pi_providers', 'relay_launchers', 'open_link']) delete answers[k]
}

test('#6593 沒裝 Codex：那一列照樣選不起來，列尾的箭頭進安裝說明，字跟設定頁同一句；裝好按「重新檢查」就回來並選中', async () => {
  await openWithout(['claude'])
  answer('ai_cli_status', () => status('in'))
  const v = await mount()
  try {
    const codex = v.row('Codex')
    assert.equal(codex.querySelector('.asn-choice-tag').textContent, '尚未安裝')
    await v.click(codex)
    assert.equal(dlg.partnerDlg.vendor, 'claude', '點列本身不會選到')
    const arrow = codex.lastElementChild
    assert.deepEqual([arrow.tagName, arrow.getAttribute('aria-label'), arrow.disabled], ['BUTTON', '看 Codex 的安裝說明', false])
    await v.click(arrow)
    assert.equal(v.box.querySelector('.asn-lead').textContent, '這台電腦還沒有 Codex，裝好才能開這一家的夥伴。')
    assert.deepEqual(stepsOf(v), [dlg.launchToolRows.value.find(r => r.id === 'codex').installHint, I.autoBack])
    assert.match(stepsOf(v)[0], /OpenAI 官網/)
    assert.ok(!v.btn('開登入視窗'), '還沒裝就沒有登入可以開')
    let opened = ''
    answer('open_link', a => { opened = a.url })
    assert.equal(linkOf(v).parentElement.textContent, '到 Codex 官網 下載安裝')
    await v.click(linkOf(v))
    assert.equal(opened, GUIDE_VENDORS.find(x => x.key === 'codex').url)
    assert.equal(dlg.vendorLogin.state.id, 'codex', '開了官網還留在說明')
    assert.ok(v.box.textContent.includes(I.watching('Codex')))
    assert.equal(v.box.querySelector('.next').disabled, true)
    asked.length = 0
    await v.click(v.btn(T.recheck))
    assert.equal(times('ai_cli_detect'), 1)
    assert.equal(times('ai_cli_status'), 0, '還沒裝好不必問登入')
    assert.equal(dlg.vendorLogin.state.id, 'codex', '還沒裝好就留著')
    answer('ai_cli_detect', () => detected(['claude', 'codex']))
    await v.click(v.btn(T.recheck))
    assert.equal(dlg.vendorLogin.state.id, '')
    assert.equal(dlg.partnerDlg.vendor, 'codex')
    assert.ok(v.row('Codex').classList.contains('on'))
  } finally { await shut(v) }
})

test('#6593 裝好了但還沒登入：回清單、不替他選，列尾換成「去登入」', async () => {
  await openWithout(['claude'])
  answer('ai_cli_status', () => status('out'))
  const v = await mount()
  try {
    await v.click(v.row('Codex').lastElementChild)
    answer('ai_cli_detect', () => detected(['claude', 'codex']))
    await v.click(v.btn(T.recheck))
    assert.equal(dlg.vendorLogin.state.id, '')
    assert.equal(dlg.partnerDlg.vendor, 'claude')
    assert.equal(v.row('Codex').lastElementChild.getAttribute('aria-label'), '去登入 Codex')
  } finally { await shut(v) }
})

test('#6593 偵測讀不到不算裝好', async () => {
  await openWithout(['claude'])
  const v = await mount()
  try {
    answer('ai_cli_detect', () => { throw new Error('讀不到') })
    await v.click(v.row('Codex').lastElementChild)
    await v.click(v.btn(T.recheck))
    assert.equal(dlg.vendorLogin.state.id, 'codex')
  } finally { await shut(v) }
})

test('#6593 官網連結底下的 Edge 提醒：只有這台是 Windows 才寫；不在官網清單裡的網址不開', async () => {
  for (const [platform, shown] of [['windows', true], ['linux', false], ['macos', false]]) {
    setNodePlatforms({ self: { platform } })
    await openWithout(['claude'])
    const v = await mount()
    try {
      await v.click(v.row('Codex').lastElementChild)
      assert.ok(linkOf(v))
      assert.equal(v.box.querySelector('.ng-edge')?.textContent, shown ? GUIDE_TEXT.edgeKeep : undefined, platform)
    } finally { await shut(v); setNodePlatforms({}) }
  }
  const opened = []
  answer('open_link', a => { opened.push(a.url) })
  for (const site of [{ url: 'https://example.com' }, {}, null]) dlg.openGuideSite(site)
  dlg.openGuideSite({ url: GUIDE_VENDORS[0].url })
  await settle()
  assert.deepEqual(opened, [GUIDE_VENDORS[0].url])
  delete answers.open_link
})

test('#6593 DeepSeek 缺的是 pi：講清楚是 pi、給 pi 的說明；pi 裝好就回來', async () => {
  await openWithout(['claude'])
  const v = await mount()
  try {
    await v.click(v.row('DeepSeek').lastElementChild)
    assert.equal(v.box.querySelector('.asn-lead').textContent, 'DeepSeek 要靠 pi 才能開，這台電腦還沒有 pi。')
    assert.equal(stepsOf(v)[0], modelUiRow({ toolId: 'pi' }, cliTools.value.pi).installHint)
    assert.match(stepsOf(v)[0], /pi 官網/)
    assertNoEl(v.box, '.ng-link')
    answer('ai_cli_detect', () => detected(['claude', 'pi']))
    answer('pi_models', () => PI_MODELS)
    answer('pi_providers', () => [{ provider: 'deepseek', state: 'ready' }])
    await v.click(v.btn(T.recheck))
    assert.equal(dlg.vendorLogin.state.id, '')
    assert.equal(dlg.partnerDlg.vendor, 'deepseek')
  } finally { await shut(v) }
})

test('#6593 pi 裝了、只是這一版沒有那一家：不帶人去裝 pi', async () => {
  await openWithout(['claude', 'pi'])
  Object.assign(dlg.piInfo, { models: [], providers: { deepseek: 'provider_not_found' } })
  const v = await mount()
  try {
    assert.equal(v.row('DeepSeek').querySelector('.asn-choice-tag').textContent, '尚未安裝')
    assert.equal(v.row('DeepSeek').tagName, 'BUTTON')
    dlg.startVendorLogin(dlg.dlgVendors.value.find(m => m.id === 'deepseek'))
    assert.equal(dlg.vendorLogin.state.id, '')
  } finally { await shut(v) }
})

test('#6593 替別台開：寫到那台去裝，沒有這台的說明；那台回報裝好才回清單', async () => {
  await openWithout(['claude'])
  const machines = ids => ({ machines: [{ node: 'desk2', online: true, launcher: { profiles: ids.map(id => ({ id, label: id })), cwd_allow: ['D:/work'] } }], launches: [] })
  answer('relay_launchers', () => machines(['claude']))
  remoteLaunchers.value = { desk2: machines(['claude']).machines[0].launcher }
  Object.assign(dlg.partnerDlg, { node: 'desk2', deviceLabel: '家用機' })
  const v = await mount()
  try {
    asked.length = 0
    await v.click(v.row('Grok').lastElementChild)
    assert.equal(v.box.querySelector('.asn-lead').textContent, '「家用機」還沒有 Grok，裝好才能開這一家的夥伴。')
    assert.deepEqual(stepsOf(v), [I.doThere('家用機', 'Grok'), I.autoBackThere])
    assert.equal(times('ai_cli_detect'), 0, '不查這台')
    assertNoEl(v.box, '.ng-link', '要在那台裝，這台不開官網')
    assert.equal(dlg.vendorLogin.state.id, 'grok')
    answer('relay_launchers', () => machines(['claude', 'grok']))
    await v.click(v.btn(T.recheck))
    assert.equal(dlg.vendorLogin.state.id, '')
    assert.equal(dlg.partnerDlg.vendor, 'grok')
  } finally { await shut(v) }
})

test('#6593 沒有說明可用時照官網的話補一句；別台缺 pi 也講得出是 pi；五分鐘沒看到，寫找不到的是哪一個', () => {
  const grok = { id: 'grok', label: 'Grok' }, ds = { id: 'deepseek', label: 'DeepSeek', viaPiOnly: true }
  assert.deepEqual(vendorInstallPlan(grok, { local: true }).steps, ['照 Grok 官網的說明安裝。', I.autoBack])
  const there = vendorInstallPlan(ds, { local: false, device: '家用機', hint: '這台的說明' })
  assert.equal(there.why, 'DeepSeek 要靠 pi 才能開，「家用機」還沒有 pi。')
  assert.deepEqual(there.steps, [I.doThere('家用機', 'pi'), I.autoBackThere])
  assert.equal(there.gaveUpText, '那台還沒有回報 pi。裝好了就按「重新檢查」。')
  assert.match(vendorInstallPlan(ds, { local: true }).gaveUpText, /^還沒找到 pi。/)
})

test('#6593 安裝說明的框唸得出是哪一家；時間到，畫面換成「還沒找到」那一句', async () => {
  await openWithout(['claude'])
  const v = await mount()
  try {
    await v.click(v.row('Codex').lastElementChild)
    assert.ok(v.box.querySelector('[role="group"][aria-label="看 Codex 的安裝說明"]'))
    dlg.vendorLogin.state.gaveUp = true
    await settle()
    assert.ok(v.box.textContent.includes(I.gaveUp('Codex')))
    assert.ok(!v.box.textContent.includes(I.watching('Codex')))
  } finally { await shut(v) }
})

test('#6593 pi 裝好了但這一版沒有那一家：不卡在安裝說明，回清單、不替他選', async () => {
  await openWithout(['claude'])
  const v = await mount()
  try {
    await v.click(v.row('DeepSeek').lastElementChild)
    answer('ai_cli_detect', () => detected(['claude', 'pi']))
    answer('pi_models', () => [])
    answer('pi_providers', () => [{ provider: 'deepseek', state: 'missing' }])
    await v.click(v.btn(T.recheck))
    assert.equal(dlg.vendorLogin.state.id, '')
    assert.equal(dlg.partnerDlg.vendor, 'claude')
  } finally { await shut(v) }
})

test('#6593 替別台裝 pi：這台自己有 pi 不算那台裝好', async () => {
  await openWithout(['claude', 'pi'])
  const machines = { machines: [{ node: 'desk2', online: true, launcher: { profiles: [{ id: 'claude', label: 'claude' }], cwd_allow: ['D:/work'] } }], launches: [] }
  answer('relay_launchers', () => machines)
  remoteLaunchers.value = { desk2: machines.machines[0].launcher }
  Object.assign(dlg.partnerDlg, { node: 'desk2', deviceLabel: '家用機' })
  const v = await mount()
  try {
    await v.click(v.row('DeepSeek').lastElementChild)
    await v.click(v.btn(T.recheck))
    assert.equal(dlg.vendorLogin.state.id, 'deepseek')
  } finally { await shut(v) }
})

test('#6593 Gemini 要裝的是 Antigravity 的 agy：這台、別台都講得出來', async () => {
  await openWithout(['claude'])
  const machines = { machines: [{ node: 'desk2', online: true, launcher: { profiles: [{ id: 'claude', label: 'claude' }], cwd_allow: ['D:/work'] } }], launches: [] }
  answer('relay_launchers', () => machines)
  remoteLaunchers.value = { desk2: machines.machines[0].launcher }
  const v = await mount()
  try {
    for (const node of ['self', 'desk2']) {
      Object.assign(dlg.partnerDlg, { node, deviceLabel: node })
      await settle()
      await v.click(v.row('Gemini').lastElementChild)
      assert.match(stepsOf(v)[0], /Antigravity.*agy|agy.*Antigravity/, node)
      assert.match(stepsOf(v)[0], /不是舊版 gemini 指令/, node)
    }
  } finally { await shut(v) }
  assert.match(vendorInstallPlan({ id: 'gemini', label: 'Gemini' }, { local: true }).steps[0], /Antigravity.*agy/)
})

test('#6593 這台還沒查到有沒有裝：不給箭頭，查到了才給；別台照那台的回報', async () => {
  await openWithout(['claude'])
  const found = cliTools.value
  const v = await mount()
  const arrow = label => v.row(label).lastElementChild.getAttribute('aria-label')
  try {
    cliTools.value = {}
    await settle()
    for (const label of ['Claude', 'Codex', 'DeepSeek']) {
      assert.equal(v.row(label).querySelector('.asn-choice-tag').textContent, '尚未安裝')
      assert.ok(!v.row(label).querySelector('button[aria-label*="安裝說明"]'), label)
    }
    dlg.startVendorLogin(dlg.dlgVendors.value.find(m => m.id === 'codex'))
    assert.equal(dlg.vendorLogin.state.id, '')
    cliTools.value = { ...found, pi: undefined }
    await settle()
    assert.equal(arrow('Codex'), '看 Codex 的安裝說明')
    assert.ok(!v.row('DeepSeek').querySelector('button[aria-label*="安裝說明"]'))
    cliTools.value = {}
    remoteLaunchers.value = { desk2: { profiles: [{ id: 'claude', label: 'claude' }], cwd_allow: ['D:/work'] } }
    Object.assign(dlg.partnerDlg, { node: 'desk2', deviceLabel: '家用機' })
    await settle()
    assert.equal(arrow('Grok'), '看 Grok 的安裝說明')
  } finally { await shut(v) }
})
