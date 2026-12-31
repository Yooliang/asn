import { test } from 'node:test'
import assert from 'node:assert/strict'
import { ActionBar } from '../../ui/lib/chat/actionbar.mjs'
import { AsnPhonePlus } from '../../ui/parts/phone-frame.mjs'
import { mountComponent } from '../helpers/render.mjs'

const LAUNCHER = { profiles: [{ id: 'claude' }], cwd_allow: ['D:/x'] }
const api = () => ({
  authStatus: async () => ({ signed_in: true }),
  launchers: async () => ({ machines: [{ node: 'M1', launcher: LAUNCHER, online: true }] }),
  subagentsQuery: async () => ({}), tasksQuery: async () => ({}),
  modelQuery: async () => ({}),
})
const friend = { id: 'M1/小牧', node: 'M1', agent: '小牧', nick: '小牧', engine: 'claude', status: 'online', partnerId: 'p1', psm: '背景工作 1 件' }
const settle = async m => { for (let i = 0; i < 6; i++) { await new Promise(r => setTimeout(r, 0)); await m.nextTick() } }
const openNames = m => [...m.document.querySelectorAll('.abtn[aria-expanded="true"]')].map(b => b.dataset.slot)
const menus = m => m.document.querySelectorAll('.ab-menu').length

for (const skin of ['aero', 'modern', 'line']) {
  test(`#7067 工具列的下拉一次只開一個：滑鼠與鍵盤都一樣（${skin}）`, async () => {
    const m = mountComponent(ActionBar, { friend, selfNode: 'M1', skin, api: api(), callable: true })
    try {
      await settle(m)
      const btn = k => m.find(`.abtn[data-slot="${k}"]`)
      const order = ['subs', 'manage', 'tasks', 'manage', 'subs', 'tasks']
      for (const press of [['mousedown', 'click'], ['click']]) {
        for (const k of order) {
          for (const type of press) await m.trigger(btn(k), type)
          await settle(m)
          assert.deepEqual(openNames(m), [k], `${press.join('＋')} ${k}`)
          assert.equal(menus(m), 1, `${press.join('＋')} ${k}`)
        }
        await m.trigger(btn(order.at(-1)), 'click')
        assert.deepEqual(openNames(m), [])
      }
    } finally { m.unmount() }
  })
}

test('#7067 工具列的下拉按 Esc 都會關', async () => {
  const m = mountComponent(ActionBar, { friend, selfNode: 'M1', skin: 'aero', api: api(), callable: true })
  try {
    await settle(m)
    for (const k of ['subs', 'manage', 'tasks']) {
      await m.trigger(m.find(`.abtn[data-slot="${k}"]`), 'click')
      assert.deepEqual(openNames(m), [k])
      await m.trigger(m.document.body, 'keydown', { key: 'Escape' })
      await settle(m)
      assert.deepEqual(openNames(m), [], k)
    }
  } finally { m.unmount() }
})

test('#7067 窄版「＋」選單按 Esc 會關；沒開的時候按 Esc 不送事件', async () => {
  for (const open of [true, false]) {
    const m = mountComponent(AsnPhonePlus, { open })
    try {
      await m.trigger(m.find('.m-icon-btn'), 'keydown', { key: 'Escape' })
      assert.equal(m.emitted('close').length, open ? 1 : 0)
    } finally { m.unmount() }
  }
})

test('#6994 按「切換模型」開對話框時，開著的下拉會收起來', async () => {
  const query = { ok: true, canSwitch: true, idle: true, viaPlugin: true, model: 'opus', pid: 1, sessionId: 's' }
  const m = mountComponent(ActionBar, { friend, selfNode: 'M1', skin: 'aero', api: { ...api(), modelSwitchQuery: async () => query }, callable: true })
  try {
    await settle(m)
    for (const k of ['subs', 'manage']) {
      await m.trigger(m.find(`.abtn[data-slot="${k}"]`), 'click')
      assert.deepEqual(openNames(m), [k])
      await m.trigger(m.find('.abtn[data-slot="model"]'), 'click')
      await settle(m)
      assert.deepEqual(openNames(m), [], k)
      assert.ok(m.document.querySelector('.dlg'), k)
      await m.trigger([...m.document.querySelectorAll('.dlg button')].find(b => b.textContent.trim() === '取消'), 'click')
    }
  } finally { m.unmount() }
})
