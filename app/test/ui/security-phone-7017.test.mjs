import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { mountComponent } from '../helpers/render.mjs'
import { SecurityAccountPanel } from '../../ui/lib/settings/security-account-panel.mjs'
import { ACCOUNT_SECURITY_TEXT, PHOTO_LOCATION_KEY } from '../../ui/lib/settings/account-security.mjs'
import { SCREEN_READING_ROW, SECURITY_PHONE_SECTIONS, SECURITY_SCOPE_TEXT, SECURITY_TEXT } from '../../ui/lib/settings/security.mjs'

const START = JSON.parse(fs.readFileSync(new URL('../../../supabase/functions/_shared/account_security_start.json', import.meta.url), 'utf8'))
const ROWS = SECURITY_PHONE_SECTIONS.flatMap(sec => sec.rows)
const settle = async m => { for (let i = 0; i < 6; i++) { await new Promise(r => setTimeout(r, 0)); await m.nextTick() } }
const toggles = m => m.findAll('button.asn-toggle[role=switch]')
const toggleOf = (m, label) => toggles(m).find(e => e.getAttribute('aria-label') === label)
const checked = (m, label) => toggleOf(m, label).getAttribute('aria-checked')
const off = (m, label) => toggleOf(m, label).disabled === true

function accountStore(initial, { failKey = '' } = {}) {
  const store = { ...initial }
  const sent = []
  const api = {
    status: async () => ({ signed_in: true }),
    getAccountSecurity: async () => ({ ...store }),
    setAccountSecurity: async (key, on) => {
      sent.push([key, on])
      if (key === failKey) throw new Error('連不上')
      store[key] = on
      return { ...store }
    },
  }
  return { api, sent, store }
}

const phone = (api, over = {}) => mountComponent(SecurityAccountPanel, { api, editable: true, phoneRows: true, ...over })

test('#7017 手機五項的鍵跟後台起始值檔一致，一項不少、不多；字在手機上說「你的電腦」，不說「這台」', () => {
  assert.deepEqual(ROWS.map(r => r.key).sort(), Object.keys(START).filter(k => k !== PHOTO_LOCATION_KEY && k !== SCREEN_READING_ROW.key).sort())
  for (const r of ROWS) {
    assert.ok(!r.label.includes('這台') && !r.help.includes('這台'), r.key)
    assert.ok(r.help.length > 0, r.key)
  }
  assert.deepEqual(SECURITY_PHONE_SECTIONS.map(s => s.head), [SECURITY_TEXT.launchHead, SECURITY_TEXT.viewHead, SECURITY_TEXT.switchHead], '段落順序跟電腦一樣')
  assert.ok(ROWS.find(r => r.key === 'remote_launch').help.endsWith('從這支手機關掉後，這支手機也不能再替電腦開新夥伴；要用時在這裡打開。'), '關掉會連自己也關在外面，要講清楚')
  assert.ok(ROWS.find(r => r.key === 'mobile_view').help.includes('這支手機也一樣'))
})

test('#7017 手機改一項，走同一個帳號設定動作，另一台（電腦）打開讀到同一個值；五項各改一次、鍵名沒錯', async () => {
  const shared = accountStore({ ...START })
  for (const r of ROWS) {
    const before = shared.store[r.key]
    const m = phone(shared.api)
    try {
      await settle(m)
      assert.equal(checked(m, r.label), String(before), r.key)
      await m.trigger(toggleOf(m, r.label), 'click')
      await settle(m)
      assert.deepEqual(shared.sent.at(-1), [r.key, !before], r.key)
      assert.equal(checked(m, r.label), String(!before), r.key)
    } finally { m.unmount() }
    const pc = mountComponent(SecurityAccountPanel, { api: shared.api, editable: true, phoneRows: true })
    try {
      await settle(pc)
      assert.equal(checked(pc, r.label), String(!before), `另一台讀到同一個值：${r.key}`)
    } finally { pc.unmount() }
  }
  assert.equal(shared.sent.length, ROWS.length)
})

test('#7017 讀不到帳號設定：五項都不能按、寫暫時讀不到；按了不送', async () => {
  const sent = []
  const m = phone({ status: async () => ({ signed_in: true }), getAccountSecurity: async () => null, setAccountSecurity: async (...a) => { sent.push(a) } })
  try {
    await settle(m)
    for (const r of ROWS) {
      assert.ok(off(m, r.label), r.key)
      await m.trigger(toggleOf(m, r.label), 'click')
    }
    assert.deepEqual(sent, [])
    assert.equal(m.findAll('.asn-status').filter(e => e.textContent.includes(ACCOUNT_SECURITY_TEXT.unread)).length, 1, '只寫一次，不每列都寫')
  } finally { m.unmount() }
})

test('#7017 沒存成：開關回原本的值，原因只寫在那一列底下', async () => {
  const s = accountStore({ ...START }, { failKey: 'perm_phone' })
  const m = phone(s.api)
  try {
    await settle(m)
    const r = ROWS.find(x => x.key === 'perm_phone')
    await m.trigger(toggleOf(m, r.label), 'click')
    await settle(m)
    assert.equal(checked(m, r.label), String(START.perm_phone), '回到原本的值')
    const fails = m.findAll('.asn-status')
    assert.equal(fails.length, 1)
    assert.ok(fails[0].closest('.asn-set-row, .asn-setting-row, li, div').textContent.includes(r.label), '原因寫在改的那一列')
  } finally { m.unmount() }
})

test('#7017 存的時候五項一起暫時不能按，存完才放開', async () => {
  let release
  const store = { ...START }
  const api = { status: async () => ({ signed_in: true }), getAccountSecurity: async () => ({ ...store }), setAccountSecurity: (key, on) => new Promise(r => { release = () => { store[key] = on; r({ ...store }) } }) }
  const m = phone(api)
  try {
    await settle(m)
    await m.trigger(toggleOf(m, ROWS[0].label), 'click')
    await settle(m)
    for (const r of ROWS) assert.ok(off(m, r.label), `存的時候 ${r.key} 不能按`)
    release(); await settle(m)
    for (const r of ROWS) assert.ok(!off(m, r.label), `存完 ${r.key} 放開`)
  } finally { m.unmount() }
})

test('#7017 只有手機才列五項；網頁（不能改）與電腦（五項在這台那幾段）不在這塊重複列', async () => {
  const s = accountStore({ ...START })
  for (const props of [{ editable: false, phoneRows: false }, { editable: true, phoneRows: false }]) {
    const m = mountComponent(SecurityAccountPanel, { api: s.api, ...props })
    try {
      await settle(m)
      assert.deepEqual(toggles(m).map(e => e.getAttribute('aria-label')), [SECURITY_TEXT.photoLocation, SECURITY_TEXT.screenReading])
      assert.ok(!m.container.textContent.includes(SECURITY_TEXT.phoneSync))
    } finally { m.unmount() }
  }
  const p = phone(s.api)
  try {
    await settle(p)
    assert.ok(p.container.textContent.includes(SECURITY_TEXT.phoneSync), '手機寫電腦約一分鐘後跟上')
    const asides = p.findAll('.asn-sec-aside').map(e => e.textContent)
    assert.ok(asides.length >= 4 && asides.every(a => a === SECURITY_SCOPE_TEXT.account), '每段都標全帳號')
  } finally { p.unmount() }
})
