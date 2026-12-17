import { test } from 'node:test'
import assert from 'node:assert/strict'
import { ADD_TEXT, createAddDevice } from '../../ui/lib/account/add-device.mjs'
import { AsnDeviceDetail } from '../../ui/parts/device-detail.mjs'
import { withIdentity } from '../helpers/with-identity.mjs'
import { mountComponent } from '../helpers/render.mjs'

const signedIn = async () => ({ signed_in: true })
const flowOf = over => {
  const api = { create: async () => ({ id: 'C3', name: '雲端代理', key: 'SECRET-KEY-VALUE' }), list: async () => ({ nodes: [] }), revoke: async () => ({}), rename: async () => ({}), ...over }
  return { flow: createAddDevice({ api, reactive: o => o, status: signedIn, copy: async () => {}, read: async () => 'ABCD2345' }) }
}
const DEV = (key, label, o = {}) => withIdentity({ key, label, self: false, kind: '電腦', online: true, onlineText: '在線', hidden: false, removed: false, vendors: [], ...o })

test('#4789 清單說明字的種類跟著資料走：撤銷成功是 ok，撤銷失敗、載入失敗、密碼被丟棄都是 fail，重新開始就清掉', async () => {
  const ok = flowOf()
  ok.flow.start('agent')
  assert.equal(await ok.flow.revoke('W1'), true)
  assert.deepEqual([ok.flow.state.listMsg, ok.flow.state.listKind], [ADD_TEXT.revoked, 'ok'])
  ok.flow.start('agent')
  assert.deepEqual([ok.flow.state.listMsg, ok.flow.state.listKind], ['', ''])

  const bad = flowOf({ revoke: async () => { throw new Error('boom') } })
  bad.flow.start('agent')
  assert.equal(await bad.flow.revoke('W1'), false)
  assert.equal(bad.flow.state.listKind, 'fail')
  assert.notEqual(bad.flow.state.listMsg, ADD_TEXT.revoked)

  const load = flowOf({ list: async () => { throw new Error('offline') } })
  await load.flow.load()
  assert.equal(load.flow.state.listKind, 'fail')

  const drop = flowOf()
  drop.flow.start('agent')
  await drop.flow.makePassword()
  drop.flow.leave()
  assert.deepEqual([drop.flow.state.listMsg, drop.flow.state.listKind], [ADD_TEXT.droppedSecret, 'fail'])
})

test('#4789 細部頁撤銷說明：成功畫成成功行、失敗畫成失敗行，電腦手機一樣；不認得的種類不帶成敗', () => {
  for (const layout of ['split', 'stack']) {
    for (const [kind, want] of [['ok', 'k-ok'], ['fail', 'k-fail'], ['亂寫', 'k-empty']]) {
      const m = mountComponent(AsnDeviceDetail, { dev: DEV('C1', '小真', { cloud: true }), layout, revocable: true, revokeNote: ADD_TEXT.revoked, revokeKind: kind })
      try {
        const line = [...m.container.querySelectorAll('p.asn-status')].find(e => e.textContent.includes(ADD_TEXT.revoked))
        assert.ok(line && line.classList.contains(want), `${layout} ${kind} 該是 ${want}：${line?.className}`)
        assert.ok(kind === 'ok' || !line.classList.contains('k-ok'), '不是成功就不能是成功')
      } finally { m.unmount() }
    }
  }
})
