// #2904：查進度丟錯（手機切背景、網路抖一下）不能把操作當成「還沒被接手」而在 3 分鐘後判失敗、停止輪詢；
// 一直查不到時要在進度那一行講出來，到上限不能叫人再按一次（電腦可能早就做完了）。走正式的呼叫後端出口，只假主機與時鐘。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { runPartnerOp } from '../../ui/lib/partner/partner-ops-ui.mjs'
import { HANDOVER_GIVE_UP_MS, OP_GIVE_UP_MS, OP_POLL_MS, STALE_TEXT } from '../../ui/lib/partner/partner-ops.mjs'
import { runBanner } from '../../ui/lib/mobile/mobile-ops.mjs'
import { setHost } from '../../ui/lib/core/host.mjs'
import { makeMobileOpsApi } from '../../ui/lib/core/tauri.mjs'
import { PID, fid } from '../fake-relay.mjs'

const friend = { id: fid('H', '小文'), node: 'H', partnerId: PID('H', '小文'), agent: '小文', nick: '小文', status: 'online', engine: 'claude' }
const NOTE = '・暫時查不到進度'
const LOST = '沒有查到結果，請查看名單確認'

// 虛擬時間跑一次：reply(t) 回這個時間點後台那一列（null＝回應裡沒有這一列），丟錯＝查不到。回 { v, t, seen: [[秒, 字]], logs }
async function run(op, reply) {
  let t = 0
  const seen = [], logs = []
  setHost({
    available: true,
    invoke: async cmd => {
      if (cmd === 'android_partner_op') return { id: 'op-1' }
      const r = reply(t)
      return { ops: r ? [{ id: 'op-1', ...r }] : [] }
    },
  })
  const orig = { info: console.info, warn: console.warn }
  console.info = (...a) => logs.push(a.join(' '))
  console.warn = (...a) => logs.push(a.join(' '))
  try {
    const v = await runPartnerOp(makeMobileOpsApi(), friend, op, {}, {
      now: () => 1_000_000 + t,
      sleep: async ms => { t += ms; assert.ok(t <= HANDOVER_GIVE_UP_MS + 60_000, '超過最長上限還在輪詢') },
      onUpdate: x => seen.push([t / 1000, x.text]),
    })
    return { v, t, seen, logs }
  } finally { Object.assign(console, orig) }
}
const down = (why = '連線失敗') => { throw new Error(why) }
const taken = stage => ({ status: 'taken', detail: `stage:${stage}` })
const at = (r, s) => r.seen.find(x => x[0] === s)[1]
const near = (t, limit) => assert.ok(t > limit && t <= limit + OP_POLL_MS, `${t} 應該剛過 ${limit}`)

test('#2904 換班超過 3 分鐘後查詢丟一次錯：進度不退回、不判失敗，照樣走到第 3 步與完成', async () => {
  let thrown = false
  const r = await run('handover', t => {
    if (t >= 200_000 && !thrown) { thrown = true; down() }
    return t >= 270_000 ? { status: 'ok', result: {} } : t >= 250_000 ? taken('opening') : t >= 240_000 ? taken('closing') : taken('handoff')
  })
  assert.ok(thrown)
  assert.equal(r.v.phase, 'done')
  assert.deepEqual([...new Set(r.seen.map(x => /第 (\d)／3/.exec(x[1])?.[1]).filter(Boolean))], ['1', '2', '3'])
  assert.equal(r.seen.filter(x => x[1] === '正在發送指令…').length, 1, '丟錯那一輪不能閃回送出中')
  assert.ok(!r.seen.some(x => x[1].includes('查不到')), '只丟一次不用講')
})

test('#2904 連續 3 輪查不到才在進度那一行註明，查到就拿掉', async () => {
  const r = await run('handover', t => (t >= 30_000 && t <= 39_000 ? down() : t >= 60_000 ? { status: 'ok', result: {} } : taken('handoff')))
  const plain = '請前任寫交接中…（第 1／3 步）'
  assert.equal(at(r, 30), plain)
  assert.equal(at(r, 33), plain)
  assert.equal(at(r, 36), plain + NOTE)
  assert.equal(at(r, 39), plain + NOTE)
  assert.equal(at(r, 42), plain)
})

test('#2904 失敗原文只由呼叫後端的出口記一次；結束那一行帶最後一次錯誤', async () => {
  const r = await run('close', t => (t < 30_000 ? taken('closing') : down('partner_ops 失敗：HTTP 401')))
  assert.equal(r.logs.filter(l => l.includes('invoke 失敗：android_partner_ops')).length, 1)
  assert.equal(r.logs.filter(l => l.includes('HTTP 401')).length, 2, '出口一行、結束一行，輪詢途中不另外寫')
  assert.ok(r.logs.some(l => /夥伴操作失敗 close failed .*最後一次查詢失敗：partner_ops 失敗：HTTP 401/.test(l)), r.logs.join('\n'))
})

test('#2904 讀到過處理中之後一直查不到：到該操作的上限收尾，說沒查到、不叫人再按一次', async () => {
  for (const [op, limit] of [['handover', HANDOVER_GIVE_UP_MS], ['close', OP_GIVE_UP_MS]]) {
    const r = await run(op, t => (t < 30_000 ? taken('handoff') : down()))
    near(r.t, limit)
    assert.equal(r.v.phase, 'failed', op)
    assert.equal(r.v.noRetry, true, op)
    assert.equal(runBanner({ view: r.v }).text, LOST, op)
  }
})

test('#2904 查得到、只是一直沒做完：照舊說版本太舊或沒在跑', async () => {
  const r = await run('close', () => taken('closing'))
  assert.equal(r.v.text, `沒有成功：${STALE_TEXT}`)
  assert.ok(!r.v.noRetry)
})

test('#2904 從沒讀到過、或只讀到過「還沒被接手」就查不到：照舊 3 分鐘收尾、字句不變', async () => {
  for (const reply of [() => down(), t => (t < 30_000 ? { status: 'pending' } : down())]) {
    const r = await run('handover', reply)
    near(r.t, OP_GIVE_UP_MS)
    assert.equal(r.v.text, `沒有成功：${STALE_TEXT}`)
    assert.ok(!r.v.noRetry)
    assert.ok(!r.seen.some(x => x[1].includes('查不到')))
  }
})

test('#2904 查詢成功但回應裡沒有那一列，之後又丟錯：仍沿用上一次讀到的那一列', async () => {
  const r = await run('handover', t => (t < 30_000 ? taken('handoff') : t < 36_000 ? null : down()))
  near(r.t, HANDOVER_GIVE_UP_MS)
  assert.equal(r.v.text, LOST)
})
