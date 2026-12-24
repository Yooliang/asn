import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { AsnCore } from '../../ui/lib/core/core.mjs'
import { HISTORY_FAIL_TEXT, HISTORY_RETRY_MS, createHistoryRetry } from '../../ui/lib/core/history-retry.mjs'
import { friendId } from '../../ui/lib/partner-id.mjs'
import { memStore } from '../helpers.mjs'
import { assertNoEl } from '../helpers/render.mjs'
import { P, backend, mountPane, settle } from '../helpers/saved-loc-pane.mjs'

const ID = friendId('W', 'p_55ee4922d24e0b6ab12c')
const ROW = { id: '00000000-0000-4000-8000-000000000001', dir: 'them', body: '上週的報價單在這裡', created_at: '2026-10-20T00:00:00Z' }
const turn = async () => { for (let i = 0; i < 8; i++) await Promise.resolve() }

async function coreOf(answers) {
  const calls = []
  const transport = {
    list: async () => ({ members: [{ id: 'W', agents: [{ name: 'W-政策', status: 'idle', cwd_label: 'p', partner_id: 'p_55ee4922d24e0b6ab12c' }] }] }),
    inbox: async () => ({ messages: [] }), ack: async () => null, send: async () => ({}),
    history: async node => { calls.push(node); const a = answers[Math.min(calls.length, answers.length) - 1]; if (a instanceof Error) throw a; return { messages: a } },
  }
  const core = new AsnCore({ transport, store: memStore(), selfNode: 'T', windowName: 'T-ASN', rosterMs: 0, pollMs: 0 })
  await core.refreshRoster()
  assert.ok(core.friends.get(ID), '名單有這位')
  return { core, calls, failed: () => core.friends.get(ID).historyFailed === true, texts: () => core.logOf(ID).map(m => m.text) }
}

test('#7641 以前的訊息沒讀到：記下來，過 5 秒自己再讀，讀到就收掉說明', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { core, calls, failed, texts } = await coreOf([new Error('連線逾時'), [ROW]])
  let states = 0
  core.on('state', () => { states += 1 })
  await core.syncHistory(ID)
  assert.equal(failed(), true)
  assert.equal(states, 1, '畫面要跟著更新')
  assert.deepEqual(texts(), [])
  t.mock.timers.tick(HISTORY_RETRY_MS[0] - 1); await turn()
  assert.equal(calls.length, 1, '還沒到時間不重讀')
  t.mock.timers.tick(1); await turn()
  assert.equal(calls.length, 2)
  assert.equal(failed(), false)
  assert.deepEqual(texts(), ['上週的報價單在這裡'])
  t.mock.timers.tick(3_600_000); await turn()
  assert.equal(calls.length, 2, '讀到了就不再重讀')
})

test('#7641 以前沒有任何訊息：讀到空的也收掉說明', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { core, failed } = await coreOf([new Error('連線逾時'), []])
  await core.syncHistory(ID)
  assert.equal(failed(), true)
  await core.syncHistory(ID, { force: true })
  assert.equal(failed(), false)
})

test('#7641 手機一打開逐位補最後一句：讀不到不排重試，免得幾十位一起一直讀；真的打開那位就馬上再讀', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { core, calls, failed, texts } = await coreOf([new Error('連線逾時'), [ROW]])
  await core.syncHistory(ID, { background: true })
  assert.equal(failed(), true)
  t.mock.timers.tick(3_600_000); await turn()
  assert.equal(calls.length, 1, '背景補的不重試')
  core.historyAt.set(ID, core.now())
  await core.syncHistory(ID)
  assert.equal(calls.length, 2, '剛失敗過，打開時不受 20 秒限制')
  assert.deepEqual(texts(), ['上週的報價單在這裡'])
})

test('#7641 打開時失敗、排著重試的，背景再補一次失敗也不會取消重試', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { core, calls } = await coreOf([new Error('連線逾時')])
  await core.syncHistory(ID)
  await core.syncHistory(ID, { background: true })
  t.mock.timers.tick(HISTORY_RETRY_MS[0]); await turn()
  assert.equal(calls.length, 3)
})

test('#7641 名單頁的逐位補最後一句走背景那一種', () => {
  assert.match(fs.readFileSync(new URL('../../ui/pages/list/list.js', import.meta.url), 'utf8'), /createBackfill\(\{[\s\S]{0,400}syncHistory: id => core\.syncHistory\(id, \{ background: true \}\)/)
})

test('#7641 一直讀不到：越隔越久，最久五分鐘一次；關掉就不再讀', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { core, calls } = await coreOf([new Error('連線逾時')])
  await core.syncHistory(ID)
  for (const ms of [...HISTORY_RETRY_MS, HISTORY_RETRY_MS.at(-1)]) {
    const n = calls.length
    t.mock.timers.tick(ms - 1); await turn()
    assert.equal(calls.length, n, `${ms} 之前不讀`)
    t.mock.timers.tick(1); await turn()
    assert.equal(calls.length, n + 1, `${ms} 到了讀一次`)
  }
  await core.stop()
  const n = calls.length
  t.mock.timers.tick(3_600_000); await turn()
  assert.equal(calls.length, n)
})

test('#7641 沒登入：不寫讀不到；登入後 5 秒內自己補回來', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const out = new Error('[auth:signed_out] 尚未登入，無法取得雲端的往來記錄')
  const { core, calls, failed, texts } = await coreOf([new Error('連線逾時'), out, out, out, [ROW]])
  await core.syncHistory(ID)
  assert.equal(failed(), true)
  for (const n of [2, 3, 4]) {
    t.mock.timers.tick(HISTORY_RETRY_MS[0]); await turn()
    assert.equal(calls.length, n)
    assert.equal(failed(), false, '沒登入另外有提醒，這裡不寫讀不到')
    await core.syncHistory(ID, { background: true })
    calls.length = n
  }
  t.mock.timers.tick(HISTORY_RETRY_MS[0]); await turn()
  assert.deepEqual(texts(), ['上週的報價單在這裡'])
})

test('#7641 沒登入時背景補最後一句：不寫讀不到、也不排重試', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { core, calls, failed } = await coreOf([new Error('尚未登入')])
  await core.syncHistory(ID, { background: true })
  t.mock.timers.tick(3_600_000); await turn()
  assert.equal(calls.length, 1)
  assert.equal(failed(), false)
})

test('#7641 後台還沒有這個功能：不說讀不到、也不重讀', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { core, calls, failed } = await coreOf([new Error('chat_history HTTP 404')])
  await core.syncHistory(ID)
  assert.equal(core.historyOff, true)
  assert.equal(failed(), false)
  t.mock.timers.tick(3_600_000); await turn()
  assert.equal(calls.length, 1)
})

test('#7641 重開程式不帶著上次的「讀不到」', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { core } = await coreOf([new Error('連線逾時')])
  await core.syncHistory(ID)
  core.friends.get(ID).known = true
  await core.stop()
  assert.doesNotMatch(JSON.stringify(await core.store.load()), /historyFailed/)
})

test('#7641 各位夥伴分開計時：一位讀到了，不影響另一位', () => {
  const timers = [], ran = []
  const retry = createHistoryRetry({ run: id => ran.push(id), setTimer: (f, ms) => { const t = { f, ms, on: true }; timers.push(t); return t }, clearTimer: t => { if (t) t.on = false } })
  retry.failed('甲'); retry.failed('乙'); retry.done('甲')
  for (const t of timers.filter(t => t.on)) t.f()
  assert.deepEqual(ran, ['乙'])
  retry.failed('甲')
  assert.equal(timers.at(-1).ms, HISTORY_RETRY_MS[0], '讀到過一次就從頭算')
})

test('#7641 對話窗格：讀不到又沒有訊息時說明並給重試；有訊息就不出', async () => {
  const friend = { id: ID, nick: 'W-政策', status: 'idle', historyFailed: true }
  const m = await mountPane(backend(), [], { log: [], extra: () => ({ friend }) })
  try {
    const st = m.find('.conv-main > .asn-status.k-unreadable')
    assert.ok(st, '原位有說明')
    assert.equal(st.querySelector('span').textContent, HISTORY_FAIL_TEXT)
    await m.trigger(st.querySelector('.asn-status-retry'), 'click')
    await settle(m)
    assert.equal(m.emitted('room-retry').length, 1)
    P.log = [{ k: 'them', who: 'W-政策', text: '早', t: 1, id: 'a1' }]
    await settle(m)
    assertNoEl(m, '.asn-status.k-unreadable', '有訊息就不出')
  } finally { m.unmount() }
})

test('#7641 對話窗格：沒有讀不到時不出說明', async () => {
  const m = await mountPane(backend(), [], { log: [], extra: () => ({ friend: { id: ID, nick: 'W-政策', status: 'idle' } }) })
  try { assertNoEl(m, '.asn-status.k-unreadable', '沒有失敗就不出') } finally { m.unmount() }
})
