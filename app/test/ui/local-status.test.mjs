// 名單即時：本機視窗直接讀本機狀態、門鈴／回前景合併重拉。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { AsnCore } from '../../ui/lib/core/core.mjs'
import { coalesced, overlayLocal } from '../../ui/lib/partner/local-status.mjs'
import { isTabBusy } from '../../ui/lib/roster/ctabs.mjs'
import { memStore } from '../helpers.mjs'
import { PID, fid, withCodes } from '../fake-relay.mjs'

// 好友的鍵是「節點/代號」（#2479）：fr 用名字造一個帶代號的好友，lw 造一筆本機現讀的視窗（Rust 的 local_windows 會帶 partner_id）
const fr = (name, node, status, extra = {}) => { const id = fid(node, name); return [id, { id, node, partnerId: PID(node, name), agent: name, nick: name, status, psm: 'asn', contextPct: null, ...extra }] }
const lw = (name, extra = {}) => ({ name, partner_id: PID('T', name), ...extra })

test('overlayLocal：只動自己節點、在線、本機找得到的；沒變回 null', () => {
  const m = new Map([fr('甲', 'T', 'busy'), fr('乙', 'T', 'offline'), fr('丙', 'W', 'busy'), fr('丁', 'T', 'online')])
  const cwd = new Map([[fid('T', '甲'), 'asn']])
  const next = overlayLocal(m, 'T', [
    lw('甲', { status: 'idle', detail: null, context_pct: 42.4 }),
    lw('乙', { status: 'idle' }),
    { name: '丙', partner_id: PID('W', '丙'), status: 'idle' },
  ], cwd)
  assert.equal(next.get(fid('T', '甲')).status, 'online', '忙碌→閒置立刻生效')
  assert.equal(next.get(fid('T', '甲')).contextPct, 42)
  assert.equal(next.get(fid('T', '乙')).status, 'offline', '離線的不復活')
  assert.equal(next.get(fid('W', '丙')).status, 'busy', '別台的不動')
  assert.equal(next.get(fid('T', '丁')).status, 'online', '本機沒有的維持名單')
  assert.equal(m.get(fid('T', '甲')).status, 'busy', '不改原 Map')
  assert.equal(overlayLocal(next, 'T', [lw('甲', { status: 'idle', context_pct: 42 })], cwd), null)
  assert.equal(overlayLocal(m, 'T', [], cwd), null)
  assert.equal(overlayLocal(m, 'T', null, cwd), null)
})

test('overlayLocal：本機視窗帶代號就照代號對（改名、同名都不會對錯人）；還沒帶代號的暫時照現名對', () => {
  // 改過名：名單上叫「甲二」、本機狀態檔還叫「甲」，代號相同就是同一位
  const renamed = new Map([fr('甲', 'T', 'busy', { agent: '甲二', nick: '甲二' })])
  const a = overlayLocal(renamed, 'T', [lw('甲', { status: 'idle' })])
  assert.equal(a.get(fid('T', '甲')).status, 'online', '改名後代號對得上就更新')
  // 同名的兩位：只更新代號對得上的那一位
  const twin = new Map([
    [fid('T', 'A'), { ...fr('同名', 'T', 'busy')[1], id: fid('T', 'A'), partnerId: PID('T', 'A') }],
    [fid('T', 'B'), { ...fr('同名', 'T', 'busy')[1], id: fid('T', 'B'), partnerId: PID('T', 'B') }],
  ])
  const t = overlayLocal(twin, 'T', [{ name: '同名', partner_id: PID('T', 'A'), status: 'idle' }])
  assert.equal(t.get(fid('T', 'A')).status, 'online')
  assert.equal(t.get(fid('T', 'B')).status, 'busy', '同名但代號不同的那一位不動')
  // 本機命令還沒回代號：暫時照現名對
  const old = new Map([fr('甲', 'T', 'busy')])
  const n = overlayLocal(old, 'T', [{ name: '甲', status: 'idle' }])
  assert.equal(n.get(fid('T', '甲')).status, 'online', '沒帶代號照名字對')
})

test('overlayLocal：說明重組成「資料夾・說明」，說明消失就只剩資料夾；忙碌類狀態對應分頁忙碌', () => {
  const m = new Map([fr('甲', 'T', 'online', { psm: 'asn' })])
  const cwd = new Map([[fid('T', '甲'), 'asn']])
  const a = overlayLocal(m, 'T', [lw('甲', { status: 'busy', detail: '背景工作中' })], cwd)
  assert.equal(a.get(fid('T', '甲')).psm, 'asn・背景工作中')
  assert.equal(isTabBusy(a.get(fid('T', '甲'))), true)
  const b = overlayLocal(a, 'T', [lw('甲', { status: 'idle', detail: null })], cwd)
  assert.equal(b.get(fid('T', '甲')).psm, 'asn')
  assert.equal(isTabBusy(b.get(fid('T', '甲'))), false)
})

test('coalesced：第一次立刻跑，間隔內多次合併成一次尾巴，執行中又敲會補跑', async () => {
  let t = 1000
  const timers = []
  let runs = 0
  const trig = coalesced(async () => { runs++ }, 1000, { now: () => t, setT: (fn, ms) => { timers.push([fn, ms]); return timers.length } })
  trig()
  await Promise.resolve(); await Promise.resolve()
  assert.equal(runs, 1)
  t = 1300; trig(); trig(); trig()
  assert.equal(timers.length, 1, '只排一個尾巴')
  assert.equal(timers[0][1], 700)
  t = 2000
  await timers[0][0]()
  assert.equal(runs, 2)
  t = 5000; trig()
  await Promise.resolve(); await Promise.resolve()
  assert.equal(runs, 3)
})

// 名單的視窗列帶夥伴代號（自訂 transport 的測試手動用 withCodes 補）
const members = [withCodes({ id: 'T', agents: [{ name: 'T-ASN', status: 'idle' }, { name: '甲', status: 'busy', cwd_label: 'asn' }] }), withCodes({ id: 'W', agents: [{ name: '乙', status: 'busy' }] })]
const stub = (extra = {}) => ({ list: async () => ({ members }), inbox: async () => ({ messages: [] }), ack: async () => ({}), ...extra })

test('核心：後台說忙碌、本機現讀是閒置 → 分頁不忙碌；別台的仍照後台；本機讀失敗維持名單', async t => {
  let local = [lw('甲', { status: 'idle', detail: null })]
  const core = new AsnCore({ transport: stub({ localWindows: async () => local }), store: memStore(), selfNode: 'T', windowName: 'T-ASN', localMs: 0 })
  t.after(() => core.stop())   // 中途斷言失敗也要停掉計時器，測試行程才收得掉
  await core.start()
  const get = id => core.snapshot().friends.find(f => f.id === id)
  assert.equal(get(fid('T', '甲')).status, 'online')
  assert.equal(isTabBusy(get(fid('T', '甲'))), false)
  assert.equal(get(fid('W', '乙')).status, 'busy')
  local = [lw('甲', { status: 'busy', detail: '背景工作中' })]
  await core.refreshLocal()
  assert.equal(get(fid('T', '甲')).status, 'busy')
  assert.equal(get(fid('T', '甲')).psm, 'asn・背景工作中')
  local = null
  await core.refreshLocal()
  assert.equal(get(fid('T', '甲')).status, 'busy', '讀不到不亂改')
})

test('核心：沒有 localWindows（手機）照舊只看名單', async t => {
  const core = new AsnCore({ transport: stub(), store: memStore(), selfNode: 'T', windowName: 'T-ASN' })
  t.after(() => core.stop())
  await core.start()
  assert.equal(core.snapshot().friends.find(f => f.id === fid('T', '甲')).status, 'busy')
})
