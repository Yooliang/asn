import { test } from 'node:test'
import assert from 'node:assert/strict'
import { ADD_TEXT, CLIP_CLEAR_MS, DOWNLOAD_URL, INSTALL_COMMAND, PASSWORD_PASTE, createAddDevice } from '../../ui/lib/account/add-device.mjs'
import { AsnAddDevice } from '../../ui/parts/add-device.mjs'
import { AsnDeviceDetail } from '../../ui/parts/device-detail.mjs'
import { SettingsPanel } from '../../ui/lib/settings/settings-panel.mjs'
import { createCloudClaim } from '../../ui/lib/account/cloud-claim.mjs'
import { SETTING_CATS, catByKey } from '../../ui/lib/settings/settings-cats.mjs'
import { MOBILE_SETTING_KEYS } from '../../ui/lib/mobile/mobile-settings.mjs'
import { narrowSettingKeys } from '../../ui/lib/roster/narrow-settings.mjs'
import { phoneGuideList } from '../../ui/lib/mobile/mobile-guides.mjs'
import { guideByKey } from '../../ui/lib/settings/guides.mjs'
import { withIdentity } from '../helpers/with-identity.mjs'
import { mountComponent, assertNoEl } from '../helpers/render.mjs'

const CODE = 'ABCD2345'
const BIND = { vendor: 'claude', account: 'a@b.c' }
const settle = async m => { for (let i = 0; i < 6; i++) { await new Promise(r => setTimeout(r, 0)); if (m) await m.nextTick() } }

function fakeApi(over = {}) {
  const calls = []
  const rec = (name, result) => async (...a) => { calls.push([name, ...a]); return typeof result === 'function' ? result(...a) : result }
  const api = {
    peek: rec('peek', { kind: 'cloud', name: '夥伴甲', requested_ms: Date.now() }),
    approve: rec('approve', { id: 'C1', name: '夥伴甲' }),
    claim: rec('claim', { id: 'C2', name: '夥伴甲' }),
    create: rec('create', { id: 'C3', name: '雲端代理', key: 'SECRET-KEY-VALUE' }),
    list: rec('list', { nodes: [] }),
    revoke: rec('revoke', {}),
    ...over,
  }
  return { api, calls, names: () => calls.map(c => c[0]) }
}
const signedIn = async () => ({ signed_in: true })
const flowOf = (over, opts = {}) => {
  const f = fakeApi(over)
  return { ...f, flow: createAddDevice({ api: f.api, reactive: o => o, status: signedIn, copy: async () => {}, read: async () => CODE, ...opts }) }
}
const atCheck = async (flow, page = 'agent', opts) => {
  flow.start(page, opts)
  flow.toCode()
  flow.input(0, CODE)
  await settle()
}

test('#4251 手動密碼的說明不含節點代號與名字', () => {
  assert.doesNotMatch(PASSWORD_PASTE, /節點代號|名字|金鑰/)
  assert.match(PASSWORD_PASTE, /ASN_RELAY_KEY/)
})

test('#4251 8 碼填滿自動確認，通過才能按完成；送出前再看一次', async () => {
  const { flow, names, calls } = flowOf()
  flow.start('agent')
  flow.toCode()
  flow.input(0, CODE.slice(0, 7))
  await settle()
  assert.deepEqual(names(), [])
  assert.equal(flow.state.req, null)
  flow.input(7, CODE.slice(7))
  await settle()
  assert.equal(flow.state.req.name, '夥伴甲')
  flow.state.nodeId = 'N1'
  await flow.confirm()
  assert.deepEqual(names(), ['peek', 'peek', 'approve'])
  assert.deepEqual(calls[2].slice(1), ['ABCD-2345', '夥伴甲', 'N1', false])
  assert.equal(flow.state.page, 'joined')
  assert.match(flow.state.joinedText, /設備清單/)
})

test('#4251 送出前那次發現代碼用掉了或內容換了：不送出、清掉重來', async () => {
  for (const second of [() => { throw new Error('這個設備碼已經用過') }, () => ({ kind: 'cloud', name: '別人', requested_ms: 1 })]) {
    let n = 0
    const { flow, names } = flowOf({ peek: async () => (++n === 1 ? { kind: 'cloud', name: '夥伴甲', requested_ms: 1 } : second()) })
    await atCheck(flow)
    await flow.confirm()
    assert.deepEqual(names(), [])
    assert.equal(flow.state.req, null)
    assert.equal(flow.state.boxes.join(''), '')
    assert.ok(flow.state.msg)
    assert.equal(flow.state.page, 'code')
  }
})

test('#4251 從帳號頁配對：掛到那個帳號走 claim，填了節點代號一起帶（#4270）；主機的碼不收', async () => {
  const a = flowOf()
  await atCheck(a.flow, 'agent', { bind: BIND })
  assert.deepEqual(a.flow.state.account, BIND)
  a.flow.state.nodeId = 'N1'
  await a.flow.confirm()
  assert.deepEqual(a.names(), ['peek', 'peek', 'claim'])
  assert.deepEqual(a.calls[2].slice(1), ['ABCD-2345', '夥伴甲', BIND, 'N1'])

  const h = flowOf({ peek: async () => ({ kind: 'host', name: '主機甲', requested_ms: 1 }) })
  await atCheck(h.flow, 'agent', { bind: BIND })
  assert.equal(h.flow.state.req, null)
  assert.match(h.flow.state.msg, /主機/)
})

test('#4251 綁定設備的同一組 8 碼：按「確認」走 approve 帶 bind，不需要名字', async () => {
  const { flow, calls, names } = flowOf({ peek: async () => ({ kind: 'bind', name: '舊主機', requested_ms: 1, replaces_key: true }) })
  await atCheck(flow, 'host')
  assert.equal(flow.confirmLabel(), '確認')
  assert.ok(flow.warning())
  await flow.confirm()
  assert.deepEqual(names(), ['approve'])
  assert.deepEqual(calls[0].slice(1), ['ABCD-2345', '', '', true])
})

test('#4251 連線密碼：只在記憶體，按完成或離開就丟；建立中離開不留下；不寫進任何紀錄', async () => {
  const logged = []
  const info = console.info, log = console.log
  console.info = console.log = (...a) => logged.push(a.join(' '))
  try {
    const a = flowOf(undefined, { copy: async () => { throw new Error('denied') } })
    a.flow.start('agent')
    await a.flow.makePassword()
    assert.equal(a.flow.state.secret.key, 'SECRET-KEY-VALUE')
    await a.flow.copyPassword()
    a.flow.close()
    assert.equal(a.flow.state.secret, null)
    assert.ok(!JSON.stringify(a.flow.state).includes('SECRET-KEY-VALUE'))
    a.flow.start('agent')
    await a.flow.makePassword()
    a.flow.leave()
    assert.equal(a.flow.state.secret, null)
    assert.equal(a.flow.state.listMsg, ADD_TEXT.droppedSecret)

    let release
    const b = flowOf({ create: () => new Promise(r => { release = r }) })
    b.flow.start('agent')
    const pending = b.flow.makePassword()
    b.flow.leave()
    release({ id: 'C9', name: 'x', key: 'SECRET-KEY-VALUE' })
    await pending
    assert.equal(b.flow.state.secret, null)
    assert.equal(b.flow.state.listMsg, ADD_TEXT.lostSecret)
  } finally { console.info = info; console.log = log }
  assert.ok(!logged.join('\n').includes('SECRET-KEY-VALUE'))
})

test('#4341 複製密碼後 60 秒清剪貼簿；按完成或離開也清', async () => {
  const written = [], timers = []
  const timer = { set: (fn, ms) => { timers.push({ fn, ms }); return timers.length - 1 }, clear: id => { if (timers[id]) timers[id].cleared = true } }
  const a = flowOf(undefined, { copy: async t => { written.push(t) }, timer })
  a.flow.start('agent'); a.flow.setWay('password')
  await a.flow.makePassword(); await a.flow.copyPassword()
  assert.deepEqual(written, ['SECRET-KEY-VALUE'])
  assert.equal(timers.at(-1).ms, CLIP_CLEAR_MS)
  assert.equal(CLIP_CLEAR_MS, 60_000)
  assert.match(ADD_TEXT.clipNote, /嘗試/)
  timers.at(-1).fn(); await settle()
  assert.deepEqual(written, ['SECRET-KEY-VALUE', ''])
  assert.equal(a.flow.state.clipNote, ADD_TEXT.clipCleared)

  const b = flowOf(undefined, { copy: async t => { written.push(t) }, timer })
  b.flow.start('agent'); await b.flow.makePassword(); await b.flow.copyPassword()
  await b.flow.close()
  assert.equal(written.at(-1), '', '按完成就清')
  assert.equal(b.flow.state.secret, null)

  const c = flowOf(undefined, { copy: async t => { written.push(t) }, timer })
  c.flow.start('agent'); await c.flow.makePassword(); await c.flow.copyPassword()
  await c.flow.leave()
  assert.equal(written.at(-1), '', '離開就清')
  assert.equal(c.flow.state.listMsg, ADD_TEXT.droppedSecret)
})

test('#4825 預設 timer 不能把瀏覽器的 setTimeout 當物件方法叫（Illegal invocation）', async () => {
  const realSet = globalThis.setTimeout, realClear = globalThis.clearTimeout
  const scheduled = [], cleared = []
  const guard = name => function (...a) {
    if (this !== undefined && this !== globalThis) throw new Error(`Illegal invocation: ${name}`)
    return name === 'setTimeout' ? (scheduled.push(a), scheduled.length) : cleared.push(a[0])
  }
  globalThis.setTimeout = guard('setTimeout')
  globalThis.clearTimeout = guard('clearTimeout')
  try {
    const written = []
    const a = flowOf(undefined, { copy: async t => { written.push(t) } })
    a.flow.start('agent'); await a.flow.makePassword(); await a.flow.copyPassword()
    assert.deepEqual(written, ['SECRET-KEY-VALUE'])
    assert.equal(scheduled.length, 1)
    assert.equal(scheduled[0][1], CLIP_CLEAR_MS)
    await a.flow.copyPassword()
    assert.deepEqual(cleared, [1], '再複製一次要先取消前一個計時')
    assert.equal(scheduled.length, 2)
  } finally { globalThis.setTimeout = realSet; globalThis.clearTimeout = realClear }
})

test('#4341 清剪貼簿失敗不能沒聲音：畫面提醒用別的內容蓋掉，回到前景再試；離開時清單頁也講', async () => {
  let fail = true, now = 1_000_000
  const written = []
  const a = flowOf(undefined, {
    copy: async t => { if (t === '' && fail) throw new Error('denied'); written.push(t) },
    now: () => now, timer: { set: () => 1, clear: () => {} },
  })
  const info = console.info; console.info = () => {}
  try {
    a.flow.start('agent'); await a.flow.makePassword(); await a.flow.copyPassword()
    now += CLIP_CLEAR_MS + 1
    assert.equal(await a.flow.clearClipboard(), false)
    assert.equal(a.flow.state.clipNote, ADD_TEXT.clipFail)
    assert.match(ADD_TEXT.clipFail, /密碼可能還在裡面/)
    fail = false
    a.flow.onVisible(); await settle()
    assert.deepEqual(written.filter(t => t === ''), [''])
    assert.equal(a.flow.state.clipNote, ADD_TEXT.clipCleared)

    fail = true
    const b = flowOf(undefined, { copy: async t => { if (t === '' && fail) throw new Error('denied'); written.push(t) }, timer: { set: () => 1, clear: () => {} } })
    b.flow.start('agent'); await b.flow.makePassword(); await b.flow.copyPassword()
    await b.flow.leave()
    assert.equal(b.flow.state.listMsg, ADD_TEXT.droppedSecret + ADD_TEXT.clipFail)
  } finally { console.info = info }
})

const flowIn = (Vue, over) => {
  const f = fakeApi(over)
  return { ...f, flow: createAddDevice({ api: f.api, reactive: Vue.reactive, status: signedIn, openUrl: over?.openUrl, copy: async () => {}, read: async () => CODE }) }
}
const click = async (m, sel) => { await m.trigger(m.find(sel), 'click'); await settle(m) }

test('#4251 雲端代理頁：兩個分頁第一步都是貼說明；下一步到 8 碼頁；完成要等確認過才能按', async () => {
  let h
  const m = mountComponent(AsnAddDevice, Vue => { h = flowIn(Vue); h.flow.start('agent'); return { flow: h.flow } })
  try {
    await settle(m)
    assert.equal(m.find('.ad-step b').textContent, ADD_TEXT.talk)
    await click(m, '.ad-way-password')
    assert.equal(m.find('.ad-step b').textContent, ADD_TEXT.talk)
    assert.ok(m.find('.ad-make'))
    await click(m, '.ad-way-code')
    await click(m, '.ad-next')
    assert.equal(m.find('.ad-submit').disabled, true)
    h.flow.input(0, CODE)
    await settle(m)
    assert.equal(m.find('.ad-submit').disabled, false)
    assert.ok(m.find('.ad-name'))
    assert.ok(m.find('.ad-account'))
    assertNoEl(m, '.ad-back-none')
  } finally { m.unmount() }
})

test('#4270 核對頁選了掛到帳號：節點代號欄仍可填，送出時一起帶', async () => {
  let h
  const m = mountComponent(AsnAddDevice, Vue => { h = flowIn(Vue); h.flow.start('agent', { bind: BIND }); return { flow: h.flow } })
  try {
    await settle(m)
    await click(m, '.ad-way-code')
    await click(m, '.ad-next')
    h.flow.input(0, CODE)
    await settle(m)
    assert.equal(h.flow.state.account?.account, BIND.account)
    assert.ok(m.find('.ad-node'), '節點代號欄要在')
    assert.equal(m.find('.ad-node').disabled, false)
    assert.doesNotMatch(m.container.textContent, /掛到帳號時節點代號/)
    h.flow.state.nodeId = 't1-cloud'
    await click(m, '.ad-submit')
    const sent = h.calls.find(c => c[0] === 'claim')
    assert.equal(sent?.[4], 't1-cloud')
  } finally { m.unmount() }
})

test('#4251 手動密碼頁：密碼欄遮住，按顯示才看得到；完成後整欄消失', async () => {
  let h
  const m = mountComponent(AsnAddDevice, Vue => { h = flowIn(Vue); h.flow.start('agent'); h.flow.setWay('password'); return { flow: h.flow } })
  try {
    await click(m, '.ad-make')
    assert.equal(m.find('.ad-secret').getAttribute('type'), 'password')
    assert.ok(m.container.textContent.includes(ADD_TEXT.clipNote), '複製後會清剪貼簿的提示要在畫面上')
    await click(m, '.ad-reveal')
    assert.equal(m.find('.ad-secret').getAttribute('type'), 'text')
    await click(m, '.ad-done')
    assert.equal(h.flow.state.secret, null)
  } finally { m.unmount() }
})

test('#4251 一般設備頁開下載頁；開不了要講出來；雲端設備頁是那一行指令', async () => {
  const opened = []
  let h, fail = false
  const m = mountComponent(AsnAddDevice, Vue => { h = flowIn(Vue, { openUrl: async u => { if (fail) throw new Error('no'); opened.push(u) } }); h.flow.start('pc'); return { flow: h.flow } })
  try {
    await click(m, '.ad-download')
    assert.deepEqual(opened, [DOWNLOAD_URL])
    fail = true
    await click(m, '.ad-download')
    assert.match(m.container.textContent, /開不了下載頁/)
    h.flow.start('host')
    await settle(m)
    assert.equal(m.find('.ad-command').textContent, INSTALL_COMMAND)
  } finally { m.unmount() }
})

const DEV = (key, label, o = {}) => withIdentity({ key, label, self: false, kind: '電腦', online: true, onlineText: '在線', hidden: false, removed: false, vendors: [], ...o })
const NODES = { nodes: [{ id: 'C1', name: '夥伴甲', online: true, last_seen_at: new Date().toISOString() }, { id: 'W1', name: '等著的', online: false, last_seen_at: null }] }

function mountPanel({ over = {}, props = {} } = {}) {
  let h, claim
  const m = mountComponent(SettingsPanel, Vue => {
    h = fakeApi({ list: async () => NODES, ...over })
    claim = createCloudClaim({ api: h.api, reactive: Vue.reactive, status: signedIn })
    return { st: { devices: [DEV('G', '舊電腦', { self: true }), DEV('C1', '夥伴甲', { cloud: true })] }, meAv: '', catKey: 'devices', cloudClaim: claim, ...props }
  })
  return { m, h: () => h, claim: () => claim }
}
const rows = m => m.findAll('.dv-list .dv-row').map(li => li.getAttribute('data-dev'))

test('#4251 設備頁：三顆新增鈕；清單補上還沒連上來的雲端代理；撤銷要在細部頁確認', async () => {
  const { m, h, claim } = mountPanel()
  try {
    await settle(m)
    assert.deepEqual(m.findAll('.ad-add button').map(b => b.textContent.trim()), ['＋一般設備', '＋雲端代理', '＋雲端設備'])
    assert.deepEqual(rows(m), ['G', 'C1', 'W1'])
    assert.match(m.find('[data-dev="W1"] .dv-sub').textContent, /等代理上線/)
    assertNoEl(m, '.dv-list .dv-revoke')
    await m.trigger(m.find('[data-dev="W1"] > button:last-child'), 'click')
    await settle(m)
    await click(m, '.dv-revoke')
    assert.ok(!h().names().includes('revoke'))
    await m.trigger(m.findByText(ADD_TEXT.revoke, '.asn-confirm button'), 'click')
    await settle(m)
    assert.deepEqual(h().calls.filter(c => c[0] === 'revoke'), [['revoke', 'W1']])
    assert.deepEqual(rows(m), ['G', 'C1'])
    assert.match(m.container.textContent, /已撤銷/); assert.equal(claim().add.state.listKind, 'ok'); assert.equal(m.find('p.asn-status.k-ok').textContent.trim(), ADD_TEXT.revoked); assert.equal(m.findAll('p.asn-status.k-fail').length, 0, '撤銷成功不能畫成失敗')
    assert.equal(claim().add.state.page, '')
  } finally { m.unmount() }
})

test('#4251 設備頁：按新增鈕開整頁（不是彈窗），返回回清單；離開設定頁丟掉密碼並放掉離開前詢問', async () => {
  const seen = []
  const { m, claim } = mountPanel({ props: { cloudKey: v => seen.push(v) } })
  try {
    await settle(m)
    await click(m, '.ad-add-agent')
    assert.ok(m.find('.ad-page'))
    assertNoEl(m, '.dv-list')
    assertNoEl(m, 'dialog')
    await click(m, '.ad-back')
    assert.ok(m.find('.dv-list'))
    await click(m, '.ad-add-agent')
    await click(m, '.ad-way-password')
    await click(m, '.ad-make')
    assert.equal(seen.at(-1), true)
    m.unmount()
    assert.equal(claim().add.state.secret, null)
    assert.equal(seen.at(-1), false)
  } finally { m.unmount() }
})

test('#4251 細部頁：在線的雲端代理同時有改名、移除（不能按）、撤銷；沒連上來的只有改名與撤銷', () => {
  for (const [dev, remove] of [[DEV('C1', 'x', { cloud: true }), true], [DEV('W1', 'y', { cloud: true, cloudOnly: true, online: false }), false]]) {
    const m = mountComponent(AsnDeviceDetail, { dev, revocable: true })
    try {
      const names = m.findAll('.dvid-actions button').map(b => b.textContent.trim())
      assert.ok(names.includes(ADD_TEXT.revoke))
      assert.equal(names.includes('永久移除'), remove)
    } finally { m.unmount() }
  }
})

test('#3186 舊手機頁刪掉後沒有「雲端代理」設定分類，使用指引指到「設備」頁找得到的鈕', () => {
  assert.ok(!SETTING_CATS.some(c => c.key === 'cloud'))
  assert.equal(catByKey('cloud'), null)
  assert.deepEqual(MOBILE_SETTING_KEYS, narrowSettingKeys({ phone: true }), '手機的分類表和清單頁實際列出的一樣')
  const note = phoneGuideList().find(g => g.key === 'cloud').note
  for (const label of [catByKey('devices').title, ADD_TEXT.buttons.agent, ADD_TEXT.buttons.host]) assert.ok(note.includes(`「${label}」`), `手機指引沒有指到「${label}」`)
  assert.doesNotMatch(note, /分頁有「雲端代理」/)
  assert.doesNotMatch(JSON.stringify(guideByKey('cloud').blocks), /舊版手機/)
})

test('#4251 帳號卡按「＋雲端代理」跳到雲端代理頁、寫明帳號；取消回帳號頁', async () => {
  let claim, h
  const acct = { account: 'a@b.c', plan: 'max', quota: {}, usedOn: [] }
  const m = mountComponent(SettingsPanel, Vue => {
    h = fakeApi()
    claim = createCloudClaim({ api: h.api, reactive: Vue.reactive, status: signedIn })
    return { st: { devices: [], myAccounts: { title: '帳號', vendors: [{ key: 'claude', label: 'Claude', account: '', reported: true, extra: '', accounts: [acct], switchable: false, switchHint: '' }] } }, meAv: '', catKey: 'accounts', cloudClaim: claim }
  })
  try {
    await settle(m)
    await click(m, '.asn-acct-cloudpair')
    assert.deepEqual(claim.add.state.bind, BIND)
    assert.equal(claim.add.state.page, 'agent')
    assert.equal(claim.state.open, false)
    assert.deepEqual(m.emitted('act'), [['open-setting', 'devices']])
  } finally { m.unmount() }
  const p = mountComponent(AsnAddDevice, Vue => { const f = flowIn(Vue); f.flow.start('agent', { bind: BIND }); h = f; return { flow: f.flow } })
  try {
    assert.match(p.container.textContent, /配對到帳號：a@b\.c/)
    await click(p, '.ad-cancel')
    assert.deepEqual(p.emitted('cancel'), [[BIND, 'claude']], '取消交出 bind 與 vendor')
  } finally { p.unmount() }
})

test('#3835 電腦廠商框「＋」取消回帳號頁；一般新增取消不跳頁', async () => {
  for (const [vendor, want] of [['muse', [['open-setting', 'accounts']]], ['', []]]) {
    let claim
    const m = mountComponent(SettingsPanel, Vue => {
      const h = fakeApi()
      claim = createCloudClaim({ api: h.api, reactive: Vue.reactive, status: signedIn })
      claim.add.start('agent', vendor ? { vendor } : {})
      return { st: { devices: [], myAccounts: null }, meAv: '', catKey: 'devices', cloudClaim: claim }
    })
    try {
      await settle(m)
      await click(m, '.ad-cancel')
      assert.deepEqual(m.emitted('act'), want, vendor || '一般新增')
    } finally { m.unmount() }
  }
})

test('#4533 帳號頁廠商列兩顆鈕各開各的新增頁，帶著廠商', async () => {
  for (const [sel, page] of [['.dv-vadd[data-adds="pc"]', 'pc'], ['.dv-vadd[data-adds="agent"]', 'agent']]) {
    let claim
    const m = mountComponent(SettingsPanel, Vue => {
      const h = fakeApi()
      claim = createCloudClaim({ api: h.api, reactive: Vue.reactive, status: signedIn })
      return { st: { devices: [], myAccounts: { title: '帳號', vendors: [{ key: 'claude', label: 'Claude', account: '', reported: true, extra: '', accounts: [], switchable: false, switchHint: '' }] } }, meAv: '', catKey: 'accounts', cloudClaim: claim }
    })
    try {
      await settle(m)
      await click(m, sel)
      assert.equal(claim.add.state.page, page)
      assert.equal(claim.add.state.vendor, 'claude')
      assert.equal(claim.state.open, false)
      assert.deepEqual(m.emitted('act'), [['open-setting', 'devices']])
    } finally { m.unmount() }
  }
})

test('#4533 廠商展開與否記在本機：重新開帳號頁維持原狀', async () => {
  const saved = new Map()
  const before = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: k => saved.get(k) ?? null, setItem: (k, v) => saved.set(k, v), removeItem: k => saved.delete(k) } })
  const accounts = Array.from({ length: 11 }, (_, i) => ({ account: `u${i}@b.c`, plan: 'max', quota: {}, usedOn: [] }))
  const open = async () => {
    const m = mountComponent(SettingsPanel, () => ({ st: { devices: [], myAccounts: { title: '帳號', vendors: [{ key: 'claude', label: 'Claude', account: '', reported: true, extra: '', accounts, switchable: false, switchHint: '' }] } }, meAv: '', catKey: 'accounts' }))
    await settle(m)
    return m
  }
  const expanded = m => m.find('.dv-vtoggle').getAttribute('aria-expanded')
  try {
    const first = await open()
    assert.equal(expanded(first), 'false')
    await click(first, '.dv-vtoggle')
    first.unmount()
    const second = await open()
    assert.equal(expanded(second), 'true', '回來不用再展開')
    await click(second, '.dv-vtoggle')
    second.unmount()
    const third = await open()
    assert.equal(expanded(third), 'false', '收起也記得')
    third.unmount()
    saved.set('asnAccountOpen', 'x{')
    const broken = await open()
    assert.equal(expanded(broken), 'false', '記錄壞掉當成全部收起')
    broken.unmount()
  } finally {
    if (before) Object.defineProperty(globalThis, 'localStorage', before)
    else delete globalThis.localStorage
  }
})

test('#4533 從帳號頁進來的新增頁：上面寫「← 帳號」，返回與完成都交回帳號頁', async () => {
  for (const [from, label] of [[{ vendor: 'claude' }, ADD_TEXT.backAccounts], [{}, ADD_TEXT.back]]) {
    for (const sel of ['.ad-back', '.ad-done']) {
      let flow
      const m = mountComponent(AsnAddDevice, Vue => { const f = flowIn(Vue); f.flow.start('pc', from); flow = f.flow; return { flow } })
      try {
        assert.equal(m.find('.ad-back').textContent.trim(), label)
        await click(m, sel)
        assert.equal(flow.state.page, '')
        assert.deepEqual(m.emitted('cancel'), [[null, from.vendor ?? '']])
      } finally { m.unmount() }
    }
  }
})

test('#4533 窄版返回鍵：帳號頁進來的新增頁退回帳號分頁，其他情況照原本的退', async () => {
  const { useNarrowSettings } = await import('../../ui/lib/roster/narrow-settings-view.mjs')
  let stepBack, setSt, st
  const flow = { state: null, left: 0, leave() { this.left++; this.state = { page: '', vendor: '', bind: null } } }
  const host = mountComponent({ props: ['run'], setup: p => { p.run(); return () => null } }, { run: () => {
    const Vue = globalThis.Vue
    setSt = Vue.reactive({ acctTab: 'devices' })
    st = Vue.reactive({ fourth: { page: { kind: 'acct', node: '' } } })
    useNarrowSettings({ fourth: { useStepBack: f => { stepBack = f } }, st, setSt, summary: () => '', apply: () => {}, wakeDevices: () => {}, updateWaiting: () => false, addFlow: flow })
  } })
  try {
    flow.state = { page: 'agent', vendor: '', bind: null }
    assert.equal(stepBack(), false, '設備頁進來的新增頁照原本退')
    flow.state = { page: 'pc', vendor: 'claude', bind: null, busy: true }
    assert.equal(stepBack(), true, '忙的時候留在原頁')
    assert.equal(flow.left, 0)
    flow.state = { page: 'pc', vendor: 'claude', bind: null }
    st.fourth = { page: { kind: 'setting', cat: 'me' } }
    await Promise.resolve()
    assert.equal(stepBack(), false, '不在設備與帳號頁')
    st.fourth = { page: { kind: 'acct', node: '' } }
    await Promise.resolve()
    assert.equal(stepBack(), true)
    assert.equal(flow.left, 1)
    assert.equal(setSt.acctTab, 'accounts')
  } finally { host.unmount() }
})

test('#4251 窄版：開「帳號」類的要求換到同一頁的分頁，不另開雲端代理頁', async () => {
  const { useNarrowSettings } = await import('../../ui/lib/roster/narrow-settings-view.mjs')
  const opened = []
  let setSt
  const host = mountComponent({ props: ['run'], setup: p => { p.run(); return () => null } }, { run: () => {
    const Vue = globalThis.Vue
    setSt = Vue.reactive({ acctTab: 'accounts' })
    const st = Vue.reactive({ fourth: { page: { kind: 'acct', node: '' } } })
    const v = useNarrowSettings({ fourth: { open: p => opened.push(p), pushLayer: p => opened.push(p), back() {} }, st, setSt, summary: () => '', apply: () => {}, wakeDevices: () => {}, updateWaiting: () => false })
    v.act('open-setting', 'devices')
  } })
  host.unmount()
  assert.equal(setSt?.acctTab, 'devices')
  assert.deepEqual(opened, [])
})

test('#4251 只在雲端清單裡的那一台開詳情，寬窄頁面仍認得它（手機樣式表才會載入）', async () => {
  const { deviceListed, withCloudKeys } = await import('../../ui/lib/settings/wide-device.mjs')
  const claim = { add: { state: { rows: [{ id: 'C1' }] } } }
  assert.equal(deviceListed({ cat: 'devices', dev: 'C1', devices: withCloudKeys([{ key: 'P' }], claim) }), true)
  assert.equal(deviceListed({ cat: 'devices', dev: 'C1', devices: withCloudKeys([{ key: 'P' }], null) }), false)
  const { readFileSync } = await import('node:fs')
  for (const p of ['list', 'panel']) assert.match(readFileSync(new URL(`../../ui/pages/${p}/${p}.js`, import.meta.url), 'utf8'), /withCloudKeys\((deviceTree|devices)\.value, cloudClaim\)/, p)
})

test('#4251 雲端代理在設備詳情改名：走雲端改名指令再重讀清單，失敗寫出原因', async () => {
  const calls = []
  const api = { rename: async (...a) => { calls.push(['rename', ...a]) }, list: async () => { calls.push(['list']); return { nodes: [] } } }
  const f = createAddDevice({ api, status: signedIn })
  await f.rename('C1', ' 小真 ')
  assert.deepEqual(calls, [['rename', 'C1', '小真'], ['list']])
  api.rename = async () => { throw new Error('rename failed') }
  await f.rename('C1', '小真')
  assert.ok(f.state.listMsg)
  const { readFileSync } = await import('node:fs')
  assert.match(readFileSync(new URL('../../ui/lib/settings/settings-panel.mjs', import.meta.url), 'utf8'), /if \(revocable\.value\) void add\.value\.rename\(node, renameText\.value\)/)
})

test('#4251 永久移除的確認框：同時能撤銷的雲端代理多一句說明，其他設備維持原文；兩種版面都一樣', async () => {
  const { DEVICE_TEXT } = await import('../../ui/lib/device/device-order.mjs')
  const added = '移除只是不再顯示，不會撤銷；要讓它的連線密碼失效請按撤銷。'
  for (const layout of ['split', 'stack']) for (const revocable of [true, false]) {
    const m = mountComponent(AsnDeviceDetail, { dev: DEV('C1', '小真', { cloud: revocable }), layout, revocable, askRemove: true })
    try {
      const text = m.container.textContent
      assert.ok(text.includes(DEVICE_TEXT.confirmRemove('小真')), `${layout} ${revocable} 原文`)
      assert.equal(text.includes(added), revocable, `${layout} ${revocable}`)
    } finally { m.unmount() }
  }
})