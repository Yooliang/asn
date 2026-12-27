import test from 'node:test'
import assert from 'node:assert/strict'
import { mountComponent } from '../helpers/render.mjs'
import { ActionBar } from '../../ui/lib/chat/actionbar.mjs'
import { showTakeoverElsewhere } from '../../ui/lib/partner/takeover.mjs'

const PID = 'p_0000000000000000000a'
const TALK = '01a2b5d4-c0c5-7192-893f-f8e5443265ff'
const LOOK = { external: true, engine: 'codex', ok: true, reason: '', pid: 610, sessionId: TALK }
const NOTE = '原本視窗自己加的權限和其他啟動選項沒有帶過來，現在照這台電腦的 Codex 啟動設定。'
const codex = { id: `M1/${PID}`, node: 'M1', agent: '小寇', nick: '小寇', partnerId: PID, engine: 'codex', status: 'online' }
const settle = async m => { for (let i = 0; i < 6; i++) { await new Promise(r => setTimeout(r, 0)); await m.nextTick() } }

async function bar(sent) {
  const api = {
    authStatus: async () => ({ signed_in: true }),
    launchers: async () => ({ machines: [] }),
    claudeTakeoverQuery: async req => { sent.push(['query', req]); return LOOK },
    claudeTakeoverRun: async req => { sent.push(['run', req]); return { ok: true, note: NOTE } },
  }
  const m = mountComponent(ActionBar, { friend: codex, selfNode: 'M1', skin: 'aero', api })
  await settle(m)
  return m
}

test('#4976 自己開的 Codex 也能接手：先講會關掉什麼、什麼帶不過來，確認才送', async () => {
  globalThis.__smokeCodexManage = true
  const sent = []
  const m = await bar(sent)
  const text = () => m.document.body.querySelector('.dlg')?.textContent ?? ''
  const click = async el => { await m.trigger(el, 'click'); await settle(m) }
  try {
    await click(m.find('[data-slot="window"]'))
    for (const words of ['會關掉原本的 Codex 視窗', '接回同一段對話', '權限和其他啟動選項帶不過來', '環境變數帶不過來']) assert.ok(text().includes(words), words)
    assert.ok(!text().includes('Claude'))
    assert.ok(!sent.some(([k]) => k === 'run'), '確認前不送')
    await click(m.findByText('關掉並接手', 'button', m.document.body))
    assert.deepEqual(sent.filter(([k]) => k === 'run'), [['run', { partner_id: PID, pid: 610, sessionId: TALK }]])
    assert.ok(text().includes('已接手，「小寇」') && text().includes(NOTE))
  } finally { m.unmount(); delete globalThis.__smokeCodexManage }
})

test('#4976 入口沒打開就不查、不放接手；手機看自己開的 Codex 也一樣', async () => {
  const sent = []
  const m = await bar(sent)
  try { assert.deepEqual(sent.filter(([k]) => k === 'query'), []) } finally { m.unmount() }
  const mine = { engine: 'codex', opened_by: 'user' }
  assert.equal(showTakeoverElsewhere(mine, codex, ''), false)
  globalThis.__smokeCodexManage = true
  try { assert.equal(showTakeoverElsewhere(mine, codex, ''), true) } finally { delete globalThis.__smokeCodexManage }
})
