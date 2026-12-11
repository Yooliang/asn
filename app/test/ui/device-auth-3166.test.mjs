import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildDeviceTree } from '../../ui/lib/device/device-tree.mjs'
import { AsnDeviceDetail } from '../../ui/parts/device-detail.mjs'
import { mountComponent, assertNoEl } from '../helpers/render.mjs'

const NOW = Date.parse('2026-12-11T12:00:00Z')
const at = new Date(NOW).toISOString()
const friends = [
  { node: 'S', device: '本機', engine: 'claude', kind: 'pc' },
  { node: 'W', device: '工作機', engine: 'claude', kind: 'pc', status: 'online' },
  { node: 'M', device: '手機', engine: '', kind: 'phone', status: 'online' },
]
const reports = { W: { error: '', asnOnline: true, reportedAt: at, accounts: [
  { vendor: 'claude', email: 'a@x.test', plan: 'claude_max', current: true, login_failed: true },
  { vendor: 'claude', email: 'b@x.test', plan: 'claude_pro', current: false },
] } }
const device = (key, more = {}) => buildDeviceTree({ friends, nodeOrder: ['S', 'W', 'M'], selfNode: 'S', reports, now: NOW, ...more }).find(d => d.key === key)

const tabs = m => m.findAll('.dv-tabs button').map(b => b.textContent.trim())
const openAuth = m => m.trigger(m.find('.dv-auth-tab'), 'click')
const sections = m => m.findAll('.dv-auth [data-vendor]')

for (const layout of ['split', 'stack']) {
  test(`#3166 ${layout}：電腦的詳情有「授權」分頁，打開後四家各一區、帳號一個一列，詳情內容收起來`, async () => {
    const m = mountComponent(AsnDeviceDetail, { dev: device('W'), layout })
    try {
      assert.deepEqual(tabs(m), ['詳情', '授權'])
      assert.equal(sections(m).length, 0)
      await openAuth(m)
      assert.deepEqual(sections(m).map(s => s.dataset.vendor), ['claude', 'codex', 'gemini', 'grok'])
      assertNoEl(m, layout === 'split' ? '.dvid-actions' : '.m-dv-info', '詳情的內容不同時顯示')
      const [claude, codex] = sections(m)
      const rows = [...claude.querySelectorAll('[data-email]')]
      assert.deepEqual(rows.map(r => r.dataset.email), ['a@x.test', 'b@x.test'])
      assert.match(rows[0].textContent, /使用中/)
      assert.match(rows[0].textContent, /登入已失效/)
      assert.doesNotMatch(rows[1].textContent, /使用中|登入已失效/)
      assert.match(rows[1].textContent, /Pro/)
      assert.doesNotMatch(claude.textContent, /claude_/, '方案寫給人看的名字，不露內部代號')
      assert.equal(codex.querySelectorAll('[data-email]').length, 0)
      assert.ok(codex.querySelector('small').textContent.trim(), '沒有帳號的那一家要寫目前的狀態，不留空區')
    } finally { m.unmount() }
  })
}

test('#3166 存的登入不完整的帳號，那一列標「登入不完整」', async () => {
  const incomplete = { W: { ...reports.W, accounts: [
    { vendor: 'claude', email: 'c@x.test', plan: 'claude_pro', current: false, login_incomplete: true },
    { vendor: 'claude', email: 'd@x.test', plan: 'claude_pro', current: false },
  ] } }
  const m = mountComponent(AsnDeviceDetail, { dev: device('W', { reports: incomplete }) })
  try {
    await openAuth(m)
    const rows = [...sections(m)[0].querySelectorAll('[data-email]')]
    assert.match(rows[0].textContent, /登入不完整/)
    assert.doesNotMatch(rows[1].textContent, /登入不完整/)
  } finally { m.unmount() }
})

test('#3166 設備列原樣帶著後台回報的能力，沒回報是 null', () => {
  const caps = { login_phone: true }
  assert.deepEqual(device('W', { machines: { W: { platform: 'windows', caps } } }).caps, caps)
  assert.equal(device('W', { machines: { W: { platform: 'windows' } } }).caps, null)
  assert.equal(device('W').caps, null)
})

test('#3166 手機與雲端節點沒有「授權」分頁', () => {
  for (const dev of [device('M'), { ...device('W'), cloud: true }]) {
    const m = mountComponent(AsnDeviceDetail, { dev, layout: 'split' })
    try { assert.deepEqual(tabs(m), ['詳情']) } finally { m.unmount() }
  }
})

test('#3166 兩個插槽只在 Claude 區：區底一個、每個帳號列一個，拿得到整份設備資料與那一列帳號', async () => {
  const slots = {
    'auth-new': ({ dev }) => [globalThis.Vue.h('i', { class: 'slot-new', 'data-node': dev.key, 'data-asn': String(dev.asnOnline) })],
    'auth-row': ({ dev, account }) => [globalThis.Vue.h('i', { class: 'slot-row', 'data-node': dev.key, 'data-account': account.email })],
  }
  const m = mountComponent(AsnDeviceDetail, { dev: device('W') }, { slots })
  try {
    await openAuth(m)
    const [claude] = sections(m)
    assert.equal(m.findAll('.slot-new').length, 1)
    assert.ok(claude.querySelector('.slot-new[data-node="W"][data-asn="true"]'))
    assert.deepEqual([...claude.querySelectorAll('.slot-row')].map(s => s.dataset.account), ['a@x.test', 'b@x.test'])
    assert.equal(m.findAll('.slot-row').length, 2)
  } finally { m.unmount() }
})

test('#3166 換一台設備回到「詳情」', async () => {
  let props
  const m = mountComponent(AsnDeviceDetail, Vue => (props = Vue.reactive({ dev: device('W') })))
  try {
    await openAuth(m)
    assert.equal(sections(m).length, 4)
    props.dev = device('S')
    await m.nextTick(); await m.nextTick()
    assert.equal(sections(m).length, 0)
    assert.deepEqual(tabs(m), ['詳情', '授權'])
  } finally { m.unmount() }
})

test('#3166 設備列帶 ASN 在不在線：本機算在線，別台看帳號回報', () => {
  assert.equal(device('S').asnOnline, true)
  assert.equal(device('W').asnOnline, true)
  assert.equal(device('W', { reports: {} }).asnOnline, false)
})
