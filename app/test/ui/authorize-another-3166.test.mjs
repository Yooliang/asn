import test from 'node:test'
import assert from 'node:assert/strict'
import { authEntryOf } from '../../ui/lib/account/auth-entry.mjs'
import { ENTRY_TEXT } from '../../ui/lib/account/auth-words.mjs'
import { AsnAuthEntry } from '../../ui/parts/auth-entry.mjs'
import { buildDeviceTree } from '../../ui/lib/device/device-tree.mjs'
import { mountComponent } from '../helpers/render.mjs'

const NOW = Date.parse('2026-12-14T03:00:00Z')
const at = new Date(NOW).toISOString()
const friends = [
  { node: 'S', device: '本機', engine: 'claude', kind: 'pc' },
  { node: 'D', device: 'DGX', engine: 'claude', kind: 'pc', status: 'online' },
]
const logged = [{ vendor: 'claude', email: 'a@x.test', plan: 'claude_max', current: true }]
const CAPS = { login_phone: 1 }
const dev = ({ caps = CAPS, online = true } = {}) => buildDeviceTree({
  friends: friends.map(f => (f.node === 'D' ? { ...f, status: online ? 'online' : 'offline' } : f)),
  nodeOrder: ['S', 'D'], selfNode: 'S',
  reports: { D: { error: '', asnOnline: true, reportedAt: at, accounts: logged } },
  machines: { D: { caps } }, now: NOW,
}).find(d => d.key === 'D')

test('已授權、沒畫面的那台：有「授權另一個帳號」，按得下去、走無視窗那條路', () => {
  const e = authEntryOf(dev(), { supported: true })
  assert.deepEqual([e.show, e.enabled, e.route, e.label], [true, true, 'device', '授權另一個帳號'])
})

test('已授權、沒畫面但離線：鈕是灰的，說要等它上線', () => {
  const e = authEntryOf(dev({ online: false }), { supported: true })
  assert.deepEqual([e.show, e.enabled, e.reason], [true, false, ENTRY_TEXT.offline])
})

test('不給這顆鈕：沒有遠端授權能力的那台、這個畫面發起不了、自己這台', () => {
  assert.equal(authEntryOf(dev({ caps: null }), { supported: true }).show, false)
  assert.equal(authEntryOf(dev(), { supported: false }).show, false)
  assert.equal(authEntryOf({ ...dev(), self: true }, { supported: true }).show, false)
})

test('按下去：送出的是那台、不帶帳號（新增，不是重新授權）', async () => {
  const picks = []
  const view = mountComponent(AsnAuthEntry, { kind: 'new', dev: dev(), api: { supported: () => true, authorize: p => picks.push(p) } })
  const btn = view.find('button')
  assert.equal(btn.textContent.trim(), ENTRY_TEXT.anotherButton)
  view.trigger(btn, 'click')
  await view.nextTick()
  assert.deepEqual(picks, [{ node: 'D', label: 'DGX', account: '', route: 'device' }])
  view.unmount()
})
