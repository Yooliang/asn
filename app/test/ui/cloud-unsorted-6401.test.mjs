import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildDeviceTree } from '../../ui/lib/device/device-tree.mjs'
import { UNSORTED_TEXT } from '../../ui/lib/device/device-state.mjs'
import { mountComponent } from '../helpers/render.mjs'

const NOW = Date.parse('2026-12-24T12:00:00Z')
const friends = [
  { id: 'C/p1', node: 'C', nick: '小真', device: '雲端代理', status: 'idle', cloudNode: true, engine: 'claude' },
  { id: 'W/p2', node: 'W', nick: '小明', device: '工作機', status: 'idle', engine: 'claude' },
]
const accounts = nodes => ({ now: '2026-12-24T12:00:00Z', accounts: [{ vendor: 'claude', account: 'me@example.com', windows: [], nodes }] })
const used = node => ({ node, current: true, reported_at: '2026-12-24T11:59:00Z' })
const row = (key, over = {}) => buildDeviceTree({ friends, nodeOrder: ['C', 'W'], selfNode: 'S', now: NOW, roster: accounts([used('W')]), ...over }).find(d => d.key === key)

test('#6401 沒有任何帳號的雲端夥伴標「未歸類」並說怎麼補；回報之後就不見', () => {
  const c = row('C')
  assert.equal(c.cloud, true)
  assert.equal(c.reportTag, '未歸類')
  assert.deepEqual(c.reportNote, { text: UNSORTED_TEXT.note, kind: 'empty' })
  const done = row('C', { roster: accounts([used('W'), used('C')]) })
  assert.equal(done.reportTag, '')
  assert.equal(done.reportNote, null)
  const reported = row('C', { reports: { C: { accounts: [{ vendor: 'claude', email: 'me@example.com', current: true }], reportedAt: '2026-12-24T11:59:00Z' } } })
  assert.equal(reported.reportTag, '', '帳號列表還沒更新，但它自己的回報已經有帳號')
})

test('#6401 帳號列表還沒讀到、讀取失敗時不說「未歸類」；一般電腦照舊', () => {
  for (const roster of [null, { error: 'x' }, {}]) {
    assert.equal(row('C', { roster }).reportTag, '')
    assert.equal(row('C', { roster }).reportNote, null)
  }
  assert.equal(row('C', { roster: { now: '', accounts: [] } }).reportTag, '未歸類', '讀到了，但一個帳號都沒有')
  assert.notEqual(row('W', { roster: accounts([]) }).reportTag, '未歸類')
})

test('#6401 真的畫面：設備清單那一列與設備細節，電腦、手機都看得到', async () => {
  const probe = mountComponent({ render() { return globalThis.Vue.h('i') } })
  const had = globalThis.Vue
  globalThis.Vue = probe.Vue
  const { AsnDeviceList } = await import('../../ui/parts/device-list.mjs')
  const { AsnDeviceDetail } = await import('../../ui/parts/device-detail.mjs')
  try {
    for (const layout of ['split', 'stack']) {
      const list = mountComponent(AsnDeviceList, { devs: [row('C'), row('W')], layout })
      assert.equal(list.findAll('.noreport').length, 1, layout)
      assert.equal(list.find('.noreport').textContent, '未歸類')
      list.unmount()
      const detail = mountComponent(AsnDeviceDetail, { dev: row('C'), layout })
      assert.ok(detail.findAll('.asn-status').some(x => x.textContent.includes(UNSORTED_TEXT.note)), layout)
      detail.unmount()
    }
  } finally { probe.unmount(); globalThis.Vue = had }
})
