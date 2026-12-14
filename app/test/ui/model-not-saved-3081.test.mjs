// 切換內建通道工作者的模型、新模型沒記下來時，成功那一行要說重開後會回到原本的（#3081）
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { runPartnerOp } from '../../ui/lib/partner/partner-ops-ui.mjs'
import { opLineNote } from '../../ui/lib/mobile/mobile-ops.mjs'

// 回報形狀照電腦端 acp_admin.rs 的 set_model
const result = saved => ({ kind: 'acp', pid: 4321, model: 'grok-4.5', restarted: false, saved })
const friend = { id: 'H/grok-甲', node: 'H', agent: 'grok-甲', nick: 'grok-甲', partnerId: 'p_0123456789abcdef0123' }
// 走畫面真的那條路：送出、輪詢到結果、狀態列那一行
const lineFor = async res => {
  const api = {
    partnerOp: async () => ({ id: 'op-1' }),
    partnerOps: async () => ({ ops: [{ id: 'op-1', op: 'model', status: 'ok', result: res }] }),
  }
  const view = await runPartnerOp(api, friend, 'model', { model: 'grok-4.5' }, { sleep: async () => {} })
  return opLineNote({ op: 'model', name: 'grok-甲', seq: 1, view }).text
}

test('沒記下來：那一行說重開 ASN 後會回到原本的模型', async () => {
  assert.equal(await lineFor(result(false)), 'grok-甲：已切換模型，但重開 ASN 後會回到原本的模型。')
})

test('記下來了、或回報沒有這個欄位：維持「已切換模型。」', async () => {
  for (const res of [result(true), { engine: 'pi', model: 'm', provider: 'p' }, null]) {
    assert.equal(await lineFor(res), 'grok-甲：已切換模型。', JSON.stringify(res))
  }
})

test('電腦端的回報仍帶 saved 這個欄位', () => {
  const rs = readFileSync(new URL('../../src-tauri/src/bridge/engines/acp_admin.rs', import.meta.url), 'utf8')
  assert.match(rs, /"restarted": restarted, "saved": saved \}\)/)
})
