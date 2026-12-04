// 關閉視窗／換班接手之後，本機名單不留殘影：本機現讀曾經看到、這次不見的視窗，立刻轉離線（不等後台下一輪名單）。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { AsnCore } from '../../ui/lib/core/core.mjs'
import { overlayLocal } from '../../ui/lib/partner/local-status.mjs'
import { memStore } from '../helpers.mjs'
import { PID, fid, withCodes } from '../fake-relay.mjs'

// 好友的鍵是「節點/代號」（#2479）：fr 用名字造一個帶代號的好友，lw 造一筆本機現讀的視窗（Rust 的 local_windows 會帶 partner_id）
const fr = (name, node, status, extra = {}) => { const id = fid(node, name); return [id, { id, node, partnerId: PID(node, name), agent: name, nick: name, status, psm: 'asn', contextPct: null, ...extra }] }
const lw = (name, extra = {}) => ({ name, partner_id: PID('T', name), ...extra })

test('overlayLocal：本機曾經讀到、這次不見的視窗（名單還說在線）→ 立刻離線；沒讀到過的、別台的、非 claude 引擎的不動', () => {
  const m = new Map([
    fr('甲', 'T', 'online', { engine: 'claude', contextPct: 50 }),
    fr('乙', 'T', 'busy', { engine: 'claude' }),
    fr('回信', 'T', 'online', { engine: 'claude' }),
    fr('丙', 'T', 'online', { engine: 'gemini' }),
    fr('丁', 'W', 'online', { engine: 'claude' }),
  ])
  // 本機之前讀到過的視窗記的是夥伴代號（本機名字也會記，給還沒帶代號的視窗用）
  for (const seen of [new Set(['甲', '乙', '丙', '丁'].map(n => PID('T', n))), new Set(['甲', '乙', '丙', '丁'])]) {
    const next = overlayLocal(m, 'T', [lw('乙', { status: 'busy' })], new Map(), seen)
    assert.equal(next.get(fid('T', '甲')).status, 'offline')
    assert.equal(next.get(fid('T', '甲')).contextPct, null)
    assert.equal(next.get(fid('T', '乙')).status, 'busy')
    assert.equal(next.get(fid('T', '回信')).status, 'online', '本機從沒讀到過的不當成已關閉（收發室自動回信不在 sessions 裡）')
    assert.equal(next.get(fid('T', '丙')).status, 'online', '其他引擎的條目不在 sessions 裡')
    assert.equal(next.get(fid('W', '丁')).status, 'online', '別台的不動')
    const all = overlayLocal(m, 'T', [], new Map(), seen)
    assert.equal(all.get(fid('T', '乙')).status, 'offline', '最後一個視窗也關了')
  }
  assert.equal(overlayLocal(m, 'T', [], new Map(), new Set()), null, '從沒讀到過任何視窗＝照舊')
})

test('核心：關閉視窗後，本機一讀不到它就轉離線（不等後台）；讀失敗不算關閉；同名重開又回線上', async t => {
  const mem = [withCodes({ id: 'T', agents: [{ name: 'T-ASN', status: 'idle' }, { name: '甲', status: 'idle', engine: 'claude' }, { name: '乙', status: 'idle', engine: 'claude' }] })]
  let local = [lw('甲', { status: 'idle' }), lw('乙', { status: 'idle' })]
  const transport = {
    list: async () => ({ members: mem }), inbox: async () => ({ messages: [] }), ack: async () => ({}),
    localWindows: async () => { if (local === 'fail') throw new Error('讀不到'); return local },
  }
  const core = new AsnCore({ transport, store: memStore(), selfNode: 'T', windowName: 'T-ASN', localMs: 0 })
  t.after(() => core.stop())   // 中途斷言失敗也要停掉計時器，測試行程才收得掉
  await core.start()
  const get = id => core.snapshot().friends.find(f => f.id === id)
  assert.equal(get(fid('T', '甲')).status, 'online')
  local = 'fail'
  await core.refreshLocal()
  assert.equal(get(fid('T', '甲')).status, 'online', '讀失敗不算關閉')
  local = [lw('乙', { status: 'idle' })]
  await core.refreshLocal()
  assert.equal(get(fid('T', '甲')).status, 'offline')
  assert.equal(get(fid('T', '乙')).status, 'online')
  let redraws = 0
  core.on('state', () => redraws++)
  await core.refreshLocal()
  assert.equal(redraws, 0, '已經標成離線的，下一次本機讀不到不再重畫')
  local = [lw('甲', { status: 'idle' }), lw('乙', { status: 'idle' })]
  await core.refreshLocal()   // 只靠本機現讀，不重拉名單
  assert.equal(get(fid('T', '甲')).status, 'online')
})

test('overlayLocal：看名單給的 backendStatus 決定要不要蓋；名單說離線的不蓋，本機誤判離線（backendStatus 仍在線）的蓋回來', () => {
  const m = new Map([
    fr('甲', 'T', 'offline', { engine: 'claude', backendStatus: 'offline' }),
    fr('乙', 'T', 'online', { engine: 'claude', backendStatus: 'offline' }),
    fr('丙', 'T', 'offline', { engine: 'claude', backendStatus: 'online' }),
  ])
  const locals = ['甲', '乙', '丙'].map(name => lw(name, { status: 'busy' }))
  const next = overlayLocal(m, 'T', locals, new Map(), new Set())
  assert.equal(next.get(fid('T', '甲')).status, 'offline')
  assert.equal(next.get(fid('T', '乙')).status, 'online', 'backendStatus 是離線：本機的值不覆寫')
  assert.equal(next.get(fid('T', '丙')).status, 'busy')
  assert.equal(next.get(fid('T', '丙')).backendStatus, 'online')
})

test('核心：本機出現名單上沒有的名字就催一次重拉名單；同一個名字不重複催；剛拉完名單那次不催', async t => {
  const mem = [withCodes({ id: 'T', agents: [{ name: 'T-ASN', status: 'idle' }, { name: '甲', status: 'idle', engine: 'claude' }] })]
  let local = [lw('甲', { status: 'idle' })]
  const transport = { list: async () => ({ members: mem }), inbox: async () => ({ messages: [] }), ack: async () => ({}), localWindows: async () => local }
  const core = new AsnCore({ transport, store: memStore(), selfNode: 'T', windowName: 'T-ASN', localMs: 0 })
  t.after(() => core.stop())
  await core.start()
  let soon = 0
  core.refreshRosterSoon = () => { soon++ }
  await core.refreshLocal()
  assert.equal(soon, 0, '名單上有的不催')
  local = [...local, lw('丁', { status: 'idle' })]
  await core.refreshLocal()
  assert.equal(soon, 1)
  await core.refreshLocal()
  assert.equal(soon, 1, '同一個名字不每 2 秒催一次')
  local = [...local, lw('戊', { status: 'idle' })]
  await core.refreshRoster()
  await core.refreshLocal()
  assert.equal(soon, 1, '剛拉過名單還是沒有：不催')
  local = [lw('甲', { status: 'idle' })]
  await core.refreshLocal()
  local = [...local, lw('丁', { status: 'idle' })]
  await core.refreshLocal()
  assert.equal(soon, 2, '不見之後再出現算新的')
})

test('核心：名單已經沒有、只剩離線歷史列的舊名重開，也催重拉名單', async t => {
  const old = { name: '丁', status: 'idle', engine: 'claude' }
  const mem = agents => [withCodes({ id: 'T', agents: [{ name: 'T-ASN', status: 'idle' }, { name: '甲', status: 'idle', engine: 'claude' }, ...agents] })]
  let members = mem([old])
  let local = [lw('甲', { status: 'idle' })]
  const transport = { list: async () => ({ members }), inbox: async () => ({ messages: [] }), ack: async () => ({}), localWindows: async () => local }
  const core = new AsnCore({ transport, store: memStore(), selfNode: 'T', windowName: 'T-ASN', localMs: 0 })
  t.after(() => core.stop())
  await core.start()
  core.logs.set(fid('T', '丁'), [{ id: 'x1', dir: 'in', text: '嗨', at: 1 }])   // 聊過：名單拿掉它之後仍留一列離線
  members = mem([])
  await core.refreshRoster()
  assert.equal(core.snapshot().friends.find(f => f.id === fid('T', '丁'))?.status, 'offline', '前提：歷史列還在、是離線')
  let soon = 0
  core.refreshRosterSoon = () => { soon++ }
  local = [...local, lw('丁', { status: 'idle' })]
  await core.refreshLocal()
  assert.equal(soon, 1)
})
