import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { REREAD_MS, createDeepseekBalance, failText, balanceStale, normalizeDeepseek } from '../../ui/lib/account/deepseek-balance.mjs'
import { QUOTA_TEXT } from '../../ui/lib/account/quota-readers.mjs'
import { t } from '../../ui/lib/i18n/t.mjs'
import { SettingsPanel } from '../../ui/lib/settings/settings-panel.mjs'
import { withIdentity } from '../helpers/with-identity.mjs'
import { assertNoEl, mountComponent } from '../helpers/render.mjs'
import { injectSource, tableFor } from '../smoke/smoke-inject.mjs'
import quotaMove from '../smoke/probes/quotaMove.mjs'
import { formatCheckTime } from '../../ui/lib/update/update.mjs'

const KEY = 'sk-test-not-a-real-key'
const READ_AT = '2026-12-27T05:00:00Z'
const CNY = { currency: 'CNY', left: '110.00' }
const USD = { currency: 'USD', left: '0.50' }
const reply = (o = {}) => ({ supported: true, has_key: true, failure: null, balance: { usable: true, amounts: [CNY, USD], read_at: READ_AT }, ...o })
const EMPTY = reply({ has_key: false, balance: null })

const make = answers => {
  const calls = [], logs = []
  const invoke = async (cmd, args) => {
    calls.push(args === undefined ? [cmd] : [cmd, args])
    const a = answers[cmd]
    if (a instanceof Error || typeof a === 'string') throw a
    return a
  }
  return { ui: createDeepseekBalance({ invoke, log: (...a) => logs.push(a) }), calls, logs }
}

test('#1918 DeepSeek 餘額：形狀不完整就整份不顯示，不補零、不挑看得懂的那幾筆', () => {
  assert.deepEqual(normalizeDeepseek(reply()).balance, { usable: true, amounts: [CNY, USD], readAt: Date.parse(READ_AT) })
  for (const balance of [null, {}, { usable: true, amounts: [], read_at: READ_AT }, { usable: true, amounts: [CNY, { currency: 'USD' }], read_at: READ_AT }, { amounts: [CNY], read_at: READ_AT }, { usable: true, amounts: [CNY], read_at: '' }]) {
    assert.equal(normalizeDeepseek(reply({ balance })).balance, null, JSON.stringify(balance))
  }
  assert.equal(normalizeDeepseek(reply({ has_key: false })).balance, null, '沒有金鑰就沒有餘額')
})

test('#1918 DeepSeek 餘額：金鑰交出去後不留在狀態、訊息與記錄；失敗講得出原因', async () => {
  const ok = make({ deepseek_key_save: reply() })
  assert.equal(await ok.ui.saveKey(` ${KEY} `), true)
  assert.deepEqual(ok.calls, [['deepseek_key_save', { key: KEY }]])
  assert.equal(ok.ui.state.note, t('deepseek.saved'))
  assert.ok(!JSON.stringify([ok.ui.state, ok.logs]).includes(KEY))
  for (const code of ['bad_key', 'rejected', 'offline', 'unreadable', 'not_saved']) {
    const bad = make({ deepseek_key_save: code })
    assert.equal(await bad.ui.saveKey(KEY), false)
    assert.deepEqual([bad.ui.state.note, bad.ui.state.noteFail, bad.ui.state.busy], [failText(code), true, false])
    assert.ok(!JSON.stringify([bad.ui.state, bad.logs]).includes(KEY))
  }
  assert.equal(new Set(['bad_key', 'rejected', 'offline', 'unreadable', 'not_saved'].map(failText)).size, 5, '五種原因各有各的話')
  const odd = make({ deepseek_key_save: new Error('command not found') })
  await odd.ui.saveKey(KEY)
  assert.equal(odd.ui.state.note, t('deepseek.fail_unreadable'), '不認得的原因講白話，原文進記錄')
  assert.ok(JSON.stringify(odd.logs).includes('command not found'))
  const none = make({})
  assert.equal(await none.ui.saveKey('  '), false)
  assert.deepEqual(none.calls, [])
  assert.deepEqual([none.ui.state.note, none.ui.state.noteFail], [t('deepseek.fail_bad_key'), true], '空的也要說一聲')
  const unread = make({ deepseek_balance_get: new Error('vault locked') })
  await unread.ui.load()
  assert.ok(JSON.stringify(unread.logs).includes('vault locked'))
})

test('#1918 DeepSeek 餘額：移除要按兩次', async () => {
  const { ui, calls } = make({ deepseek_key_remove: EMPTY })
  Object.assign(ui.state, normalizeDeepseek(reply()))
  assert.equal(await ui.removeKey(), false)
  assert.deepEqual([calls.length, ui.state.confirm], [0, true])
  assert.equal(await ui.removeKey(), true)
  assert.deepEqual([calls, ui.state.hasKey, ui.state.balance, ui.state.confirm], [[['deepseek_key_remove']], false, null, false])
  assert.deepEqual([ui.state.note, ui.state.noteFail], [t('deepseek.removed'), false])
  const kept = make({ deepseek_key_remove: reply({ balance: null }) }).ui
  Object.assign(kept.state, normalizeDeepseek(reply()), { confirm: true })
  await kept.removeKey()
  assert.deepEqual([kept.state.hasKey, kept.state.note, kept.state.noteFail], [true, t('deepseek.fail_not_removed'), true], '金鑰還在就不能寫已移除')
})

test('#1918 DeepSeek 餘額：打開設定頁才讀；十分鐘內讀過的不重讀', () => {
  const st = normalizeDeepseek(reply())
  const at = st.balance.readAt
  assert.equal(balanceStale(st, at + REREAD_MS - 1), false)
  assert.equal(balanceStale(st, at + REREAD_MS), true)
  assert.equal(balanceStale({ ...st, balance: null }, at), true)
  assert.equal(balanceStale({ ...st, busy: true }, at + REREAD_MS), false)
  assert.equal(balanceStale(normalizeDeepseek(EMPTY), at), false)
})

const pc = withIdentity({ key: 'H', label: '家用機', self: true, kind: '電腦', online: true, onlineText: '在線', hidden: false, removed: false, reportedText: '', empty: '', vendors: [] })
const READERS = { grok: false, grokInstalled: true, agy: false, busy: false, msg: '', confirm: '', code: null, extra: false, extraRefresh: false, extraDirs: [], minimax: [], minimaxSupported: true, status: { grok: '', agy: '' }, copied: false }
const ACCT = { list: [], current: null, codexLine: '', busy: false, confirmDel: '', msg: '', allowSwitch: true, remote: { node: '', devices: [], list: [], loading: false, busy: false, msg: '' } }
const KNOWN = { ownFp: '', qr: null, busy: false, peers: [], error: '', renameError: '' }
const page = (raw, over = {}) => {
  let st
  const m = mountComponent(SettingsPanel, Vue => ({ st: st = Vue.reactive({ devices: [pc], accounts: ACCT, known: KNOWN, quotaReaders: { ...READERS, deepseek: { ...normalizeDeepseek(raw), busy: false, note: '', noteFail: false, confirm: false, ...over } } }), meAv: '', catKey: 'devices', dev: 'H' }))
  return Object.assign(m, { deepseek: st.quotaReaders.deepseek })
}
const shown = async (raw, over, look) => {
  const m = page(raw, over)
  try { for (let i = 0; i < 4; i++) { await new Promise(r => setTimeout(r, 0)); await m.nextTick() } await look(m, m.find('li[data-reader="deepseek"]')) } finally { m.unmount() }
}

test('#1918 DeepSeek 餘額（設定頁）：幾種幣別各寫各的，不加總；用完寫要先加值', async () => {
  await shown(reply(), {}, (m, row) => {
    assert.equal(row.querySelector('[data-balance]').textContent, t('deepseek.left', { amounts: '110.00 CNY · 0.50 USD' }))
    assert.ok(!row.textContent.includes(t('deepseek.used_up')))
    assert.ok(row.textContent.includes(t('deepseek.read_at', { time: formatCheckTime(Date.parse(READ_AT)) })), row.textContent)
    assert.ok(!row.querySelector('input') && !m.findByText(t('deepseek.key_open')), '有金鑰就不放加金鑰的地方')
  })
  await shown(reply({ balance: { usable: false, amounts: [{ currency: 'CNY', left: '0.03' }], read_at: READ_AT } }), {}, (m, row) => {
    assert.ok(row.querySelector('.asn-status.k-warn').textContent.includes(t('deepseek.used_up')))
  })
})

test('#1918 DeepSeek 餘額（設定頁）：讀不到寫原因與重新讀取，不留舊數字', async () => {
  await shown(reply({ balance: null, failure: 'rejected' }), {}, async (m, row) => {
    assert.ok(row.querySelector('.asn-status.k-fail').textContent.includes(t('deepseek.fail_rejected')))
    assert.ok(!row.querySelector('[data-balance]'))
    const reads = () => m.emitted('act').map(a => a[0]).filter(k => k.startsWith('deepseek'))
    assert.deepEqual(reads(), ['deepseek-balance-read'], '打開就先讀一次')
    await m.trigger(m.findByText(t('deepseek.read_again')), 'click')
    assert.deepEqual(reads(), ['deepseek-balance-read', 'deepseek-balance-read'])
  })
})

test('#1918 DeepSeek 餘額（設定頁）：按了才展開金鑰欄、存好才清空收起，沒存成留著可以再送；不支援的電腦只寫原因、不放鈕', async () => {
  await shown(EMPTY, {}, async (m, row) => {
    assert.ok(!row.querySelector('form'))
    await m.trigger(m.findByText(t('deepseek.key_open')), 'click'); await m.nextTick()
    const input = row.querySelector('form input')
    assert.deepEqual([input.type, input.getAttribute('autocomplete')], ['password', 'off'])
    await m.trigger(input, 'input', { value: KEY })
    await m.trigger(row.querySelector('form'), 'submit'); await m.nextTick()
    assert.deepEqual(m.emitted('act').at(-1), ['deepseek-key-save', KEY])
    assert.equal(row.querySelector('form input').value, KEY, '沒存成不用重貼')
    Object.assign(m.deepseek, normalizeDeepseek(reply())); await m.nextTick()
    assert.ok(!row.querySelector('form'))
    Object.assign(m.deepseek, normalizeDeepseek(EMPTY)); await m.nextTick()
    await m.trigger(m.findByText(t('deepseek.key_open')), 'click'); await m.nextTick()
    assert.equal(row.querySelector('form input').value, '', '存好的金鑰不留在輸入欄')
  })
  await shown({ supported: false, has_key: false, balance: null, failure: null }, {}, (m, row) => {
    assert.ok(row.textContent.includes(QUOTA_TEXT.minimaxUnsupported))
    assert.ok(!row.querySelector('button'))
    assertNoEl(m, 'li[data-reader="deepseek"] input')
  })
})

test('#1918 DeepSeek 餘額（設定頁）：忙的時候鈕都灰，按過一次移除鈕寫確認字，沒成功的話用紅字', async () => {
  const off = row => [...row.querySelectorAll('button')].map(b => b.disabled)
  await shown(reply(), { busy: true }, (m, row) => assert.deepEqual(off(row), [true, true]))
  await shown(reply(), {}, (m, row) => {
    assert.deepEqual(off(row), [false, false])
    assert.ok(row.textContent.includes(t('deepseek.key_remove')))
  })
  await shown(reply(), { confirm: true }, (m, row) => assert.ok(row.textContent.includes(t('deepseek.key_remove_confirm'))))
  await shown(EMPTY, {}, async (m, row) => {
    await m.trigger(m.findByText(t('deepseek.key_open')), 'click'); await m.nextTick()
    assert.deepEqual(off(row), [false])
    m.deepseek.busy = true; await m.nextTick()
    assert.deepEqual(off(row), [true])
  })
  for (const [noteFail, kind] of [[true, 'k-fail'], [false, 'k-ok']]) {
    await shown(EMPTY, { note: '一句話', noteFail }, (m, row) => assert.ok(row.querySelector(`.asn-status.${kind}`)?.textContent.includes('一句話'), kind))
  }
})

test('#1918 DeepSeek 餘額（整頁）：打開這台的詳情才讀，十分鐘內再打開不重讀，過了十分鐘才再讀一次', () => {
  const scenario = quotaMove.scenarios.find(({ name: scene }) => scene === 'list-quota-device')
  const given = { balance: { usable: true, amounts: [CNY, USD] }, after: [0, 9.9, 0.2], back: '.dv-back' }
  const page = o => {
    const r = spawnSync(process.execPath, [fileURLToPath(new URL('../helpers/deepseek-page.mjs', import.meta.url)), JSON.stringify({ ...given, ...o })], { input: injectSource(tableFor(scenario)), encoding: 'utf8', timeout: 90_000 })
    assert.equal(r.status, 0, r.stderr)
    return JSON.parse(r.stdout)
  }
  const seen = page({})
  assert.equal(seen.beforeOpen, 0, '還沒打開就不讀')
  assert.deepEqual(seen.opens.map(o => o.reads), [1, 1, 2])
  for (const o of seen.opens) assert.ok(o.text.includes('110.00 CNY · 0.50 USD'), o.text)
  assert.deepEqual(page({ phone: true }).asked, [], '手機開同一頁不問')
})
