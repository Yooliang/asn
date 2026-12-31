import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mountComponent } from '../helpers/render.mjs'

globalThis.__TAURI__ = {
  core: {
    invoke: async cmd => {
      if (cmd === 'auth_status') return { signed_in: true, email: 'a@example.com' }
      if (cmd === 'auth_other_account_auto_get') return true
      return null
    },
  },
}
const { SettingsPanel } = await import('../../ui/lib/settings/settings-panel.mjs')
const { SECURITY_KEY, SECURITY_TEXT } = await import('../../ui/lib/settings/security.mjs')
const { AsnDeviceDesk } = await import('../../ui/parts/device-desk.mjs')
const { TEXT: KNOWN } = await import('../../ui/lib/device/known-peers.mjs')

const settle = async m => { for (let i = 0; i < 6; i++) { await new Promise(r => setTimeout(r, 0)); await m.nextTick() } }
const times = (m, said) => m.container.textContent.split(said).length - 1

const phone = (key, label) => ({ key, label, phone: true, self: false, hidden: false, removed: false })
const RED = phone('P1', '紅米手機'), OPPO = phone('P2', 'Oppo 手機')
const peer = (node, loginOk) => ({ node, fingerprint: 'ab', loginOk })
const stOf = (devices, peers) => ({
  devices: [{ key: 'ME', label: '這台', self: true, phone: false }, ...devices], myAccounts: null,
  bridge: { remoteLaunch: true, mobileView: true, permPhone: false, autoResume: true, busy: false, error: '' },
  accounts: { list: [], current: null, busy: false, msg: '', allowSwitch: true },
  known: { peers, busy: false },
  closeTo: 'tray', trayOk: true, autostart: { supported: false }, guard: null,
  launch: { tools: [], checking: false, maxPerHour: 6, claudeRemoteControl: false, cwdList: ['C:\\work'], cwdSuggest: [], cwdMsg: '', msg: '' },
})
const security = st => mountComponent(SettingsPanel, { st, catKey: SECURITY_KEY, meAv: '' })

const openEveryHelp = async m => {
  for (const b of m.findAll('button.asn-help')) await m.trigger(b, 'click')
  await settle(m)
}

test('#8360 安全性頁「手機替這台登入」：兩支手機、一支開著，點開所有「？」，那一句只出現一次', async () => {
  const m = security(stOf([RED, OPPO], [peer('P1', false), peer('P2', true)]))
  try {
    await settle(m)
    await openEveryHelp(m)
    assert.equal(times(m, KNOWN.loginOkWarn), 1, m.container.textContent)
  } finally { m.unmount() }
})

test('#8360 手機有幾支、開了幾支，那一句都只出現一次；還沒開任何一支時也看得到', async () => {
  for (const peers of [[peer('P1', true), peer('P2', true)], [peer('P1', false), peer('P2', false)]]) {
    const m = security(stOf([RED, OPPO], peers))
    try {
      await settle(m)
      assert.equal(times(m, KNOWN.loginOkWarn), 1, '沒點「？」也在')
      await openEveryHelp(m)
      assert.equal(times(m, KNOWN.loginOkWarn), 1, '點開所有「？」之後還是一次')
    } finally { m.unmount() }
  }
})

test('#8360 一支手機也一樣只有一次；每支手機的開關照舊在、沒有為這句多出「？」', async () => {
  const m = security(stOf([RED], [peer('P1', true)]))
  try {
    await settle(m)
    assert.equal(times(m, KNOWN.loginOkWarn), 1)
    assert.ok(m.findAll('button.asn-toggle[role=switch]').some(e => e.getAttribute('aria-label') === `${KNOWN.loginOk}：${RED.label}`), '手機的開關還在')
    assert.ok(!m.findAll('button.asn-help').some(b => b.getAttribute('aria-label') === `${RED.label}說明`), '手機那一列不再掛「？」')
  } finally { m.unmount() }
})

test('#8360 沒有手機時不出現這一句，只寫還沒有連過的手機', async () => {
  const m = security(stOf([], []))
  try {
    await settle(m)
    await openEveryHelp(m)
    assert.equal(times(m, KNOWN.loginOkWarn), 0)
    assert.ok(m.container.textContent.includes(SECURITY_TEXT.noPhones))
  } finally { m.unmount() }
})

test('#8360 設備詳情頁的「信任」：開著才有那一句、只有一次（那一頁沒有重複，不動）', () => {
  for (const [loginOk, want] of [[true, 1], [false, 0]]) {
    const m = mountComponent(AsnDeviceDesk, { dev: RED, known: { id: 'P1', loginOk }, knownSt: { busy: false } })
    try { assert.equal(times(m, KNOWN.loginOkWarn), want) } finally { m.unmount() }
  }
})
