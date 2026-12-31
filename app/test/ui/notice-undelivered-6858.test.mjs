import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { mountComponent } from '../helpers/render.mjs'
import { host, makeHost, setHost } from '../../ui/lib/core/host.mjs'
import { authApi } from '../../ui/lib/core/tauri.mjs'
import { NoticePrefsPanel } from '../../ui/lib/settings/notice-panel.mjs'
import { NOTICE_API, NOTICE_GROUPS, NOTICE_LEVELS, NOTICE_TEXT, noticeOptions } from '../../ui/lib/settings/notice-prefs.mjs'

const DOC = new URL('../../../docs/通知種類.md', import.meta.url)
const NOT_SENT = /還沒開始寄|尚未啟用|先不能調/
const docStatus = () => {
  const rows = new Map()
  for (const line of fs.readFileSync(DOC, 'utf8').replace(/\r\n/g, '\n').split('\n')) {
    const m = line.match(/^\| `([a-z_]+)` \|/)
    if (!m) continue
    const cells = line.trim().slice(1, -1).split('|').map(c => c.trim())
    rows.set(m[1], cells[4])
  }
  return rows
}
const allRows = () => NOTICE_GROUPS.flatMap(g => g.rows)

test('#6858 守門：訊息表標「使用中」的種類，設定頁那一列不能寫還沒開始寄，三種層級都按得動', () => {
  const status = docStatus()
  const used = allRows().filter(r => status.get(r.topic) === '使用中')
  assert.ok(used.some(r => r.topic === 'inbox_watch'), '表一的 inbox_watch 要是「使用中」')
  for (const r of used) {
    assert.doesNotMatch(`${r.label} ${r.help}`, NOT_SENT, `${r.topic} 已經在寄，設定頁不能寫還沒開始寄`)
    assert.deepEqual(noticeOptions(r, false).map(o => [o.value, o.disabled]), NOTICE_LEVELS.map(l => [l.value, false]), `${r.topic} 三種層級都要按得動`)
  }
  assert.ok(!Object.values(NOTICE_TEXT).some(t => NOT_SENT.test(t)), '共用字裡不能留還沒開始寄')
})

test('#6858 守門會抓到改回舊字或關掉選項', () => {
  const bad = { topic: 'inbox_watch', label: '給設備的信沒送到（還沒開始寄）', help: '' }
  assert.match(`${bad.label} ${bad.help}`, NOT_SENT)
  assert.deepEqual(noticeOptions(bad, true).map(o => o.disabled), [true, true, true])
})

const settle = async m => { for (let i = 0; i < 4; i++) { await new Promise(r => setTimeout(r, 0)); await m.nextTick() } }

test('#6858 「給設備的信沒送到」那一列亮後台的值，按了會存', async () => {
  const calls = [], boot = host
  const items = over => () => allRows().map(r => ({ topic: r.topic, level: over?.[r.topic] ?? 'page' }))
  const handlers = { auth_status: () => ({ signed_in: true }), auth_notice_prefs_get: items({ inbox_watch: 'off' }), auth_notice_prefs_set: items({ inbox_watch: 'push' }) }
  setHost(makeHost({ core: { invoke: async (cmd, args) => { calls.push([cmd, args]); return handlers[cmd] ? handlers[cmd](args) : null } } }))
  const m = mountComponent(NoticePrefsPanel, { layout: 'split' }, { provide: [[NOTICE_API, authApi]] })
  try {
    await settle(m)
    const row = m.find('[data-topic="inbox_watch"]')
    assert.ok(!NOT_SENT.test(row.textContent))
    const segs = () => [...m.find('[data-topic="inbox_watch"]').querySelectorAll('.asn-seg')]
    const on = () => segs().filter(b => b.getAttribute('aria-checked') === 'true').map(b => b.getAttribute('data-value'))
    assert.deepEqual(on(), ['off'])
    assert.deepEqual(segs().map(b => b.disabled), [false, false, false])
    segs().find(b => b.getAttribute('data-value') === 'push').click()
    await settle(m)
    assert.deepEqual(calls.filter(c => c[0] === 'auth_notice_prefs_set'), [['auth_notice_prefs_set', { topic: 'inbox_watch', level: 'push' }]])
    assert.deepEqual(on(), ['push'])
  } finally { m.unmount(); setHost(boot) }
})
