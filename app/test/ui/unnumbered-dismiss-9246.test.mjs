import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { AsnCore } from '../../ui/lib/core/core.mjs'
import { buildLocalNotices, createLocalNoticeStore } from '../../ui/lib/notice/notice-local.mjs'
import { startFakeRelay, withCodes } from '../fake-relay.mjs'
import { httpTransport, memStore } from '../helpers.mjs'

const NAME = 'T-ASN'
const pid = n => `p_${String(n).repeat(20)}`
const members = (wAgents) => [
  { id: 'T', agents: [{ name: NAME, status: 'idle', cwd_label: 'asn' }] },
  ...(wAgents === null ? [] : [{ id: 'W', agents: wAgents }]),
].map(withCodes)
const unnumbered = [{ name: 'W-沒代號', status: 'idle', cwd_label: 'e', partner_id: null }]

test('_9246_關掉後那台斷線再回來同一批_不再提醒_拿到編號後又沒編號才再提醒', async () => {
  const relay = await startFakeRelay({ node: 'T', members: members(unnumbered) })
  const core = new AsnCore({ transport: httpTransport(relay.url, NAME), store: memStore(), selfNode: 'T', windowName: NAME, isChatVisible: async () => false, pollMs: 60_000, rosterMs: 60_000 })
  const saved = new Map()
  const store = createLocalNoticeStore({ storage: { getItem: k => saved.get(k) ?? null, setItem: (k, v) => void saved.set(k, String(v)) } })
  const sync = () => {
    const s = core.snapshot()
    store.prune({ numberedList: core.rosterLoaded === true ? s.friends.filter(f => f.partnerId && f.status !== 'offline').map(f => ({ node: f.node, name: f.agent })) : null })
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

test('_9246_接線守門_畫面拿帶編號在線名單清記錄', () => {
  const src = readFileSync(new URL('../../ui/pages/list/core-roster.mjs', import.meta.url), 'utf8')
  assert.match(src, /numberedList: core\.rosterLoaded === true \? s\.friends\.filter\(f => f\.partnerId && f\.status !== 'offline'\)/)
})
