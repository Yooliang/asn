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
for (const k of ['window', 'document', 'navigator', 'Node', 'Element', 'HTMLElement', 'SVGElement', 'Event', 'CustomEvent', 'MouseEvent', 'getComputedStyle']) {
  const v = k === 'window' ? win : win[k]
  Object.defineProperty(globalThis, k, { value: typeof v === 'function' && !/^[A-Z]/.test(k) ? v.bind(win) : v, configurable: true, writable: true })
}
globalThis.Vue = Vue
globalThis.__TAURI__ = { core: { invoke: async cmd => (cmd === 'startup_info' ? { node: 'self', version: 'test' } : null) } }

const menu = await import('../../ui/pages/list/buddy-menu.mjs')
const { INVITE_GUEST_WHY } = await import('../../ui/lib/rooms/groups.mjs')
const { PROJECT_MOVE_LABEL } = await import('../../ui/lib/roster/project-menu.mjs')
const { isProjectChat } = await import('../../ui/lib/roster/projects.mjs')
const html = fs.readFileSync(new URL('../../ui/pages/list/list.html', import.meta.url), 'utf8')
const template = /<ul class="[^"]*room-menu" v-if="roomMenu"[\s\S]*?<\/ul>/.exec(html)[0]

async function openFor(room) {
  const picked = []
  const root = win.document.createElement('div')
  win.document.body.append(root)
  const app = Vue.createApp({ template, setup: () => ({ ...menu, isProjectChat, PROJECT_MOVE_LABEL, roomMenuPick: k => picked.push(k) }) })
  app.mount(root)
  await menu.openRoomMenu(room, { clientX: 5, clientY: 5 })
  await Vue.nextTick()
  const rowOf = label => [...root.querySelectorAll('[role=menuitem]')].find(b => b.querySelector('.mi-t')?.textContent === label)
  return { picked, rowOf, done: () => { menu.closeRoomMenu(); app.unmount(); root.remove() } }
}

test('對話名單的群組按右鍵：受邀的人「邀請成員」變灰、按了不動，看得到原因', async () => {
  const m = await openFor({ chatId: 'room:g1', name: '財務小組', guest: true })
  try {
    assert.equal(m.rowOf('邀請成員').getAttribute('aria-disabled'), 'true')
    assert.ok(m.rowOf('邀請成員').textContent.includes(INVITE_GUEST_WHY))
    m.rowOf('邀請成員').click(); m.rowOf('成員與設定').click()
    assert.deepEqual(m.picked, ['manage'])
  } finally { m.done() }
})

test('對話名單的群組按右鍵：主持人三項都能按', async () => {
  const m = await openFor({ chatId: 'room:g1', name: '財務小組', guest: false })
  try {
    for (const label of ['邀請成員', '加我的另一個 AI', '成員與設定']) m.rowOf(label).click()
    assert.deepEqual(m.picked, ['invite', 'addai', 'manage'])
  } finally { m.done() }
})
