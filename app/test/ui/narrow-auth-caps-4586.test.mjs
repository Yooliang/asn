import { test } from 'node:test'
import assert from 'node:assert/strict'
import { splitMachines } from '../../ui/lib/device/remote-machines.mjs'
import { buildDeviceTree } from '../../ui/lib/device/device-tree.mjs'
import { authEntryOf } from '../../ui/lib/account/auth-entry.mjs'
import { fid } from '../fake-relay.mjs'

const NOW = Date.parse('2026-12-16T12:00:00+08:00')
const SELF = 'nSelf', PC = 'nPc'
const friends = [{ id: fid(PC, '甲'), node: PC, agent: '甲', nick: '甲', status: 'online', kind: 'claude', lastAt: 0 }]
const rep = { error: '', asnOnline: true, reportedAt: new Date(NOW - 60000).toISOString(), accounts: [{ vendor: 'claude', email: 'me@example.com', current: true, login_failed: true }] }

test('#4586：窄版與電腦版：別台回報的 caps 要一路到授權分頁，登入失效時有可按的授權鈕', () => {
  const body = { machines: [{ node: PC, platform: 'windows', launcher: null, caps: { login_phone: 1 } }] }
  const { launchers, machines } = splitMachines(body)
  const dev = buildDeviceTree({ friends, nodeOrder: [SELF, PC], selfNode: SELF, now: NOW, launchers, machines, reports: { [PC]: rep }, asn: { [PC]: [{ version: '0.3.33', status: 'online' }] } }).find(d => d.key === PC)
  const entry = authEntryOf(dev, { supported: true, legacy: false, account: { email: 'me@example.com', loginFailed: true } })
  assert.deepEqual([entry.show, entry.enabled, entry.route], [true, true, 'device'])
})
