import test from 'node:test'
import assert from 'node:assert/strict'
import { handleMuxResumeNotice, parseMuxResumeNotice } from '../functions/_shared/mux_down_notice.ts'

const me = { id: 'node-a' }
function fake(reply = { ok: true, notify: 'sent', bell_topics: [] }) {
  const calls = []
  return { calls, rpc: (fn, args) => { calls.push({ fn, args }); return Promise.resolve({ data: reply, error: null }) } }
}
const NOW = Date.now()

test('舊版電腦不帶新欄位：交給資料庫的參數與以前一模一樣', async () => {
  const f = fake()
  const r = await handleMuxResumeNotice({ rpc: f.rpc }, me, { count: 3, resumed: 2, failed: ['丙'] })
  assert.equal(r.status, 200)
  assert.deepEqual(f.calls[0].args, { p_node: 'node-a', p_count: 3, p_resumed: 2, p_failed: ['丙'] })
})

test('整台重開機的欄位格式合法才帶：原因、接回名單、失敗種類（去重）、時間', async () => {
  const f = fake()
  await handleMuxResumeNotice({ rpc: f.rpc }, me, { count: 4, resumed: 2, failed: ['丙', '丁'], cause: 'reboot', resumed_names: ['甲', '乙'], reasons: ['login', 'memory', 'login'], at: NOW - 1000 })
  assert.deepEqual(f.calls[0].args, { p_node: 'node-a', p_count: 4, p_resumed: 2, p_failed: ['丙', '丁'], p_cause: 'reboot', p_resumed_names: ['甲', '乙'], p_reasons: ['login', 'memory'], p_at: new Date(NOW - 1000).toISOString() })
})

test('格式不合的欄位丟掉、照收：未知原因整組不帶；名單人數不對、未知種類、時間離譜各丟各的', async () => {
  const f = fake()
  const a = await handleMuxResumeNotice({ rpc: f.rpc }, me, { count: 2, resumed: 1, failed: ['乙'], cause: '亂寫', resumed_names: ['甲'], reasons: ['login'], at: NOW })
  assert.equal(a.status, 200)
  assert.deepEqual(f.calls[0].args, { p_node: 'node-a', p_count: 2, p_resumed: 1, p_failed: ['乙'] })
  const b = await handleMuxResumeNotice({ rpc: f.rpc }, me, { count: 2, resumed: 1, failed: ['乙'], cause: 'reboot', resumed_names: ['甲', '多'], reasons: ['<script>', 5], at: NOW - 3 * 86_400_000 })
  assert.equal(b.status, 200)
  assert.deepEqual(f.calls[1].args, { p_node: 'node-a', p_count: 2, p_resumed: 1, p_failed: ['乙'], p_cause: 'reboot' })
})

test('整份格式不對照舊回 400；嚴格版照舊', async () => {
  const f = fake()
  assert.equal((await handleMuxResumeNotice({ rpc: f.rpc }, me, { count: 2, resumed: 1, failed: [], cause: 'reboot' })).status, 400)
  assert.equal(f.calls.length, 0)
  assert.deepEqual(parseMuxResumeNotice({ count: 1, resumed: 1, failed: [] }), { count: 1, resumed: 1, failed: [] })
})
