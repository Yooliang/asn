import test from 'node:test'
import assert from 'node:assert/strict'
import { mountComponent } from '../helpers/render.mjs'
import { ActionBar } from '../../ui/lib/chat/actionbar.mjs'
import { REASON } from '../../ui/lib/partner/partner-ops.mjs'
import { briefWhy } from '../../ui/lib/partner/partner-menu.mjs'

const PID = 'p_00000000000000008048'
const claude = (node, over) => ({ id: `${node}/${PID}`, node, agent: '阿藍', nick: '阿藍', partnerId: PID, engine: 'claude', status: 'idle', ...over })
const machine = (node, launcher) => ({ node, online: true, launcher })
const OPEN = { profiles: [{ id: 'claude' }] }

async function bar(friend, { launcher = OPEN, skin = 'aero' } = {}) {
  const asked = []
  const api = {
    authStatus: async () => ({ signed_in: true }),
    launchers: async () => ({ machines: [machine('M1', OPEN), machine('W1', launcher)] }),
    modelSwitchQuery: async req => { asked.push(req); return { ok: true, canSwitch: true, idle: true, model: 'opus', pid: 1, sessionId: 's' } },
  }
  const m = mountComponent(ActionBar, { friend, selfNode: 'M1', skin, api })
  const settle = async () => { for (let i = 0; i < 6; i++) { await new Promise(r => setImmediate(r)); await m.nextTick() } }
  await settle()
  const slot = () => m.find('[data-slot="model"]')
  return { m, asked, slot, press: async () => { await m.trigger(slot(), 'click'); await settle() }, dlg: () => m.document.body.querySelector('.dlg') }
}

test('#8048 寬版：別台的 Claude 夥伴按「切換模型」，出現跟手機同一個選型號的視窗，不查這台', async () => {
  const b = await bar(claude('W1'))
  try {
    assert.notEqual(b.slot().getAttribute('aria-disabled'), 'true')
    await b.press()
    assert.ok(b.dlg()?.querySelector('button[data-model]'), '出現可以選的型號')
    assert.equal(b.asked.length, 0, '別台的視窗，查這台沒有意義')
  } finally { b.m.unmount() }
})

test('#8048 寬版：這台自己的 Claude 夥伴照舊用型號選單', async () => {
  const b = await bar(claude('M1'))
  try {
    await b.press()
    assert.equal(b.dlg()?.querySelector('button[data-model]') ?? null, null)
    assert.deepEqual(b.asked, [{ partner_id: PID }])
  } finally { b.m.unmount() }
})

test('#8048 寬版：那台沒開放遠端管理時照舊灰著，寫那邊的原因，按了沒反應', async () => {
  const b = await bar(claude('W1'), { launcher: null })
  try {
    assert.equal(b.slot().getAttribute('aria-disabled'), 'true')
    assert.ok(b.m.document.body.innerHTML.includes(briefWhy(REASON.closed)))
    await b.press()
    assert.equal(b.dlg() === null, true)
  } finally { b.m.unmount() }
})
