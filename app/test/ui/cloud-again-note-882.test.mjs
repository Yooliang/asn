import { test } from 'node:test'
import assert from 'node:assert/strict'
import { ADD_TEXT, createAddDevice } from '../../ui/lib/account/add-device.mjs'
import { AsnAccountCard } from '../../ui/parts/account-card.mjs'
import { AsnAddDevice } from '../../ui/parts/add-device.mjs'
import { mountComponent, assertNoEl } from '../helpers/render.mjs'

const BIND = { vendor: 'claude', account: 'me@example.test' }
const settle = async m => { for (let i = 0; i < 6; i++) { await new Promise(r => setTimeout(r, 0)); if (m) await m.nextTick() } }
const mountCard = over => mountComponent(AsnAccountCard, { vendor: 'claude', acct: { account: 'me@example.test', plan: 'max', quota: {} }, rows: [], layout: 'stack', pairable: true, ...over })
const flowIn = Vue => createAddDevice({ api: { list: async () => ({ nodes: [] }) }, reactive: Vue.reactive, status: async () => ({ signed_in: true }), copy: async () => {}, read: async () => '' })

test('#882 已有雲端時「加入夥伴」排在「再配一個」前面，再配事件帶 again；第一次配對不帶', async () => {
  const m = mountCard({ cloud: { node: 'C', label: '小真', online: true, text: '已連線' } })
  try {
    const row = m.container.querySelector('.asn-acct-cloud')
    const partners = row.querySelector('.asn-acct-cloudpartners')
    const pair = row.querySelector('.asn-acct-cloudpair')
    assert.equal(partners.textContent.trim(), '加入夥伴')
    assert.equal(pair.textContent.trim(), '再配一個')
    assert.ok(partners.compareDocumentPosition(pair) & 4, '加入夥伴在再配一個前面')
    await m.trigger(pair, 'click')
    assert.deepEqual(m.emitted('pair'), [[{ vendor: 'claude', account: 'me@example.test', again: true }]])
  } finally { m.unmount() }
  const first = mountCard()
  try {
    assertNoEl(first.container, '.asn-acct-cloudpartners', '還沒有雲端就沒有加入夥伴')
    await first.trigger(first.container.querySelector('.asn-acct-cloudpair'), 'click')
    assert.deepEqual(first.emitted('pair'), [[{ vendor: 'claude', account: 'me@example.test', again: false }]])
  } finally { first.unmount() }
})

test('#882 再配一個的頁面最上面提醒會蓋掉舊設定，兩種方式都在；第一次配對不顯示', async () => {
  let flow
  const m = mountComponent(AsnAddDevice, Vue => { flow = flowIn(Vue); flow.start('agent', { bind: BIND, again: true }); return { flow } })
  try {
    await settle(m)
    const note = [...m.container.querySelectorAll('p.asn-status.k-fail')].find(e => e.textContent.trim() === ADD_TEXT.againNote)
    assert.equal(note.textContent.trim(), ADD_TEXT.againNote)
    assert.match(ADD_TEXT.againNote, /加入夥伴/)
    assert.match(ADD_TEXT.againNote, /蓋掉舊設定/)
    assert.ok(note.compareDocumentPosition(m.find('.ad-ways')) & 4, '提醒在方式切換與複製說明之前')
    await m.trigger(m.find('.ad-way-password'), 'click')
    await settle(m)
    assert.ok([...m.container.querySelectorAll('p.asn-status.k-fail')].some(e => e.textContent.trim() === ADD_TEXT.againNote), '手動密碼那條路也看得到提醒')
  } finally { m.unmount() }
  const first = mountComponent(AsnAddDevice, Vue => { flow = flowIn(Vue); flow.start('agent', { bind: BIND }); return { flow } })
  try {
    await settle(first)
    assert.ok(![...first.container.querySelectorAll('p.asn-status')].some(e => e.textContent.trim() === ADD_TEXT.againNote), '第一次配對不顯示再配提醒')
  } finally { first.unmount() }
})

test('#882 again 只認雲端代理頁，別的頁帶了也不留', () => {
  const flow = createAddDevice({ api: { list: async () => ({ nodes: [] }) }, reactive: o => o, status: async () => ({ signed_in: true }), copy: async () => {}, read: async () => '' })
  flow.start('host', { again: true })
  assert.equal(flow.state.again, false)
  flow.start('agent', { bind: BIND, again: true })
  assert.equal(flow.state.again, true)
  flow.start('agent', { bind: BIND })
  assert.equal(flow.state.again, false, '重開第一次配對不清掉舊旗標就會誤報')
})
