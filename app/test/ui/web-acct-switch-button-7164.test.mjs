import { test } from 'node:test'
import assert from 'node:assert/strict'
import { webcrypto } from 'node:crypto'
import { AsnAccountSwitch } from '../../ui/parts/account-card.mjs'
import { createAccountsUi } from '../../ui/lib/account/claude-accounts.mjs'
import { DEVICE_ROW_TEXT } from '../../ui/lib/account/account-roster.mjs'
import { SWITCH_CANCEL_TEXT } from '../../ui/lib/account/switch-result.mjs'
import { setHost } from '../../ui/lib/core/host.mjs'
import { PHONE_ACCOUNT_CMDS, invoke, makeAccountsApi, mobileAccountApi } from '../../ui/lib/core/tauri.mjs'
import { buildDeviceTree } from '../../ui/lib/device/device-tree.mjs'
import { acctRowRun } from '../../ui/lib/mobile/mobile-acct.mjs'
import { SettingsPanel } from '../../ui/lib/settings/settings-panel.mjs'
import { createBackend } from '../../ui/lib/web/web-backend.mjs'
import { createWebHost } from '../../ui/lib/web/web-host.mjs'
import { createWebSession } from '../../ui/lib/web/web-session.mjs'
import { capsAndroid } from '../../ui/shells/caps-android.mjs'
import { capsDesktop } from '../../ui/shells/caps-desktop.mjs'
import { capsWeb } from '../../ui/shells/caps-web.mjs'
import { mountComponent } from '../helpers/render.mjs'
import { waitFor } from '../helpers/wait-for.mjs'
import { fid } from '../smoke/smoke-codes.mjs'

globalThis.crypto ??= webcrypto
const BASE = 'https://relay.example.test', SW_ID = '11111111-1111-4111-8111-111111111111'
const memory = () => { const m = new Map(); return { getItem: k => m.get(k) ?? null, setItem: (k, v) => { m.set(k, String(v)) }, removeItem: k => { m.delete(k) } } }

async function authPage({ caps = capsWeb, layout = 'split', emails = ['work@example.com', 'home@example.com'], asnOnline = true, status = 'ok' } = {}) {
  const server = { using: emails[0], sent: [], status }
  const answer = {
    acct_list: () => ({ accounts: emails.map(email => ({ vendor: 'claude', email, plan: 'max', current: email === server.using })), reported_at: new Date().toISOString(), asn_online: asnOnline }),
    acct_switch: body => { server.sent.push(body); return { id: SW_ID } },
    acct_switch_status: () => {
      if (server.status === 'ok') server.using = server.sent.at(-1).email
      return { switches: [{ id: SW_ID, node: 'W', email: server.sent.at(-1).email, status: server.status }] }
    },
    acct_switch_cancel: () => { server.status = 'cancelled'; return { ok: true, cancelled: true } },
  }
  const fetchFn = async (url, init = {}) => {
    const json = answer[new URL(url).searchParams.get('action')]?.(JSON.parse(init.body ?? '{}')) ?? {}
    return { ok: true, status: 200, headers: { get: () => 'application/json' }, json: async () => json, text: async () => JSON.stringify(json) }
  }
  const session = createWebSession({ storage: memory() })
  session.setToken('header.payload.signature')
  setHost(createWebHost({ storage: memory(), backend: createBackend({ base: BASE, session, fetchFn, log: () => {} }), base: BASE, fetchFn }))
  let acc
  const Page = {
    components: { SettingsPanel },
    setup() {
      const { computed, reactive } = globalThis.Vue
      acc = createAccountsUi({ invoke, reactive, api: makeAccountsApi(invoke, PHONE_ACCOUNT_CMDS), switchVendors: ['claude'], remoteRun: acctRowRun(mobileAccountApi), local: false, rosterOn: false, sleep: () => new Promise(r => setTimeout(r, 1)), log: () => {} })
      const devices = computed(() => buildDeviceTree({ friends: [{ id: fid('W', '小武'), node: 'W', agent: '小武', nick: '小武', status: 'online', online: true }], nodeOrder: ['W'], selfNode: 'web', reports: acc.state.reports, nodeNames: { W: '工作機' } }))
      const st = computed(() => ({ devices: devices.value, accounts: { ...acc.state, rowSwitch: { ...acc.state.rowSwitch } }, voice: { cfg: {} } }))
      const usingNow = email => devices.value.find(d => d.key === 'W')?.vendors.find(v => v.key === 'claude')?.accounts.find(a => a.email === email)?.current === true
      const act = (op, v) => { if (op === 'row-switch') void acc.switchRow({ ...v, synced: () => usingNow(v.email) }) }
      return { st, act, caps, layout }
    },
    template: '<settings-panel :st="st" cat-key="devices" dev="W" me-av="" :caps="caps" :layout="layout" @act="act"></settings-panel>',
  }
  const m = mountComponent(Page)
  await acc.loadReports(['W'])
  await m.nextTick()
  await m.trigger(await waitFor(() => m.find('.dv-auth-tab'), { what: '授權分頁' }), 'click')
  await waitFor(() => m.findAll('.dv-acct').length === emails.length, { what: '帳號列' })
  const row = email => m.find(`.dv-acct[data-email="${email}"]`)
  return { m, server, row, button: email => row(email).querySelector('.dv-devbtn') }
}

test('#7164 網頁版授權頁：按「切換」就換過去，結果寫在那一列，寬窄都一樣', async () => {
  for (const layout of ['split', 'stack']) {
    const { m, server, row, button } = await authPage({ layout })
    try {
      assert.ok(!button('work@example.com'), '使用中的那一列不用按')
      assert.equal(button('home@example.com').textContent.trim(), DEVICE_ROW_TEXT.switch)
      await m.trigger(button('home@example.com'), 'click')
      await waitFor(() => /已切換/.test(row('home@example.com').textContent), { what: '寫已切換' })
      assert.deepEqual(server.sent.map(({ client_id, ...rest }) => rest), [{ node: 'W', vendor: 'claude', email: 'home@example.com' }])
      assert.match(row('home@example.com').textContent, /使用中/)
      assert.equal(button('work@example.com').textContent.trim(), DEVICE_ROW_TEXT.switch)
    } finally { m.unmount() }
  }
})

test('#7164 那台不允許時說原因；還沒取走時可以取消切換', async () => {
  const no = await authPage({ status: 'denied' })
  try {
    await no.m.trigger(no.button('home@example.com'), 'click')
    await waitFor(() => /沒有切換成功/.test(no.row('home@example.com').textContent), { what: '寫沒有切換成功' })
    assert.match(no.row('work@example.com').textContent, /使用中/)
  } finally { no.m.unmount() }
  const slow = await authPage({ status: 'pending' })
  try {
    await slow.m.trigger(slow.button('home@example.com'), 'click')
    assert.equal(slow.button('home@example.com').disabled, true)
    const cancel = await waitFor(() => slow.row('home@example.com').querySelector('.dv-devcancel'), { what: '取消切換鈕' })
    await slow.m.trigger(cancel, 'click')
    await waitFor(() => slow.row('home@example.com').textContent.includes(SWITCH_CANCEL_TEXT.done), { what: '寫已取消' })
  } finally { slow.m.unmount() }
})

test('#7164 那台的 ASN 沒開：不給按，寫「離線中」', async () => {
  const { m, button } = await authPage({ asnOnline: false })
  try {
    assert.equal(button('home@example.com').disabled, true)
    assert.equal(button('home@example.com').textContent.trim(), DEVICE_ROW_TEXT.offline)
  } finally { m.unmount() }
})

test('#7164 電腦、手機的授權頁沒有多出切換鈕，照舊在帳號頁切換', async () => {
  for (const caps of [capsDesktop, capsAndroid]) {
    const { m } = await authPage({ caps })
    try { assert.equal(m.findAll('.dv-acct .dv-devbtn').length, 0) } finally { m.unmount() }
  }
})

test('#7164 手機不能切換的那一列：按鈕留著但不能按，下面寫原因；使用中的列沒有鈕', () => {
  const show = row => mountComponent({ components: { AsnAccountSwitch }, setup: () => ({ row }), template: '<div><asn-account-switch :row="row"></asn-account-switch></div>' })
  const no = show({ state: 'blocked', look: 'blocked', reason: '這台要更新 ASN 才能切換' })
  try {
    assert.equal(no.find('.dv-devbtn').disabled, true)
    assert.equal(no.find('.dv-devbtn').textContent.trim(), DEVICE_ROW_TEXT.blocked)
    assert.match(no.find('small').textContent, /這台要更新 ASN/)
  } finally { no.unmount() }
  const using = show({ state: 'current', look: 'current', reason: '' })
  try { assert.equal(using.findAll('.dv-devbtn').length, 0) } finally { using.unmount() }
})
