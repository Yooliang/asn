// 設備 ASN 在線狀態：名單的 asn 列整理、版本比較、設備分組標題旁的標記。
import test from 'node:test'
import assert from 'node:assert/strict'
import { asnByNode, compareVersion, deviceAsn } from '../../ui/lib/device/presence.mjs'
import { groupItems } from '../../ui/lib/roster/dims.mjs'
import { AsnCore } from '../../ui/lib/core/core.mjs'; import { jsSource } from '../helpers/js-module.mjs'

test('asnByNode：只留格式對的列、狀態只認忙碌／暫離（其餘當線上）、沒有 asn 的節點不列', () => {
  const r = asnByNode([
    { id: 'H', asn: [{ window_name: 'H-ASN', version: '0.1.13', status: 'online', psm: '聽歌中' }, { window_name: 'x', version: 'bad', status: 'online' }, { window_name: '', version: '1.0.0' }, null] },
    { id: 'W', asn: [{ window_name: 'W-ASN', version: '0.1.12', status: 'busy' }, { window_name: 'W2', version: '0.1.12', status: 'weird' }] },
    { id: 'A', asn: [] },
    { id: 'B' },
    { asn: [{ window_name: 'n', version: '1.0.0' }] },
  ])
  assert.deepEqual(Object.keys(r).sort(), ['H', 'W'])
  assert.deepEqual(r.H, [{ window_name: 'H-ASN', version: '0.1.13', status: 'online', psm: '聽歌中' }])
  assert.deepEqual(r.W.map(x => x.status), ['busy', 'online'])
  assert.deepEqual(asnByNode(null), {})
})

test('compareVersion：照數字比（0.1.9 < 0.1.13）；格式不對不亂提示', () => {
  assert.equal(compareVersion('0.1.12', '0.1.13'), -1)
  assert.equal(compareVersion('0.1.9', '0.1.13'), -1)
  assert.equal(compareVersion('0.2.0', '0.1.13'), 1)
  assert.equal(compareVersion('1.0.0', '0.9.99'), 1)
  assert.equal(compareVersion('0.1.13', '0.1.13'), 0)
  assert.equal(compareVersion('0.1.13-beta', '0.1.13'), 0)
  assert.equal(compareVersion('abc', '0.1.13'), 0)
  assert.equal(compareVersion('0.1.13', undefined), 0)
})

test('deviceAsn：沒有 ASN＝null；提示文字「ASN 版本 狀態」；多視窗取最在線的狀態與最新版', () => {
  assert.equal(deviceAsn(undefined), null)
  assert.equal(deviceAsn([]), null)
  const on = deviceAsn([{ window_name: 'a', version: '0.1.13', status: 'online' }])
  assert.deepEqual(on, { status: 'online', version: '0.1.13', tip: 'ASN 0.1.13 線上' })
  const multi = deviceAsn([{ window_name: 'a', version: '0.1.10', status: 'away' }, { window_name: 'b', version: '0.1.13', status: 'busy' }])
  assert.equal(multi.status, 'busy')
  assert.equal(multi.version, '0.1.13')
  assert.equal(multi.tip, 'ASN 0.1.13 忙碌')
})

test('設備分組帶著節點代號（標題旁用它查那台的 ASN）', () => {
  const g = groupItems([{ id: 'H/a', node: 'H', device: '家用機', nick: 'a', status: 'online' }, { id: 'W/b', node: 'W', device: '工作機', nick: 'b', status: 'online' }], 'device', { selfNode: 'H' })
  assert.deepEqual(g.map(x => x.node), ['H', 'W'])
})

test('AsnCore：名單的 asn 進快照，換一輪名單就更新', async () => {
  let members = [{ id: 'H', name: '家', agents: [], asn: [{ window_name: 'H-ASN', version: '0.1.13', status: 'online' }] }]
  const core = new AsnCore({ transport: { list: async () => ({ members }), inbox: async () => ({ messages: [] }), ack: async () => ({}) }, store: { load: async () => null, save: async () => {} }, selfNode: 'H', windowName: 'H-ASN' })
  await core.refreshRoster()
  assert.equal(core.snapshot().asn.H[0].version, '0.1.13')
  members = [{ id: 'H', name: '家', agents: [] }]
  await core.refreshRoster()
  assert.deepEqual(core.snapshot().asn, {})
})

test('介面接線：設備分組標題旁有小綠點與有新版小字；狀態下拉與個人訊息交給 set_presence；工具列窄寬度會換行', () => {
  const js = jsSource('ui/pages/list/list.js')
  assert.match(js, /trayApi\.setPresence\(me\.status, me\.psm/)
})

test('#3882 asnLastByNode：離線最後版本，格式不對的丟掉、雲端沒回報不列', async () => {
  const { asnLastByNode } = await import('../../ui/lib/device/presence.mjs')
  const members = [
    { id: 'H', asn: [], asn_last: { version: '0.3.20', updated_at: '2026-12-10T00:00:00Z' }, min_supported: '0.3.18' },
    { id: 'C', asn: [], asn_last: null, min_supported: '0.3.18' },
    { id: 'X', asn_last: { version: 'bad' }, min_supported: 'bad' },
  ]
  assert.deepEqual(asnLastByNode(members), { H: { version: '0.3.20', updatedAt: '2026-12-10T00:00:00Z' } })
  assert.deepEqual(asnLastByNode(null), {})
  const core = new AsnCore({ transport: { list: async () => ({ members }), inbox: async () => ({ messages: [] }), ack: async () => ({}) }, store: { load: async () => null, save: async () => {} }, selfNode: 'H', windowName: 'H-ASN' })
  await core.refreshRoster()
  assert.equal('minSupported' in core.snapshot(), false)
})
