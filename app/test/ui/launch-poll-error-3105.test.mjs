// #3105：手機開新夥伴查進度丟錯那一輪，畫面不能退回「正在發送指令」；一直查不到要在原進度句註明，
// 到上限不能叫人再按一次（那台可能早就開好了）。走正式的呼叫後端出口，只假主機與時鐘。
// #3115：到上限追蹤停下之後不算「還在開」，再進「開新夥伴」是空白表單。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { NOT_SEEN_TEXT, trackLaunch } from '../../ui/lib/mobile/launch-track.mjs'
import { LAUNCH_GIVE_UP_MS, LAUNCH_POLL_MS, initialLaunch, launchInProgress } from '../../ui/lib/mobile/mobile-launch.mjs'
import { LOST_TEXT } from '../../ui/lib/partner/partner-ops.mjs'
import { pollFailText } from '../../ui/lib/partner/poll-trouble.mjs'
import { setHost } from '../../ui/lib/core/host.mjs'
import { makeMobileLaunchApi } from '../../ui/lib/core/tauri.mjs'
import { PID, fid } from '../fake-relay.mjs'
import { mountComponent } from '../helpers/render.mjs'
import { jsSource } from '../helpers/js-module.mjs'
import { AsnLaunchStage } from '../../ui/parts/launch-stage.mjs'
import { AsnButton } from '../../ui/lib/core/ui-kit.mjs'
import { LAUNCH_ACTION_TEXT, launchStage } from '../../ui/lib/launch/launch-stage.mjs'

const NOTE = `・${pollFailText()}`
const OPENING = '那台設備正在啟動…'
const SENDING = '正在發送指令…'

// 虛擬時間跑一次：reply(t) 回這個時間點後台那一列（null＝回應裡沒有這一列），丟錯＝查不到
async function run(reply, { friends = () => [], alive = () => true, refresh = async () => {} } = {}) {
  let t = 0, refreshes = 0
  const seen = [], logs = [], busy = []
  const lch = { ...initialLaunch(), phase: 'progress', vphase: 'sending', id: 'l-1' }   // 畫面上那份開窗狀態（剛送出）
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
      refreshRoster: async () => { refreshes++; await refresh() }, alive,
      now: () => 1_000_000 + t,
      sleep: async ms => { t += ms; assert.ok(t <= LAUNCH_GIVE_UP_MS + 60_000, '超過上限還在輪詢') },
      onUpdate: v => { Object.assign(lch, v); seen.push([t / 1000, v.text, v.vphase]); busy.push(launchInProgress(lch)) },
    })
    return { appeared, t, seen, logs, refreshes, busy, lch, end: seen.at(-1) }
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
  // 手機畫面：'failed' 才有「再試一次」，sending／opening／waiting 才有進度條（按鈕條件在下面那支實掛）
  assert.deepEqual(r.end.slice(1), [LOST_TEXT, 'lost'])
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
  assert.deepEqual(r.end.slice(1), ['沒有啟動成功：找不到資料夾', 'failed'])
  assert.equal(r.t, 30_000)
})

test('#3115 追到上限停下就不算「還在開」（查不到、一直沒出現兩種收尾）；停下前每一輪都算', async () => {
  const cases = [['lost', t => (t < 30_000 ? { status: 'ok' } : down())], ['waiting', () => ({ status: 'ok' })]]
  for (const [vphase, reply] of cases) {
    const r = await run(reply)
    assert.equal(r.lch.vphase, vphase)
    assert.equal(launchInProgress(r.lch), false, `${vphase}：再進「開新夥伴」是空白表單`)
    assert.ok(r.busy.length > 1 && r.busy.slice(0, -1).every(Boolean), `${vphase}：追蹤中每一輪都還算在開（含那台已開好、等名單那段）`)
  }
})

test('#3120 追蹤中途丟例外：一樣標記停下、不給「再試一次」、原文進紀錄', async () => {
  const r = await run(() => ({ status: 'ok' }), { refresh: async () => { throw new Error('名單壞掉了') } })
  assert.equal(r.appeared, false)
  assert.deepEqual(r.end.slice(1), [LOST_TEXT, 'lost'])
  assert.equal(r.lch.stopped, true)
  assert.equal(launchInProgress(r.lch), false, '再進「開新夥伴」是空白表單')
  assert.ok(r.logs.some(l => l.includes('名單壞掉了')), r.logs.join('\n'))
})

test('#3120 這次追蹤已被換掉才丟例外：不寫畫面', async () => {
  let on = true
  const r = await run(() => ({ status: 'ok' }), { alive: () => on, refresh: async () => { on = false; throw new Error('名單壞掉了') } })
  assert.equal(r.appeared, false)
  assert.deepEqual(r.seen, [])
})

test('#3120 開窗初始值是「還沒停」，重開清得掉上一次的；接線把追蹤回報整包寫回', () => {
  assert.equal(initialLaunch().stopped, false)
  const lch = { ...initialLaunch(), stopped: true }
  Object.assign(lch, initialLaunch(), { vphase: 'sending' })
  assert.equal(lch.stopped, false)
  assert.match(jsSource('ui/pages/list/ads-terms.mjs'), /onUpdate: v => \{\n\s*if \(showing\(\)\) partnerDlg\.progress = \{ \.\.\.withReached\(partnerDlg\.progress, v\), id: partnerDlg\.progress\.id \}/)
})

test('#3115 手機進度頁的按鈕與步驟燈號：查不到沒有「再試一次」、到上限就不再閃（拿真的那段樣板掛起來看）', () => {
  const html = fs.readFileSync(new URL('../../ui/pages/list/list.html', import.meta.url), 'utf8').replace(/\r\n/g, '\n')
  const block = /<asn-actions class="partner-actions" v-if="partnerDlg\.progress">\n(\s*<asn-button v-for="a in partnerActions"[\s\S]*?<\/asn-button>)\n\s*<\/asn-actions>/.exec(html)[1]
  const cases = [['lost', true, ['看名單', '關閉'], false], ['waiting', true, ['看名單', '再試一次', '關閉'], false], ['waiting', false, ['關閉'], true], ['opening', false, ['關閉'], true], ['failed', false, ['再試一次', '關閉'], false], ['done', false, ['開始對話', '關閉'], false]]
  for (const [vphase, stopped, buttons, running] of cases) {
    const progress = { vphase, stopped, text: '字', reached: 4 }
    const m = mountComponent({ components: { AsnLaunchStage, AsnButton }, template: `<div><asn-launch-stage :progress="progress"></asn-launch-stage>${block}</div>`, setup: () => ({ progress, partnerActions: launchStage({ progress }).actions, partnerAct() {}, LAUNCH_ACTION_TEXT }) })
    const label = `${vphase}${stopped ? '（停了）' : ''}`
    try {
      assert.deepEqual(m.findAll('button').map(b => b.textContent.trim()), buttons, label)
      assert.equal(!!m.find('.lst-steps .is-run'), running, `${label} 的步驟燈號`)
    } finally { m.unmount() }
  }
})

test('#3115 這次追蹤被換掉之後，路上才回來的回應不再更新畫面', async () => {
  let on = true
  const r = await run(t => { if (t >= 6_000) on = false; return { status: 'ok' } }, { alive: () => on })
  assert.equal(r.appeared, false)
  assert.deepEqual(r.seen.map(x => x[0]), [3], '第 6 秒那次回應回來時已經換掉，不寫畫面，也不寫收尾那一句')
})
