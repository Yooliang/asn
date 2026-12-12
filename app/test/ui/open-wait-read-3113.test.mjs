import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import { Window } from 'happy-dom'

const require = createRequire(import.meta.url)
const win = new Window({ url: 'http://localhost/' })
const Vue = new Function('window', 'document', 'navigator', `${fs.readFileSync(require.resolve('vue/dist/vue.global.prod.js'), 'utf8')}\nreturn Vue`)(win, win.document, win.navigator)
const realSetInterval = globalThis.setInterval
const realSetTimeout = globalThis.setTimeout
globalThis.setInterval = (fn, ms) => { const t = realSetInterval(fn, ms); t.unref?.(); return t }
globalThis.setTimeout = (fn, ms, ...a) => { const t = realSetTimeout(fn, ms, ...a); t.unref?.(); return t }
for (const k of ['window', 'document', 'navigator', 'location', 'localStorage', 'Node', 'Element', 'HTMLElement', 'Event', 'CustomEvent', 'MouseEvent', 'getComputedStyle', 'addEventListener', 'removeEventListener']) {
  const v = k === 'window' ? win : win[k]
  Object.defineProperty(globalThis, k, { value: typeof v === 'function' && !/^[A-Z]/.test(k) ? v.bind(win) : v, configurable: true, writable: true })
}
globalThis.Vue = Vue
globalThis.__TAURI__ = {
  core: { invoke: async cmd => (cmd === 'startup_info' ? { node: 'self', version: 'test' } : null) },
  event: { listen: async () => () => {}, emit: async () => {} },
}

const { core, friends, ui } = await import('../../ui/pages/list/core-roster.mjs')
await import('../../ui/pages/list/chat-open.mjs')
const { launchPending } = await import('../../ui/pages/list/launch-state.mjs')
const { pendingFriend } = await import('../../ui/lib/partner/partner.mjs')

const read = []
let focused = false
win.document.hasFocus = () => focused
core.markRead = id => { read.push(id) }
core.syncHistory = async () => {}

const real = { id: 'self/p_0123456789abcdef0123', node: 'self', agent: '小皮', nick: '小皮', partnerId: 'p_0123456789abcdef0123', status: 'online' }
const OTHER = 'self/p_aaaaaaaaaaaaaaaaaaaa'

async function handover({ tabs, roster }) {
  const pend = pendingFriend({ node: 'self', device: 'PC', name: '小皮', profileId: 'pi', mode: 'local', launchDisplay: 'foreground', t0: 1 })
  launchPending.value = [pend]
  await Vue.nextTick()
  ui.mode = 'merged'
  ui.tabs = tabs(pend.id)
  ui.active = pend.id
  await Vue.nextTick()
  friends.value = roster
  await Vue.nextTick()
  assert.equal(friends.value.length, roster.length, '名單在暫時列消失前要還在')
  read.length = 0
  launchPending.value = []
  await Vue.nextTick()
  return pend.id
}

const CASES = [
  { name: '暫時列原地換成夥伴分頁', tabs: id => [OTHER, id], roster: [real], after: [OTHER, real.id], active: real.id },
  { name: '夥伴分頁本來就開著：收掉暫時列分頁、切到那一頁', tabs: id => [real.id, OTHER, id], roster: [real], after: [real.id, OTHER], active: real.id },
  { name: '開不起來：收掉暫時列分頁、回到旁邊那一頁', tabs: id => [OTHER, id], roster: [], after: [OTHER], active: OTHER },
]

for (const c of CASES) {
  for (const watching of [true, false]) {
    test(`#3113 ${c.name}，${watching ? '人在看這扇窗就標已讀' : '視窗沒焦點就不標已讀'}`, async () => {
      focused = watching
      const pendId = await handover(c)
      assert.ok(!ui.tabs.includes(pendId), ui.tabs.join())
      assert.deepEqual([...ui.tabs], c.after)
      assert.equal(ui.active, c.active)
      assert.deepEqual(read, watching ? [c.active] : [])
    })
  }
}
