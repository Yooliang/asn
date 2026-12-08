// #3105：手機開新夥伴查進度丟錯那一輪，畫面不能退回「正在發送指令」；一直查不到要在原進度句註明，
// 到上限不能叫人再按一次（那台可能早就開好了）。走正式的呼叫後端出口，只假主機與時鐘。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { NOT_SEEN_TEXT, trackLaunch } from '../../ui/lib/mobile/launch-track.mjs'
import { LAUNCH_GIVE_UP_MS, LAUNCH_POLL_MS, launchInProgress } from '../../ui/lib/mobile/mobile-launch.mjs'
import { LOST_TEXT, POLL_FAIL_TEXT } from '../../ui/lib/partner/partner-ops.mjs'
import { setHost } from '../../ui/lib/core/host.mjs'
import { makeMobileLaunchApi } from '../../ui/lib/core/tauri.mjs'
import { PID, fid } from '../fake-relay.mjs'

const NOTE = `・${POLL_FAIL_TEXT}`
const OPENING = '那台正在開…'
const SENDING = '正在發送指令…'

// 虛擬時間跑一次：reply(t) 回這個時間點後台那一列（null＝回應裡沒有這一列），丟錯＝查不到
async function run(reply, { friends = () => [] } = {}) {
  let t = 0, refreshes = 0
  const seen = [], logs = []
  setHost({
    available: true,
    invoke: async cmd => {
      assert.equal(cmd, 'android_launchers')
      const r = reply(t)
      return { launches: r ? [{ id: 'l-1', ...r }] : [] }
    },
  })
  const orig = { info: console.info, warn: console.warn }
  console.info = (...a) => logs.push(a.join(' '))
  console.warn = (...a) => logs.push(a.join(' '))
  try {
    const appeared = await trackLaunch({ id: 'l-1', node: 'H', name: '小文', model: '' }, {
      api: makeMobileLaunchApi(), friends: () => friends(t), launcherOf: () => null,
      refreshRoster: async () => { refreshes++ }, alive: () => true,
      now: () => 1_000_000 + t,
      sleep: async ms => { t += ms; assert.ok(t <= LAUNCH_GIVE_UP_MS + 60_000, '超過上限還在輪詢') },
      onUpdate: v => seen.push([t / 1000, v.text, v.vphase]),
    })
    return { appeared, t, seen, logs, refreshes, end: seen.at(-1) }
  } finally { Object.assign(console, orig) }
}
const down = (why = '連線失敗') => { throw new Error(why) }
const at = (r, s) => r.seen.find(x => x[0] === s)

test('#3105 查詢丟錯的那一輪沿用上一次讀到的狀態；連續 3 輪才註明，查到就拿掉', async () => {
  const r = await run(t => (t >= 30_000 && t <= 39_000 ? down() : { status: 'taken' }))
  for (const s of [30, 33]) assert.deepEqual(at(r, s), [s, OPENING, 'opening'])
  for (const s of [36, 39]) assert.deepEqual(at(r, s), [s, OPENING + NOTE, 'opening'])
  assert.deepEqual(at(r, 42), [42, OPENING, 'opening'])
  assert.equal(r.seen.filter(x => x[1] === SENDING).length, 0)
})

test('#3105 讀到過處理中、到上限仍查不到：說沒查到結果，不給「再試一次」也不轉進度條', async () => {
  const r = await run(t => (t < 30_000 ? { status: 'taken' } : down('launchers 失敗：HTTP 401')))
  assert.equal(r.t, LAUNCH_GIVE_UP_MS)
  // 手機畫面：'failed' 才有「再試一次」，sending／opening／waiting 才有進度條
  assert.deepEqual(r.end.slice(1), [LOST_TEXT, 'lost'])
  assert.ok(launchInProgress({ phase: 'progress', vphase: 'lost' }), '再進「開新夥伴」看到的是這一句，不是一張空白表單')
  assert.equal(r.logs.filter(l => l.includes('invoke 失敗：android_launchers')).length, 1, '輪詢途中不另外寫')
  assert.equal(r.logs.filter(l => l.includes('HTTP 401')).length, 2, '出口一行、結束一行')
  assert.ok(r.logs.some(l => /開新夥伴等不到結果 最後一次查詢失敗：launchers 失敗：HTTP 401/.test(l)), r.logs.join('\n'))
})

test('#3105 那台回報已開好或還沒確認之後查不到，一樣算接手過；沿用期間照樣重拉名單', async () => {
  for (const status of ['ok', 'unconfirmed']) {
    const r = await run(t => (t < 30_000 ? { status } : down()))
    assert.ok(at(r, 36)[1].endsWith(NOTE), status)
    assert.deepEqual(r.end.slice(1), [LOST_TEXT, 'lost'], status)
    assert.equal(r.refreshes, LAUNCH_GIVE_UP_MS / LAUNCH_POLL_MS, status)
  }
})

test('#3105 查不到期間新視窗出現在名單上：照樣說開好了，句子不帶註明', async () => {
  const friend = { id: fid('H', '小文'), node: 'H', partnerId: PID('H', '小文'), agent: '小文', nick: '小文', status: 'online' }
  const r = await run(t => (t < 30_000 ? { status: 'taken' } : down()), { friends: t => (t >= 60_000 ? [friend] : []) })
  assert.equal(r.appeared, true)
  assert.deepEqual(r.end, [60, '「小文」已經開好了，可以直接對話。', 'done'])
})

test('#3105 從沒讀到過、或只讀到過「還沒被接手」就查不到：照舊收尾、字句不變', async () => {
  for (const reply of [() => down(), t => (t < 30_000 ? { status: 'pending' } : down())]) {
    const r = await run(reply)
    assert.deepEqual(r.end.slice(1), [NOT_SEEN_TEXT, 'waiting'])
    assert.ok(!r.seen.some(x => x[1].includes('查不到')))
  }
})

test('#3105 最後查得到、只是一直沒出現：照舊收尾；中途失敗不影響', async () => {
  const r = await run(t => (t >= 30_000 && t <= 60_000 ? down() : { status: 'taken' }))
  assert.deepEqual(r.end.slice(1), [NOT_SEEN_TEXT, 'waiting'])
  assert.ok(!r.logs.some(l => l.includes('等不到結果')))
})

test('#3105 那台回報失敗照舊立刻結束', async () => {
  const r = await run(t => (t < 30_000 ? { status: 'taken' } : { status: 'failed', detail: '找不到資料夾' }))
  assert.deepEqual(r.end.slice(1), ['沒有開成功：找不到資料夾', 'failed'])
  assert.equal(r.t, 30_000)
})
