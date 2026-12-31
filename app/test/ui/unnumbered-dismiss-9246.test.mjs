import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { AsnCore } from '../../ui/lib/core/core.mjs'
import { buildLocalNotices, createLocalNoticeStore } from '../../ui/lib/notice/notice-local.mjs'
import { startFakeRelay, withCodes } from '../fake-relay.mjs'
import { httpTransport, memStore } from '../helpers.mjs'

const NAME = 'T-ASN'
const pid = n => `p_${String(n).repeat(20)}`
const members = (wAgents, vAgents = null) => [
  { id: 'T', agents: [{ name: NAME, status: 'idle', cwd_label: 'asn' }] },
  ...(wAgents === null ? [] : [{ id: 'W', agents: wAgents }]),
  ...(vAgents === null ? [] : [{ id: 'V', agents: vAgents }]),
].map(withCodes)
const openCore = async (relay) => {
  const core = new AsnCore({ transport: httpTransport(relay.url, NAME), store: memStore(), selfNode: 'T', windowName: NAME, isChatVisible: async () => false, pollMs: 60_000, rosterMs: 60_000 })
  const saved = new Map()
  const store = createLocalNoticeStore({ storage: { getItem: k => saved.get(k) ?? null, setItem: (k, v) => void saved.set(k, String(v)) } })
  const sync = () => {
    const s = core.snapshot()
    store.prune({ numberedList: core.rosterLoaded === true ? s.friends.filter(f => f.partnerId && f.status !== 'offline').map(f => ({ node: f.node, name: f.agent })) : null, unnumberedList: core.rosterLoaded === true ? (s.unnumberedList ?? []) : null })
    return buildLocalNotices({ unnumberedList: s.unnumberedList, dismissed: store.st })
  }
  await core.start()
  return { core, store, sync }
}
const unnumbered = [{ name: 'W-沒代號', status: 'idle', cwd_label: 'e', partner_id: null }]

test('_9246_關掉後那台斷線再回來同一批_不再提醒_拿到編號後又沒編號才再提醒', async () => {
  const relay = await startFakeRelay({ node: 'T', members: members(unnumbered) })
  const core = new AsnCore({ transport: httpTransport(relay.url, NAME), store: memStore(), selfNode: 'T', windowName: NAME, isChatVisible: async () => false, pollMs: 60_000, rosterMs: 60_000 })
  const saved = new Map()
  const store = createLocalNoticeStore({ storage: { getItem: k => saved.get(k) ?? null, setItem: (k, v) => void saved.set(k, String(v)) } })
  const sync = () => {
    const s = core.snapshot()
    store.prune({ numberedList: core.rosterLoaded === true ? s.friends.filter(f => f.partnerId && f.status !== 'offline').map(f => ({ node: f.node, name: f.agent })) : null, unnumberedList: core.rosterLoaded === true ? (s.unnumberedList ?? []) : null })
    return buildLocalNotices({ unnumberedList: s.unnumberedList, dismissed: store.st })
  }
  try {
  await core.start()
  const [row] = sync()
  assert.ok(row, '前提：沒編號先跳通知')
  store.dismiss(row)
  assert.deepEqual(sync(), [], '關掉後同一批不再跳')

  relay.members = members(null)
  await core.refreshRoster()
  assert.deepEqual(core.snapshot().unnumberedList, [], '前提：那台斷線，清單空了')
  assert.deepEqual(sync(), [])
  relay.members = members(unnumbered)
  await core.refreshRoster()
  assert.deepEqual(sync(), [], '斷線回來還是同一批：不再提醒')

  relay.members = members([...unnumbered, { name: 'W-另一位沒代號', status: 'idle', cwd_label: 'f', partner_id: null }])
  await core.refreshRoster()
  assert.equal(sync().length, 1, '多一位新的：照舊再提醒')
  store.dismiss(sync()[0])

  relay.members = members([{ name: 'W-沒代號', status: 'idle', cwd_label: 'e', partner_id: pid(1) }, { name: 'W-另一位沒代號', status: 'idle', cwd_label: 'f', partner_id: pid(2) }])
  await core.refreshRoster()
  assert.deepEqual(sync(), [], '拿到編號在線：通知消失')
  relay.members = members(unnumbered)
  await core.refreshRoster()
  assert.equal(sync().length, 1, '修好後又沒編號：照舊再提醒')
  } finally { await core.stop(); await relay.close() }
})

test('_9246_跨台先後關掉_W斷線期間V新增並關掉_W回來不再跳', async () => {
  const wTwo = [{ name: 'W-甲', status: 'idle', cwd_label: 'e', partner_id: null }, { name: 'W-乙', status: 'idle', cwd_label: 'f', partner_id: null }]
  const vOne = [{ name: 'V-丙', status: 'idle', cwd_label: 'g', partner_id: null }]
  const relay = await startFakeRelay({ node: 'T', members: members(wTwo) })
  const { core, store, sync } = await openCore(relay)
  try {
    store.dismiss(sync()[0])
    assert.deepEqual(sync(), [], '前提：W 兩位關掉後不再跳')
    relay.members = members(null, vOne)
    await core.refreshRoster()
    assert.equal(sync().length, 1, '前提：W 斷線期間 V 多一位新的，要提醒')
    store.dismiss(sync()[0])
    relay.members = members(wTwo, vOne)
    await core.refreshRoster()
    assert.deepEqual(sync(), [], 'W 回來還是先前關掉的同一批：不再提醒')
  } finally { await core.stop(); await relay.close() }
})

test('_9246_同台同名一位有編號一位沒編號_關掉後不再跳', async () => {
  const sameName = [{ name: 'W-同名', status: 'idle', cwd_label: 'e', partner_id: pid(3) }, { name: 'W-同名', status: 'idle', cwd_label: 'f', partner_id: null }]
  const relay = await startFakeRelay({ node: 'T', members: members(sameName) })
  const { core, store, sync } = await openCore(relay)
  try {
    assert.equal(core.snapshot().unnumberedList.length, 1, '前提：同名沒編號那位在沒編號清單裡')
    store.dismiss(sync()[0])
    assert.deepEqual(sync(), [], '關掉後同名有編號那位在線也不能把記錄清掉')
    await core.refreshRoster()
    assert.deepEqual(sync(), [], '再同步一次還是不跳')
  } finally { await core.stop(); await relay.close() }
})

test('_9246_接線守門_畫面拿帶編號在線名單清記錄', () => {
  const src = readFileSync(new URL('../../ui/pages/list/core-roster.mjs', import.meta.url), 'utf8')
  assert.match(src, /numberedList: core\.rosterLoaded === true \? s\.friends\.filter\(f => f\.partnerId && f\.status !== 'offline'\)/)
  assert.match(src, /unnumberedList: core\.rosterLoaded === true \? \(s\.unnumberedList \?\? \[\]\) : null/)
})
