// #2904：查進度丟錯（手機切背景、網路抖一下）不能把操作當成「還沒被接手」而在 3 分鐘後判失敗、停止輪詢。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { runPartnerOp } from '../../ui/lib/partner/partner-ops-ui.mjs'
import { HANDOVER_GIVE_UP_MS, OP_GIVE_UP_MS, OP_POLL_MS } from '../../ui/lib/partner/partner-ops.mjs'
import { PID, fid } from '../fake-relay.mjs'

const friend = { id: fid('H', '小文'), node: 'H', partnerId: PID('H', '小文'), agent: '小文', nick: '小文', status: 'online', engine: 'claude' }

// 虛擬時間跑一次：reply(t) 回這個時間點後台那一列，丟錯＝查不到。回 { v, t, texts, logs }
async function run(op, reply) {
  let t = 0
  const texts = [], logs = []
  const api = { partnerOp: async () => ({ id: 'op-1' }), partnerOps: async () => { const r = reply(t); return { ops: r ? [{ id: 'op-1', ...r }] : [] } } }
  const orig = console.info
  console.info = (...a) => logs.push(a.join(' '))
  try {
    const v = await runPartnerOp(api, friend, op, {}, {
      now: () => 1_000_000 + t,
      sleep: async ms => { t += ms; assert.ok(t <= HANDOVER_GIVE_UP_MS + 60_000, '超過最長上限還在輪詢') },
      onUpdate: x => { if (texts.at(-1) !== x.text) texts.push(x.text) },
    })
    return { v, t, texts, logs }
  } finally { console.info = orig }
}
const down = () => { throw new Error('連線失敗') }
const taken = stage => ({ status: 'taken', detail: `stage:${stage}` })
const queryLogs = logs => logs.filter(l => l.includes('查夥伴操作進度失敗'))

test('#2904 換班超過 3 分鐘後查詢丟一次錯：進度不退回、不判失敗，照樣走到第 3 步與完成', async () => {
  let thrown = false
  const r = await run('handover', t => {
    if (t >= 200_000 && !thrown) { thrown = true; down() }
    return t >= 270_000 ? { status: 'ok', result: {} } : t >= 250_000 ? taken('opening') : t >= 240_000 ? taken('closing') : taken('handoff')
  })
  assert.ok(thrown)
  assert.equal(r.v.phase, 'done')
  assert.deepEqual(r.texts.map(x => /第 (\d)／3/.exec(x)?.[1]).filter(Boolean), ['1', '2', '3'])
  assert.equal(r.texts.filter(x => x === '正在發送指令…').length, 1, '丟錯那一輪不能閃回送出中')
})

test('#2904 查詢失敗寫記錄，同一句一分鐘最多一次（中間成功過也算）；換了錯誤立刻再寫', async () => {
  let n = 0
  const r = await run('handover', t => {
    if (t > 300_000) return { status: 'ok', result: {} }
    if (t === 150_000) throw new Error('簽章過期')
    return ++n % 2 ? down() : taken('handoff')   // 一次失敗一次成功交錯
  })
  const lines = queryLogs(r.logs)
  assert.ok(lines.some(l => /handover.*連線失敗/.test(l)), '原文要進記錄')
  assert.ok(lines.some(l => l.includes('簽章過期')))
  assert.ok(lines.length >= 5 && lines.length <= 9, `300 秒內寫了 ${lines.length} 行`)
})

test('#2904 從沒讀到過資料（一直查不到）：照舊 3 分鐘收尾', async () => {
  const r = await run('handover', down)
  assert.equal(r.v.phase, 'failed')
  assert.ok(r.t > OP_GIVE_UP_MS && r.t <= OP_GIVE_UP_MS + OP_POLL_MS, String(r.t))
})

test('#2904 只讀到過「還沒被接手」就查不到了：同樣 3 分鐘收尾', async () => {
  const r = await run('handover', t => (t < 30_000 ? { status: 'pending' } : down()))
  assert.equal(r.v.phase, 'failed')
  assert.ok(r.t > OP_GIVE_UP_MS && r.t <= OP_GIVE_UP_MS + OP_POLL_MS, String(r.t))
})

test('#2904 讀到過處理中之後一直查不到：換班到換班的上限、關閉視窗到一般上限才收尾', async () => {
  for (const [op, limit] of [['handover', HANDOVER_GIVE_UP_MS], ['close', OP_GIVE_UP_MS]]) {
    const r = await run(op, t => (t < 30_000 ? taken('handoff') : down()))
    assert.equal(r.v.phase, 'failed', op)
    assert.ok(r.t > limit && r.t <= limit + OP_POLL_MS, `${op}：${r.t}`)
  }
})
