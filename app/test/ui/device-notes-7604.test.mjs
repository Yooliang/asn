import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mountComponent } from '../helpers/render.mjs'
import { jsSource } from '../helpers/js-module.mjs'
import { withIdentity } from '../helpers/with-identity.mjs'
import { SettingsPanel } from '../../ui/lib/settings/settings-panel.mjs'
import { AsnWebSessions } from '../../ui/parts/web-sessions.mjs'

const settle = async m => { for (let i = 0; i < 6; i++) { await new Promise(r => setTimeout(r, 0)); await m.nextTick() } }
const DEV = (key, label, o = {}) => withIdentity({ key, label, self: false, kind: '電腦', online: true, onlineText: '在線', hidden: false, removed: false, vendors: [], ...o })
const text = (m, sel) => m.find(sel).textContent.trim()

for (const [name, here, want, not] of [
  ['電腦、手機', false, '這台不受影響', '包含你正在用的這個'],
  ['網頁版', true, '包含你正在用的這個', '這台不受影響'],
]) {
  test(`#7604 ${name}按「全部登出」，問的話跟正在用的是不是網頁對得上`, async () => {
    const sessions = [{ node: 'W1', browser: 'Chrome（Windows）', current: here, last_seen_at: new Date().toISOString() }]
    const m = mountComponent(AsnWebSessions, { api: { list: async () => ({ sessions }) } })
    try {
      await settle(m)
      await m.trigger(m.find('.ws-all'), 'click')
      assert.ok(text(m, '.asn-confirm').includes(want))
      assert.ok(!text(m, '.asn-confirm').includes(not))
    } finally { m.unmount() }
  })
}

test('#7604 取代的結果那一句，按「恢復」或進詳情就收掉', async () => {
  const st = { devices: [DEV('H', '客廳', { self: true }), DEV('O', '舊筆電', { removed: true })], accounts: {}, version: '1', known: null, replace: { cards: [], busy: '', error: '', note: '已取代：「舊筆電」移到「已移除的設備」' } }
  const m = mountComponent(SettingsPanel, { st, meAv: '', catKey: 'devices' })
  const acts = () => m.emitted('act').map(a => a[0]).filter(a => a === 'replace-clear' || a === 'device-restore')
  const btn = t => [...m.container.querySelectorAll('button')].find(b => b.textContent.trim() === t)
  try {
    await settle(m)
    assert.ok(m.container.textContent.includes('已取代'))
    await m.trigger(btn('恢復'), 'click')
    assert.deepEqual(acts(), ['device-restore'])
    assert.match(jsSource('ui/pages/list/list.js'), /case 'device-restore': replaceSt\.note = ''; /)
    m.clearEmitted()
    await m.trigger(btn('詳情'), 'click')
    assert.deepEqual(acts(), ['replace-clear'])
  } finally { m.unmount() }
  assert.match(jsSource('ui/pages/list/list.js'), /case 'replace-clear': replaceSt\.note = ''; break/)
})
