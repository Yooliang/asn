import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { AsnCore } from '../../ui/lib/core/core.mjs'
import { buildLocalNotices, createLocalNoticeStore } from '../../ui/lib/notice/notice-local.mjs'
import { startFakeRelay } from '../fake-relay.mjs'
import { httpTransport, memStore } from '../helpers.mjs'

const NAME = 'T-ASN'
const NINE = [...'甲乙丙丁戊己庚辛壬']
const pid = i => `p_${String(i + 1).padStart(20, '0')}`
const row = (name, i, numbered) => ({ name, status: 'idle', cwd_label: null, engine: null, kind: 'window', receivable: true, partner_id: numbered ? pid(i) : null })
const listed = (names, { numbered = false, online = true } = {}) => {
  const rows = names.map((n, i) => ({ ...row(n, i, numbered), online }))
  return [
    { id: 'T', name: '辦公室', online: true, agents: [] },
    { id: 'H', name: '主機', online, agents: online ? rows : [], offline_agents: online ? [] : rows.map(r => ({ ...r, status: 'offline' })) },
  ]
}
const prefs = () => { const m = new Map(); return { getItem: k => m.get(k) ?? null, setItem: (k, v) => void m.set(k, String(v)) } }

async function open(t) {
  const relay = await startFakeRelay({ members: listed(NINE) })
  const core = new AsnCore({ transport: httpTransport(relay.url, NAME), store: memStore(), selfNode: 'T', windowName: NAME, pollMs: 60_000, rosterMs: 60_000 })
  const store = createLocalNoticeStore({ storage: prefs() })
  t.after(async () => { await core.stop(); await relay.close() })
  await core.start()
  const seen = async members => {
    if (members) { relay.members = members; await core.refreshRoster() }
    const s = core.snapshot()
    store.prune({ unnumberedList: s.unnumberedList, friends: s.friends })
    return buildLocalNotices({ unnumberedList: s.unnumberedList, nodeNames: s.nodeNames, dismissed: store.st })
  }
  const [first] = await seen()
  assert.equal(first?.title, '有 9 位夥伴暫時不在名單上', '前提：沒有編號的九位要出一則')
  store.dismiss(first)
  assert.deepEqual(await seen(), [], '前提：按了關掉就不見')
  return seen
}

test('_9246_關掉後那台斷線再回來_還是同一批_不再提醒', async t => {
  const seen = await open(t)
  assert.deepEqual(await seen(listed(NINE, { online: false })), [], '斷線時沒有在線的，不出')
  assert.deepEqual(await seen(listed(NINE)), [], '回來還是同一批')
})

test('_9246_關掉後先回來一部分再全部回來_不再提醒', async t => {
  const seen = await open(t)
  assert.deepEqual(await seen(listed(NINE.slice(0, 4))), [])
  assert.deepEqual(await seen(listed(NINE)), [])
})

test('_9246_關掉後名單有一次讀回空的_不再提醒', async t => {
  const seen = await open(t)
  assert.deepEqual(await seen([]), [])
  assert.deepEqual(await seen(listed(NINE)), [])
})

test('_9246_關掉後拿到編號在線_之後又沒有編號_照舊再提醒', async t => {
  const seen = await open(t)
  assert.deepEqual(await seen(listed(NINE, { numbered: true })), [], '有編號就回到名單，不出')
  assert.equal((await seen(listed(NINE))).length, 1, '修好後又壞了：要再提醒')
})

test('_9246_關掉後斷線再回來多了新的一位_照舊再提醒', async t => {
  const seen = await open(t)
  await seen(listed(NINE, { online: false }))
  const [again] = await seen(listed([...NINE, '新的一位']))
  assert.ok(again?.text.includes('新的一位'))
})

test('_9246_畫面把夥伴清單一起交給清記錄的那一步', () => {
  const src = readFileSync(new URL('../../ui/pages/list/core-roster.mjs', import.meta.url), 'utf8')
  assert.match(src, /localDismiss\.prune\(\{[^}]*unnumberedList: unnumberedList\.value, friends: s\.friends \}\)/)
})
