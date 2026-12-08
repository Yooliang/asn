// asn#3015：名單每同步一次，AsnCore.snapshot() 就給一份全新的夥伴物件；對話窗不能因此重讀本機用量與倉庫名，
// 關掉的夥伴每分鐘都讀不到，同一件事也只記一次。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { AsnCore } from '../../ui/lib/core/core.mjs'
import { USAGE_TICK_MS } from '../../ui/lib/chat/chatpane/pane-usage.mjs'
import { mountComponent } from '../helpers/render.mjs'

const hadVue = Object.getOwnPropertyDescriptor(globalThis, 'Vue')
const probe = mountComponent({ render() { return globalThis.Vue.h('i') } })
globalThis.Vue = probe.Vue
const { ChatPane } = await import('../../ui/lib/chat/chatpane.mjs')
probe.unmount()
if (hadVue) Object.defineProperty(globalThis, 'Vue', hadVue); else delete globalThis.Vue

const settle = async m => { for (let i = 0; i < 6; i++) { await new Promise(r => setTimeout(r, 0)); await m.nextTick() } }
const friendOf = (o = {}) => ({ id: 'M1/p1', node: 'M1', agent: 'a', nick: 'a', engine: 'claude', status: 'idle', partnerId: 'p_' + 'a'.repeat(20), usage: null, ...o })
// 真的那支 snapshot：名單同步時夥伴物件就是這樣換新的
const synced = f => AsnCore.prototype.snapshot.call({ friends: new Map([[f.id, f]]), unnumbered: [], nodeOrder: [], nodeNames: {}, nodeFacts: {} }).friends[0]
const mountPane = async (friend, api) => {
  let props
  const m = mountComponent(ChatPane, V => (props = V.reactive({ friend, log: [], noBar: true, selfNode: 'M1', usageApi: api, agentApi: api })))
  await settle(m)
  return { m, set: async f => { props.friend = synced(f); await settle(m) } }
}
const USAGE = { total: 2_000_000, here: 700_000, before: 1_300_000, sub: 0, cache_read: 0, age_s: 5, kept_old: false }

test('#3015 同一位夥伴名單同步換新物件：不重讀本機用量與倉庫名；換了夥伴才讀', async () => {
  const usage = [], repo = []
  const api = { usageGet: async id => { usage.push(id); return USAGE }, partnerRepo: async id => { repo.push(id); return 'owner/repo' } }
  const f = friendOf()
  const { m, set } = await mountPane(f, api)
  try {
    for (let i = 0; i < 5; i++) await set(f)
    assert.deepEqual([usage.length, repo.length], [1, 1], '夥伴沒換就不重讀')
    assert.match(m.find('.usage-tokens b').textContent, /200 萬/, '讀到的數字留著，沒有被清掉')
    const other = friendOf({ id: 'M1/p2', partnerId: 'p_' + 'b'.repeat(20) })
    await set(other)
    assert.deepEqual([usage.at(-1), repo.at(-1), usage.length, repo.length], [other.partnerId, other.partnerId, 2, 2])
    await set({ ...other, status: 'offline' })
    await set(other)
    assert.equal(repo.length, 4, '關掉又開起來（可能換了工作資料夾）：倉庫名再讀')
  } finally { m.unmount() }
})

test('#3015 關掉的夥伴：同步與每分鐘重讀都讀不到，同一個原因只記一次；讀成功後再失敗會再記', async () => {
  const lines = [], ticks = [], realInfo = console.info, realInterval = globalThis.setInterval
  console.info = (...a) => lines.push(a.join(' '))
  globalThis.setInterval = (fn, ms, ...a) => (ms === USAGE_TICK_MS ? (ticks.push(fn), 0) : realInterval(fn, ms, ...a))
  let gone = true, reads = 0
  const api = { usageGet: async () => { reads++; if (gone) throw new Error('找不到這位夥伴，可能已經關閉'); return USAGE } }
  const f = friendOf({ status: 'offline' })
  const logged = () => lines.filter(l => l.includes('讀本機用量失敗')).length
  let pane
  try {
    pane = await mountPane(f, api)
    const tick = async () => { ticks.forEach(fn => fn()); await settle(pane.m) }
    for (let i = 0; i < 3; i++) { await pane.set(f); await tick() }
    assert.equal(reads, 4, '掛上讀一次、之後只有每分鐘那一次')
    assert.equal(logged(), 1)
    gone = false; await tick()
    gone = true; await tick()
    assert.equal(logged(), 2, '中間讀到過，再讀不到是新的一件事')
  } finally { pane?.m.unmount(); console.info = realInfo; globalThis.setInterval = realInterval }
})
