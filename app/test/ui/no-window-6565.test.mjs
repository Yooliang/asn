import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { mountComponent } from '../helpers/render.mjs'
import { barSlots } from '../../ui/lib/chat/actionbar.mjs'
import { noWindowWhy } from '../../ui/lib/partner/partner-ops.mjs'
import { buildFriends } from '../../ui/lib/roster/roster.mjs'

const probe = mountComponent({ render() { return globalThis.Vue.h('i') } })
const hadVue = Object.getOwnPropertyDescriptor(globalThis, 'Vue')
globalThis.Vue = probe.Vue
const { ChatPane } = await import('../../ui/lib/chat/chatpane.mjs')
after(() => {
  probe.unmount()
  if (hadVue) Object.defineProperty(globalThis, 'Vue', hadVue); else delete globalThis.Vue
})

const PID = 'p_00000000000000000004'
const rosterFriend = (engine, node = {}) => buildFriends([{ id: 'N', name: '大機', agents: [{ name: '小乙', partner_id: PID, engine, status: 'idle' }], ...node }], { selfNode: 'SELF' })[0]
const CLOUD = { kind: 'cloud', name: '雲端代理' }
const API = { authStatus: async () => ({ signed_in: true }), launchers: async () => ({ machines: [] }), partnerOps: async () => ({ ops: [] }), agentModels: async () => ({ models: null }) }
const tick = async m => { for (let i = 0; i < 6; i++) { await new Promise(done => setTimeout(done, 0)); await m.nextTick() } }

async function termButton(friend, extra = {}) {
  const asked = []
  const hub = { readyFor: async () => {}, subscribe: () => () => {} }
  const m = mountComponent(ChatPane, V => V.reactive({ friend, log: [], active: true, selfNode: 'SELF', agentApi: API, eventHub: hub, termViewApi: { notices: async () => [] }, remoteViewApi: { available: async node => { asked.push(node); return true }, start: async () => ({ id: 'v1', expires_s: 600 }), pause: async () => {}, stop: async () => {} }, remoteInputApi: { start: async () => ({}), send: async () => {}, stop: async () => {} }, ...extra }), { globals: { emo: s => s } })
  try {
    await tick(m)
    const btn = m.find('[data-slot="window"]')
    return { label: btn?.textContent.trim(), off: btn?.getAttribute('aria-disabled') === 'true', why: btn?.getAttribute('title') ?? '', asked, phoneSwitch: Boolean(m.find('.m-term-switch')) }
  } finally { m.unmount() }
}

test('#6565 雲端代理沒有視窗：「終端」變灰並寫原因；有視窗的引擎（含 pi）從別台照樣可以按', async () => {
  for (const engine of ['muse', 'claude', 'agent']) {
    const seen = await termButton(rosterFriend(engine, CLOUD))
    assert.deepEqual([seen.label, seen.off, seen.why], ['終端', true, '在雲端執行，沒有視窗'], engine)
  }
  for (const engine of ['claude', 'codex', 'pi']) {
    const seen = await termButton(rosterFriend(engine))
    assert.deepEqual([seen.label, seen.off], ['終端', false], engine)
    assert.deepEqual(seen.asked, ['N'], engine)
  }
})

test('#6565 手機：雲端代理沒有「訊息／終端」切換，有視窗的才有', async () => {
  const phone = { noBar: true, phone: true, viewActive: true }
  assert.equal((await termButton(rosterFriend('muse', CLOUD), phone)).phoneSwitch, false)
  assert.equal((await termButton(rosterFriend('pi'), phone)).phoneSwitch, true)
})

test('#6565 沒有視窗的原因只有一份：對話上方那排跟看畫面入口問同一支', () => {
  const cases = [['gemini', {}, '內建通道執行，沒有視窗'], ['grok', {}, '內建通道執行，沒有視窗'], ['muse', CLOUD, '在雲端執行，沒有視窗'], ['pi', {}, ''], ['codex', {}, ''], ['claude', {}, '']]
  for (const [engine, node, why] of cases) assert.equal(noWindowWhy(rosterFriend(engine, node)), why, engine)
  const slot = barSlots(rosterFriend('muse', CLOUD), { selfNode: 'N', ops: { loaded: true, signedIn: true } }).find(s => s.key === 'window')
  assert.deepEqual([slot.ok, slot.reason], [false, '在雲端執行，沒有視窗'])
})
