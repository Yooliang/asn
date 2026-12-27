import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { ACCOUNT_LIST_TEXT, CLOUD_PAIR_VENDORS, CLOUD_SLOT_TEXT, ROSTER_VENDORS, accountAccordionOn, rosterView } from '../../ui/lib/account/account-roster.mjs'
import { CLAIM_TEXT, CLOUD_NAME_PREFIX, createCloudClaim } from '../../ui/lib/account/cloud-claim.mjs'
import { createAddDevice } from '../../ui/lib/account/add-device.mjs'
import { CLAIM_PLATFORM, describeRequest, readPeekBody } from '../../ui/lib/account/host-approve.mjs'
import { AsnAccountList } from '../../ui/parts/account-list.mjs'
import { AsnAccountCard } from '../../ui/parts/account-card.mjs'
import { AsnAddDevice, addAccountOptions } from '../../ui/parts/add-device.mjs'
import { mountComponent, assertNoEl } from '../helpers/render.mjs'
import * as W from '../../../site_official/public/link/logic.mjs'

const NOW = Date.parse('2026-12-16T12:00:00Z')
const iso = ms => new Date(ms).toISOString()
const entry = (vendor, account) => ({ vendor, account, plan: '', windows: [], seen_at: iso(NOW), seen_node: '', nodes: [] })
const read = p => fs.readFileSync(new URL(p, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const flush = async (m, n = 4) => { for (let i = 0; i < n; i++) { await new Promise(r => setTimeout(r, 0)); if (m) await m.nextTick() } }
const slots = { card: ({ vendor, acct }) => globalThis.Vue.h('li', { class: 'probe-card' }, `${vendor.key}|${acct.account}`) }

test('#3835 六家廠商框永遠顯示：沒帳號也六框、順序固定、空狀態不靠整頁一句', () => {
  const empty = rosterView({ accounts: [] }, { now: NOW })
  assert.deepEqual(empty.vendors.map(v => v.key), [...ROSTER_VENDORS])
  assert.deepEqual(empty.vendors.map(v => v.label), ['Claude', 'OpenAI（Codex）', 'Gemini', 'Grok', 'MiniMax', 'Muse'])
  assert.ok(empty.vendors.every(v => v.accounts.length === 0))
  assert.equal(empty.empty, '')
  const one = rosterView({ accounts: [entry('muse', 'mochi@example.test')] }, { now: NOW })
  assert.deepEqual(one.vendors.map(v => v.key), [...ROSTER_VENDORS])
  assert.equal(one.vendors.at(-1).accounts[0].account, 'mochi@example.test')
  const unknown = rosterView({ accounts: [entry('other', 'x@example.test')] }, { now: NOW })
  assert.equal(unknown.vendors.at(-1).key, 'other', '不認得的廠商照舊排最後，不被常駐框吃掉')
})

test('#3835 能配對的五家含 muse 與 gemini（#1917）：前端清單、平台名、雲端名前綴、新增設備帳號選項', () => {
  assert.deepEqual([...CLOUD_PAIR_VENDORS], ['claude', 'codex', 'gemini', 'grok', 'muse'])
  assert.equal(CLAIM_PLATFORM.muse, 'Muse')
  assert.equal(CLOUD_NAME_PREFIX.muse, 'Muse 雲端')
  assert.equal(CLAIM_PLATFORM.gemini, 'Gemini')
  assert.equal(CLOUD_NAME_PREFIX.gemini, 'Gemini 雲端')
  const view = rosterView({ accounts: [entry('muse', 'mochi@example.test'), entry('gemini', 'g@example.test'), entry('minimax', 'x@example.test')] }, { now: NOW })
  assert.deepEqual(addAccountOptions(view, null).map(o => o.label), ['Gemini・g@example.test', 'Muse・mochi@example.test'], 'minimax 不能配對就不進選項，gemini、muse 要進')
})

test('#3835 手風琴門檻：帳號超過 10 或設備超過 20 任一達到才收疊', () => {
  assert.equal(accountAccordionOn({ accounts: 10, devices: 20 }), false)
  assert.equal(accountAccordionOn({ accounts: 11, devices: 0 }), true)
  assert.equal(accountAccordionOn({ accounts: 0, devices: 21 }), true)
  assert.equal(accountAccordionOn(), false)
})

test('#3835 廠商框標題列右側「＋」：只給能配對的五家、按了交出廠牌、空框顯示空狀態（電腦與手機）', async () => {
  for (const layout of ['split', 'stack']) {
    const view = rosterView({ accounts: [entry('claude', 'me@example.test')] }, { now: NOW })
    const m = mountComponent(AsnAccountList, { layout, vendors: view.vendors, title: view.title, pairable: true }, { slots })
    await flush(m)
    try {
      const adds = m.findAll(layout === 'split' ? '.dv-vadd' : '.m-dv-vadd')
      assert.deepEqual(adds.map(b => b.getAttribute('aria-label')), ['新增雲端到Claude', '新增雲端到OpenAI（Codex）', '新增雲端到Gemini', '新增雲端到Grok', '新增雲端到Muse'], layout)
      assert.ok(adds.every(b => b.textContent === ACCOUNT_LIST_TEXT.add), layout)
      const museBox = m.find('[data-vendor="muse"]')
      assert.ok(museBox.textContent.includes(ACCOUNT_LIST_TEXT.emptyPair), `${layout} muse 空框講下一步`)
      const minimaxBox = m.find('[data-vendor="minimax"]')
      assert.ok(minimaxBox.textContent.includes(ACCOUNT_LIST_TEXT.empty) && !minimaxBox.textContent.includes('＋'), `${layout} minimax 空框沒有假入口`)
      await m.trigger(adds.at(-1), 'click')
      assert.deepEqual(m.emitted('add'), [['muse']], layout)
    } finally { m.unmount() }
  }
})

test('#3835 沒給 pairable 就不畫「＋」（殼沒接配對流程時不給假入口）', async () => {
  const view = rosterView({ accounts: [] }, { now: NOW })
  const m = mountComponent(AsnAccountList, { layout: 'split', vendors: view.vendors, title: view.title }, { slots })
  await flush(m)
  try { assertNoEl(m, '.dv-vadd') } finally { m.unmount() }
})

test('#3835 手風琴：超過門檻進頁預設收起、點標題展開、收起時「＋」還在', async () => {
  const accounts = Array.from({ length: 11 }, (_, i) => entry('claude', `u${i}@example.test`))
  const view = rosterView({ accounts }, { now: NOW })
  for (const layout of ['split', 'stack']) {
    const m = mountComponent(AsnAccountList, { layout, vendors: view.vendors, title: view.title, pairable: true }, { slots })
    await flush(m)
    try {
      assert.equal(m.findAll('.probe-card').length, 0, `${layout} 預設收起`)
      assert.ok(m.find(layout === 'split' ? '.dv-vadd' : '.m-dv-vadd'), `${layout} 收起時加號還在`)
      const toggle = m.find('[data-vendor="claude"] ' + (layout === 'split' ? '.dv-vtoggle' : '.m-dv-vtoggle'))
      assert.equal(toggle.getAttribute('aria-expanded'), 'false')
      await m.trigger(toggle, 'click')
      assert.equal(m.findAll('.probe-card').length, 11, `${layout} 點標題展開`)
      assert.equal(m.find('[data-vendor="claude"] ' + (layout === 'split' ? '.dv-vtoggle' : '.m-dv-vtoggle')).getAttribute('aria-expanded'), 'true')
    } finally { m.unmount() }
  }
  const byDevices = mountComponent(AsnAccountList, { layout: 'split', vendors: rosterView({ accounts: [entry('claude', 'me@example.test')] }, { now: NOW }).vendors, title: '我的帳號', pairable: true, deviceCount: 21 }, { slots })
  await flush(byDevices)
  try { assert.equal(byDevices.findAll('.probe-card').length, 0, '設備超過 20 也收起') } finally { byDevices.unmount() }
})

test('#3835 muse 帳號卡有配對鈕；已配對卡保留「再配一個」與「加入夥伴」', async () => {
  const view = rosterView({ accounts: [entry('muse', 'mochi@example.test')] }, { now: NOW })
  const acct = view.vendors.at(-1).accounts[0]
  const fresh = mountComponent(AsnAccountCard, { layout: 'split', vendor: 'muse', acct, rows: [], pairable: true })
  await flush(fresh)
  try {
    const pair = fresh.find('.asn-acct-cloudpair')
    assert.ok(pair, 'muse 未配對要有配對鈕')
    assert.equal(pair.textContent.trim(), CLOUD_SLOT_TEXT.pair)
    await fresh.trigger(pair, 'click')
    assert.deepEqual(fresh.emitted('pair'), [[{ vendor: 'muse', account: 'mochi@example.test', again: false }]], '#882 第一次配對 again=false')
  } finally { fresh.unmount() }
  const paired = mountComponent(AsnAccountCard, { layout: 'stack', vendor: 'muse', acct, rows: [], pairable: true, cloud: { node: 'n-mochi', label: '麻糬', online: true, text: CLOUD_SLOT_TEXT.online } })
  await flush(paired)
  try {
    assert.equal(paired.find('.asn-acct-cloudpair').textContent.trim(), CLOUD_SLOT_TEXT.pairAgain)
    assert.ok(paired.find('.asn-acct-cloudpartners'), '加入夥伴照舊在')
    await paired.trigger(paired.find('.asn-acct-cloudpair'), 'click')
    assert.deepEqual(paired.emitted('pair'), [[{ vendor: 'muse', account: 'mochi@example.test', again: true }]], '#882 再配一個 again=true')
  } finally { paired.unmount() }
})

const fakeApi = peek => {
  const calls = []
  return { calls, peek: async code => { calls.push(['peek', code]); return typeof peek === 'function' ? peek() : peek }, claim: async (code, name, bind, nodeId) => { calls.push(nodeId === undefined ? ['claim', code, name, bind] : ['claim', code, name, bind, nodeId]); return { id: 'n-1', name, kind: 'cloud' } } }
}

test('#3835 廠商框「＋」不帶帳號：自報身分核對後按完成才帶自報綁定', async () => {
  const api = fakeApi({ kind: 'cloud', name: '麻糬', age_s: 60, claimed: { vendor: 'muse', email: 'Mochi@Example.test' }, account_state: 'new' })
  const f = createCloudClaim({ api, notify: () => {}, nameOf: v => `${v}-cloud` })
  f.show({ vendor: 'muse' })
  assert.equal(f.state.bind, null)
  assert.equal(f.state.vendor, 'muse')
  f.next()
  assert.equal(f.state.page, 'code')
  f.input(0, 'ABCD2345')
  await flush()
  assert.equal(f.state.stage, 'confirm')
  assert.deepEqual(f.state.req.claimed, { vendor: 'muse', account: 'mochi@example.test' })
  assert.equal(f.state.req.accountState, 'new')
  assert.equal(api.calls.filter(c => c[0] === 'claim').length, 0, '沒按完成不綁')
  await f.join()
  assert.deepEqual(api.calls.at(-1), ['claim', 'ABCD-2345', 'muse-cloud', { vendor: 'muse', account: 'mochi@example.test' }])
})

test('#3835 自報 existing／new 與未經驗證措辭照定案', () => {
  assert.equal(CLAIM_TEXT.claimedNote, '廠牌與信箱是代理自己填的，未經驗證，請核對是不是你的帳號。')
  assert.equal(CLAIM_TEXT.claimedExisting, '這個帳號已經在帳號頁上了；按完成會再綁一個雲端對話到它。')
  assert.equal(CLAIM_TEXT.claimedNew, '帳號頁上還沒有這個帳號；按完成綁定後，代理回報時會長出卡片。')
  assert.equal(CLAIM_TEXT.mismatch, '代理自報的帳號和要綁的不一樣，沒有加入。請核對後重新申請。')
  const body = { kind: 'cloud', name: '麻糬', age_s: 60, claimed: { vendor: 'muse', email: 'mochi@example.test' }, account_state: 'existing' }
  const peek = readPeekBody(body)
  assert.deepEqual(peek.claimed, { vendor: 'muse', account: 'mochi@example.test' })
  assert.match(describeRequest(peek, NOW, '完成', true), /代理自報的帳號是 Muse「mochi@example\.test」。廠牌與信箱是代理自己填的，未經驗證，請核對是不是你的帳號。這個帳號已經在帳號頁上了；按完成會再綁一個雲端對話到它。/, '真的會綁才講會綁')
  assert.match(describeRequest(peek, NOW), /這個帳號已經在帳號頁上了；按核准只會加入、不會綁帳號，要綁請在帳號頁配對。/, 'host-approve 核准不綁，說明句同官網口徑')
  assert.doesNotMatch(describeRequest(peek, NOW), /會再綁一個雲端對話/)
  const fresh = readPeekBody({ ...body, account_state: 'new' })
  assert.match(describeRequest(fresh, NOW), /帳號頁上還沒有這個帳號；按核准只會加入、不會綁帳號，要綁請在帳號頁配對。/)
  assert.match(describeRequest(fresh, NOW, '完成', true), /帳號頁上還沒有這個帳號；按完成綁定後，代理回報時會長出卡片。/)
  assert.deepEqual(W.readPeekReply(200, body), peek, '網頁核准頁與 App 同一份解析')
  assert.match(W.describeRequest(peek, NOW), /官網按核准只會加入、不會綁帳號/, '官網核准不綁，說明句要講明')
  assert.doesNotMatch(W.describeRequest(peek, NOW), /會再綁一個雲端對話/)
  const req = W.buildApproveRequest({ token: 't', userCode: 'ABCD-2345', name: '麻糬', nodeId: '' })
  assert.equal(JSON.parse(req.init.body).account, undefined, '官網核准不帶自報帳號綁定')
  assert.doesNotMatch(W.doneText({ cloud: true, name: '麻糬', id: 'n-1' }), /綁到/)
  const link = read('../../../site_official/public/link/link.mjs')
  assert.doesNotMatch(link, /claimed/, '官網核准頁不把自報帶進 approve')
  assert.equal(W.errorText('account_mismatch'), CLAIM_TEXT.mismatch)
})

test('#3835 自報與要綁的不一樣就不送核准（卡片配對與廠商框都擋）', async () => {
  const peek = { kind: 'cloud', name: '麻糬', age_s: 60, claimed: { vendor: 'muse', account: 'other@example.test' }, account_state: 'new' }
  const api = fakeApi(peek)
  const f = createCloudClaim({ api, notify: () => {} })
  f.show({ vendor: 'muse', account: 'mochi@example.test' })
  f.input(0, 'ABCD2345')
  await flush()
  await f.join()
  assert.equal(f.state.msg, CLAIM_TEXT.mismatch)
  assert.equal(api.calls.filter(c => c[0] === 'claim').length, 0)
  const api2 = fakeApi({ ...peek, claimed: { vendor: 'claude', account: 'me@example.test' } })
  const g = createCloudClaim({ api: api2, notify: () => {} })
  g.show({ vendor: 'muse' })
  g.input(0, 'ABCD2345')
  await flush()
  await g.join()
  assert.equal(g.state.msg, CLAIM_TEXT.mismatch, '按 muse 框的加號、自報 claude 也擋')
  assert.equal(api2.calls.filter(c => c[0] === 'claim').length, 0)
})

test('#3835 沒自報的新增雲端：按完成只加入不綁帳號', async () => {
  const api = fakeApi({ kind: 'cloud', name: '麻糬', age_s: 60 })
  const f = createCloudClaim({ api, notify: () => {}, nameOf: v => `${v}-cloud` })
  f.show({ vendor: 'muse' })
  f.input(0, 'ABCD2345')
  await flush()
  await f.join()
  assert.deepEqual(api.calls.at(-1), ['claim', 'ABCD-2345', 'muse-cloud', null])
})

test('#3835 電腦新增設備流程：廠商框加號不帶帳號、自報預選但可選不掛帳號、不一致擋下', async () => {
  const peek = { kind: 'cloud', name: '麻糬', age_s: 60, claimed: { vendor: 'muse', email: 'mochi@example.test' }, account_state: 'new' }
  const api = { ...fakeApi(peek), approve: async () => { throw new Error('不該走不綁核准') } }
  const flow = createAddDevice({ api, status: async () => ({ signed_in: true }) })
  flow.start('agent', { vendor: 'muse' })
  assert.equal(flow.state.bind, null)
  assert.equal(flow.state.vendor, 'muse')
  flow.toCode()
  flow.input(0, 'ABCD2345')
  await flush()
  assert.deepEqual(flow.state.account, { vendor: 'muse', account: 'mochi@example.test' })
  assert.match(flow.description(), /代理自報的帳號是 Muse「mochi@example\.test」/)
  await flow.confirm()
  assert.deepEqual(api.calls.at(-1), ['claim', 'ABCD-2345', '麻糬', { vendor: 'muse', account: 'mochi@example.test' }, ''])
  const api3 = { ...fakeApi(peek), approve: async (code, name, nodeId, bind) => { api3.calls.push(['approve', code, name, nodeId, bind]); return { id: 'n-2', name } } }
  const flow3 = createAddDevice({ api: api3, status: async () => ({ signed_in: true }) })
  flow3.start('agent')
  flow3.toCode()
  flow3.input(0, 'ABCD2345')
  await flush()
  assert.deepEqual(flow3.state.account, { vendor: 'muse', account: 'mochi@example.test' }, '自報預選')
  const shown = mountComponent(AsnAddDevice, { flow: flow3, accounts: rosterView({ accounts: [entry('muse', 'mochi@example.test')] }, { now: NOW }) })
  await flush(shown)
  try {
    const sel = shown.find('select.ad-account')
    assert.ok(sel, '自報存在時下拉不藏')
    assert.deepEqual([...sel.options].map(o => o.textContent), ['不掛帳號', 'Muse・mochi@example.test'], '不掛帳號可選')
  } finally { shown.unmount() }
  assert.match(flow3.description(), /按完成綁定後，代理回報時會長出卡片。/, '選自報帳號維持會綁的現文')
  flow3.state.account = null
  assert.match(flow3.description(), /按完成只會加入、不會綁帳號，要綁請在帳號頁配對。/, '選不掛帳號就講只加入不綁')
  assert.doesNotMatch(flow3.description(), /綁定後|會再綁/)
  await flow3.confirm()
  assert.deepEqual(api3.calls.at(-1), ['approve', 'ABCD-2345', '麻糬', '', false], '選不掛帳號就只加入不綁')
  assert.equal(api3.calls.filter(c => c[0] === 'claim').length, 0)
  const api2 = { ...fakeApi({ ...peek, claimed: { vendor: 'claude', email: 'me@example.test' } }), approve: async () => ({}) }
  const flow2 = createAddDevice({ api: api2, status: async () => ({ signed_in: true }) })
  flow2.start('agent', { vendor: 'muse' })
  flow2.toCode()
  flow2.input(0, 'ABCD2345')
  await flush()
  await flow2.confirm()
  assert.equal(flow2.state.msg, CLAIM_TEXT.mismatch)
  assert.equal(api2.calls.filter(c => c[0] === 'claim').length, 0)
})

test('#3835／#4533 加號：設定頁分成一般設備與雲端代理兩顆', () => {
  const panel = read('../../ui/lib/settings/settings-panel.mjs')
  assert.match(panel, /:pairable="Boolean\(cloudClaim\)" :device-count="devs\.length" adds-device :add-pick="addPick" @add="addCloud" @add-pc="addPc"/)
  assert.match(panel, /const addCloud = vendor => \{ add\.value\.start\('agent', \{ vendor \}\); act\('open-setting', 'devices'\) \}/)
  assert.match(panel, /const addPc = vendor => \{ startAdd\('pc', \{ vendor \}\); act\('open-setting', 'devices'\) \}/)
})

test('#4533 廠商列兩顆鈕：有沒有帳號都在，各自交出廠牌；接不了配對的廠商沒有', async () => {
  for (const layout of ['split', 'stack']) {
    const view = rosterView({ accounts: [entry('claude', 'me@example.test')] }, { now: NOW })
    const m = mountComponent(AsnAccountList, { layout, vendors: view.vendors, title: view.title, pairable: true, addsDevice: true }, { slots })
    await flush(m)
    try {
      for (const vendor of ['claude', 'muse']) {
        const bar = m.findAll(`[data-vendor="${vendor}"] [data-adds]`).filter(e => e.tagName === 'BUTTON')
        assert.deepEqual(bar.map(b => b.textContent.trim()), ['＋一般設備', '＋雲端代理'], `${layout} ${vendor}`)
        await m.trigger(bar[0], 'click')
        await m.trigger(bar[1], 'click')
      }
      assert.deepEqual(m.emitted('add-pc'), [['claude'], ['muse']], layout)
      assert.deepEqual(m.emitted('add'), [['claude'], ['muse']], layout)
      assert.equal(m.findAll('[data-vendor="minimax"] [data-adds]').length, 0, `${layout} minimax 接不了配對`)
      const museBox = m.find('[data-vendor="muse"]')
      assert.ok(museBox.textContent.includes(ACCOUNT_LIST_TEXT.empty) && !museBox.textContent.includes('右上角'), `${layout} 空框不再指向沒有的「＋」`)
    } finally { m.unmount() }
  }
})

test('#4533 清單照外層給的展開名單開頁，收放時交回新名單', async () => {
  const view = rosterView({ accounts: Array.from({ length: 11 }, (_, i) => entry('claude', `u${i}@example.test`)) }, { now: NOW })
  const m = mountComponent(AsnAccountList, { layout: 'split', vendors: view.vendors, title: view.title, openVendors: ['claude'] }, { slots })
  await flush(m)
  try {
    const toggle = () => m.find('[data-vendor="claude"] .dv-vtoggle')
    assert.equal(toggle().getAttribute('aria-expanded'), 'true')
    await m.trigger(toggle(), 'click')
    await m.trigger(toggle(), 'click')
    assert.deepEqual(m.emitted('open-change'), [[[]], [['claude']]])
  } finally { m.unmount() }
})

test('#3835 雲端技能文件：claim 收 muse、自報身分、共用流程加各廠商段落、Muse 用自己的信箱', () => {
  const doc = read('../../../site_official/public/skill/asn-cloud-agent.md')
  assert.match(doc, /const VENDORS = \['claude', 'codex', 'gemini', 'grok', 'muse'\]/)
  assert.match(doc, /--vendor <廠牌> --account <信箱>/)
  assert.match(doc, /account: \{ vendor: claimed\.vendor, email: claimed\.account \}/)
  assert.match(doc, /### 1\.4 共用流程與各廠商差異（身分來源／額度／門鈴）/)
  for (const h of ['#### Claude（Duet）', '#### Codex（dots）', '#### Gemini（Google 的「任務」遠端電腦，或 Google 的受管代理）', '#### Grok（Grok Bot）', '#### Muse']) assert.ok(doc.includes(h), h)
  assert.match(doc, /信箱填 \*\*Muse 代理自己的信箱\*\*/)
  assert.match(doc, /\*\*不要填使用者的個人信箱\*\*/)
  assert.match(doc, /第二個 Muse 用它自己的信箱自報與回報/)
  assert.match(doc, /presence 在線判定是最近 \*\*5 分鐘\*\*/)
  assert.match(doc, /保底輪詢每 \*\*60 秒\*\*/)
  assert.match(doc, /bell_topic.*只放記憶體/)
})
