import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { webcrypto } from 'node:crypto'
import { AsnDeviceList, AsnListRow } from '../../ui/parts/device-list.mjs'
import { AsnWebIdle } from '../../ui/parts/web-idle.mjs'
import { AsnWebSessions } from '../../ui/parts/web-sessions.mjs'
import { WEB_IDLE_TEXT } from '../../ui/lib/device/web-idle-text.mjs'
import { WEB_SESSIONS_TEXT } from '../../ui/lib/device/web-sessions.mjs'
import { SettingsPanel } from '../../ui/lib/settings/settings-panel.mjs'
import { host as realHost, setHost, makeHost } from '../../ui/lib/core/host.mjs'
import { mountComponent, assertNoEl } from '../helpers/render.mjs'

globalThis.crypto ??= webcrypto

const read = rel => fs.readFileSync(new URL(rel, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const settle = async m => { for (let i = 0; i < 6; i++) { await new Promise(r => setTimeout(r, 0)); await m.nextTick() } }
const READ_ERROR = '暫時讀不到這台認得的電腦，請重試。'
const removedItems = [{ key: 'A', label: '舊筆電', firstSeen: '11-02', kind: 'restore', peer: null }, { key: 'B', label: '測試機', firstSeen: '10-14', kind: 'forget', peer: { id: 'B' } }]
const listProps = (layout, extra = {}) => ({ layout, devs: [], removed: { count: removedItems.length, items: removedItems }, ...extra })
const idleApi = (value = 240) => ({ getWebIdle: async () => value, setWebIdle: async m => m })
const sessionsApi = () => ({ list: async () => ({ sessions: [] }), logout: async () => ({ ok: true, count: 1 }), logoutAll: async () => ({ ok: true, count: 0 }) })

for (const layout of ['split', 'stack']) {
  const prefix = layout === 'split' ? 'dv' : 'm-dv'

  test(`#6099 已移除的設備（${layout}）：讀不到時錯誤與重試在摺疊列裡同一行，不獨立一段`, async () => {
    const m = mountComponent(AsnDeviceList, listProps(layout, { readError: READ_ERROR }))
    try {
      await settle(m)
      const fold = m.find(`details.${prefix}-removed`)
      assert.ok(fold, '有摺疊列')
      assert.equal(fold.hasAttribute('open'), true, '讀不到時展開，看得到原因')
      const row = fold.querySelector('.dv-removed-err')
      assert.ok(row, '錯誤那一行在摺疊列裡面')
      assert.equal(row.querySelector('.asn-status').textContent.includes(READ_ERROR), true)
      assert.equal(row.querySelectorAll('button').length, 1, '重試鈕和錯誤字在同一行')
      assert.equal(m.findAll('.asn-status').length, 1, '整個元件只有這一處錯誤，沒有另外獨立一段')
      await m.trigger(row.querySelector('button'), 'click')
      assert.equal(m.emitted('retry').length, 1)
    } finally { m.unmount() }
  })

  test(`#6099 已移除的設備（${layout}）：沒有讀取錯誤就沒有錯誤那一行；沒有任何已移除的設備也沒有錯誤時整塊不畫`, async () => {
    const ok = mountComponent(AsnDeviceList, listProps(layout))
    try {
      await settle(ok)
      assertNoEl(ok, '.dv-removed-err')
      assert.equal(ok.find(`details.${prefix}-removed`).hasAttribute('open'), false)
      assert.equal(ok.find(`details.${prefix}-removed summary`).textContent.trim(), '已移除的設備（2）')
    } finally { ok.unmount() }
    const none = mountComponent(AsnDeviceList, { layout, devs: [], removed: { count: 0, items: [] } })
    try {
      await settle(none)
      assertNoEl(none, `details.${prefix}-removed`)
    } finally { none.unmount() }
  })

  test(`#6099 已移除的設備（${layout}）：只有讀取錯誤、沒有已移除的設備時，摺疊列標題不寫數字`, async () => {
    const m = mountComponent(AsnDeviceList, { layout, devs: [], removed: { count: 0, items: [] }, readError: READ_ERROR })
    try {
      await settle(m)
      assert.equal(m.find(`details.${prefix}-removed summary`).textContent.trim(), '已移除的設備')
      assert.ok(m.find('.dv-removed-err'))
    } finally { m.unmount() }
  })

  test(`#6099 網頁自動登出（${layout}）：一個框內一列，左標題右下拉，說明小字放在列下`, async () => {
    const m = mountComponent(AsnWebIdle, { api: idleApi(240), editable: true, layout })
    try {
      await settle(m)
      const list = m.find(`ul.${prefix}-list`)
      assert.ok(list, '放在設備列表同款的框裡')
      const rows = m.findAll(`ul.${prefix}-list > li`)
      assert.equal(rows.length, 1)
      const title = rows[0].querySelector('.wi-title')
      const select = rows[0].querySelector('select')
      assert.equal(title.textContent.trim(), WEB_IDLE_TEXT.title)
      assert.ok(select, '下拉在同一列')
      assert.equal(title.compareDocumentPosition(select) & 4, 4, '標題在左、下拉在右')
      assert.equal(select.disabled, false)
      const note = m.find('.wi-note')
      assert.equal(list.compareDocumentPosition(note) & 4, 4, '說明在列下面')
      assert.equal(note.textContent.trim(), WEB_IDLE_TEXT.note)
    } finally { m.unmount() }
  })

  test(`#6099 網頁自動登出（${layout}）：網頁版不能改時不畫下拉，右邊只寫目前的時間，說明第一句請在手機或電腦改`, async () => {
    const m = mountComponent(AsnWebIdle, { api: idleApi(240), editable: false, layout })
    try {
      await settle(m)
      assertNoEl(m, 'select')
      assert.equal(m.find('.wi-value').textContent.trim(), WEB_IDLE_TEXT.options[240])
      assert.equal(m.find('.wi-note').textContent.trim().startsWith(WEB_IDLE_TEXT.webOnly), true)
    } finally { m.unmount() }
  })
}

test('#6099 網頁登入：標題與「重新整理」「全部登出」同一行，沒有那段說明，自動登出放在這一行與瀏覽器列表之間', async () => {
  const before = realHost
  const fake = { core: { invoke: async cmd => (cmd === 'auth_web_idle_get' ? 240 : cmd === 'relay_device_web_sessions' ? { sessions: [{ node: 'w_other002', browser: 'Safari（iPhone）', last_seen_at: '2026-12-21T09:00:00Z', signed_out_at: null, current: false }] } : {}) } }
  setHost(makeHost(fake))
  const m = mountComponent(SettingsPanel, { st: { devices: [] }, meAv: '', catKey: 'devices' })
  try {
    await settle(m)
    const head = m.find('.ws-box > .dv-sechead')
    assert.ok(head, '有標題那一行')
    assert.equal(head.querySelector('.ws-title').textContent.trim(), WEB_SESSIONS_TEXT.title)
    assert.deepEqual([...head.querySelectorAll('button')].map(b => b.textContent.trim()), [WEB_SESSIONS_TEXT.refresh, WEB_SESSIONS_TEXT.logoutAll], '兩個按鈕和標題同一行')
    assertNoEl(m, '.ws-intro')
    assert.equal(m.find('.ws-box').textContent.includes('用瀏覽器登入 ASN 的記錄'), false)
    const kids = [...m.find('.ws-box').children].map(e => e.className.split(' ')[0])
    assert.deepEqual(kids.slice(0, 2), ['dv-sechead', 'wi-box'])
    assert.equal(kids.indexOf('dv-list') > kids.indexOf('wi-box'), true, '自動登出在瀏覽器列表上面')
    assert.equal(m.findAll('.ws-box .wi-box').length, 1)
  } finally { m.unmount(); setHost(before) }
})

test('#6099 網頁登入的列框：瀏覽器列表與自動登出那一列都用設備列表同款的框與列', async () => {
  const m = mountComponent(AsnWebSessions, { api: sessionsApi() })
  try {
    await settle(m)
    assertNoEl(m, '.ws-intro')
    assert.equal(m.find('.ws-title').className.includes('dv-sectitle'), true)
  } finally { m.unmount() }
  const row = mountComponent(AsnListRow, { layout: 'split' }, { slots: { default: () => '左', action: () => '右' } })
  try {
    assert.equal(row.find('li.dv-row.dv-plain .dv-name').textContent, '左')
  } finally { row.unmount() }
})

test('#6099 同一頁只有一種標題樣式：網頁登入、自動登出與已移除的設備摺疊列標題共用同一條規則', () => {
  const css = read('../../ui/parts/style-settings.css')
  const rules = css.split('\n').filter(line => /\.dv-sectitle/.test(line) && /font-size/.test(line))
  assert.equal(rules.length, 1, '字級字重只寫一處')
  assert.match(rules[0], /\.dv-removed summary/)
  assert.match(rules[0], /\.m-dv-removed summary/)
  assert.match(rules[0], /font-size:var\(--fs-3\)/)
  assert.match(rules[0], /font-weight:700/)
})

test('#6099 設定頁樣板：已移除設備的讀取錯誤交給設備列表畫在摺疊列裡，不再單獨放一個狀態', () => {
  const panel = read('../../ui/lib/settings/settings-panel.mjs')
  assert.match(panel, /:read-error="knownReadError"/)
  assert.match(panel, /@retry="retryKnown"/)
  assert.doesNotMatch(panel, /<asn-status v-if="knownReadError"/)
})
