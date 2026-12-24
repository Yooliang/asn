import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { mountComponent } from '../helpers/render.mjs'
import { ASKING, SIX_SCENES, sixMembers } from '../smoke/probes/sixScenes.mjs'
import { waitTone } from '../../ui/lib/notice/ask-box.mjs'
import { overlayPresence } from '../../ui/lib/partner/presence-status.mjs'
import { stuckNote, warnKindOf } from '../../ui/lib/partner/partner-status.mjs'
import { statusGroupOf } from '../../ui/lib/roster/activity.mjs'
import { buildFriends } from '../../ui/lib/roster/roster.mjs'
import { statusNote } from '../../ui/lib/roster/tabs.mjs'

const probe = mountComponent({ render() { return globalThis.Vue.h('i') } })
const hadVue = Object.getOwnPropertyDescriptor(globalThis, 'Vue')
globalThis.Vue = probe.Vue
const { AsnRosterRow } = await import('../../ui/parts/roster-row.mjs')
const { ChatPane } = await import('../../ui/lib/chat/chatpane.mjs')
after(() => {
  probe.unmount()
  if (hadVue) Object.defineProperty(globalThis, 'Vue', hadVue); else delete globalThis.Vue
})

const NOW = Date.parse('2026-12-24T10:00:00Z')
const list = (members = sixMembers(NOW), now = NOW) => buildFriends(members, { selfNode: 'A', selfName: 'A-ASN', now })
const sceneOf = scene => SIX_SCENES.find(s => s.scene === scene)
const pidOf = scene => sceneOf(scene).entry(NOW).partner_id
const rowIn = (friends, scene) => friends.find(f => f.partnerId === pidOf(scene))
const entryIn = scene => sixMembers(NOW)[0].agents.find(a => a.partner_id === pidOf(scene))
const settle = async m => { for (let i = 0; i < 6; i++) { await new Promise(done => setTimeout(done, 0)); await m.nextTick() } }

const shownRow = f => {
  const m = mountComponent(AsnRosterRow, V => V.reactive({ name: f.nick, note: statusNote(f.status) || '', psm: f.psm, tone: waitTone(f), offline: f.status === 'offline' }))
  try { return { text: m.container.textContent, hand: !!m.find('.asn-waithand'), dim: m.find('.buddy').className.includes('offline') } } finally { m.unmount() }
}
const shownChat = async f => {
  const m = mountComponent(ChatPane, V => V.reactive({ friend: f, log: [], active: true, selfNode: 'A', eventHub: { readyFor: async () => {}, subscribe: () => () => {} } }), { globals: { emo: s => s } })
  try { await settle(m); return m.container.textContent } finally { m.unmount() }
}
const check = async (scene, { group, warn, dim = false }) => {
  const f = rowIn(list(), scene), want = sceneOf(scene), row = shownRow(f)
  assert.equal(f.status, want.status)
  assert.ok(row.text.includes(want.note), row.text)
  assert.deepEqual([row.hand, row.dim, statusGroupOf(f), warnKindOf(f.status)], [want.hand, dim, group, warn])
  assert.equal((await shownChat(f)).includes(stuckNote), scene === '久無進度')
  return row
}

test('#6568 有進度：忙碌，不說可能停住了', () => check('有進度', { group: 'busy', warn: 'status' }))

test('#6568 久無進度：可能停住了，打開對話有一行說可以做什麼', () => check('久無進度', { group: 'busy', warn: 'stuck' }))

test('#6568 等核准：舉手、排進待處理；名單的忙閒還是忙碌也一樣', async () => {
  const row = await check('等核准', { group: 'pending', warn: 'status' })
  assert.ok(row.text.includes(ASKING))
})

test('#6568 讀取失敗：狀態不明，不當成線上、忙碌或停住', async () => {
  await check('讀取失敗', { group: 'idle', warn: null })
  const [m] = sixMembers(NOW), bad = entryIn('讀取失敗')
  for (const status of ['', null, undefined, '沒登記的字']) assert.equal(rowIn(list([{ ...m, agents: [{ ...bad, status }] }]), '讀取失敗').status, 'unknown', String(status))
})

test('#6568 離線：變灰、寫離線；離線前很久沒進度也不說停住', async () => {
  await check('離線', { group: 'offline', warn: 'offline', dim: true })
  const [m] = sixMembers(NOW)
  const gone = { ...m, agents: [], offline_agents: [{ ...entryIn('久無進度'), online: false }] }
  assert.equal(rowIn(list([gone]), '久無進度').status, 'offline')
})

test('#6568 多夥伴同時：各顯示各的；其中一位變了，其他人不跟著變', () => {
  const friends = list()
  assert.deepEqual(friends.map(f => f.status).sort(), SIX_SCENES.map(s => s.status).sort())
  const map = new Map(friends.map(f => [f.id, { ...f, backendStatus: f.status, backendNeedsInput: f.needsInput }]))
  const busy = rowIn(friends, '有進度')
  const next = overlayPresence(map, 'A', { joined: true, by_node: { [busy.node]: { [busy.partnerId]: 'i' } } }, NOW)
  const changed = friends.filter(f => next.get(f.id).status !== f.status)
  assert.deepEqual(changed.map(f => [f.partnerId, next.get(f.id).status]), [[busy.partnerId, 'online']])
  const later = list(sixMembers(NOW), NOW + 9 * 60_000)
  assert.deepEqual(friends.filter((f, i) => later[i].status !== f.status).map(f => f.partnerId), [busy.partnerId])
  assert.deepEqual(later.map(f => f.partnerId), friends.map(f => f.partnerId))
})
