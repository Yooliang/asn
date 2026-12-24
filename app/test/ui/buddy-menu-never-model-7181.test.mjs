import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import { Window } from 'happy-dom'

const require = createRequire(import.meta.url)
const win = new Window({ url: 'http://localhost/' })
const Vue = new Function('window', 'document', 'navigator', `${fs.readFileSync(require.resolve('vue/dist/vue.global.prod.js'), 'utf8')}\nreturn Vue`)(win, win.document, win.navigator)
for (const name of ['setInterval', 'setTimeout']) {
  const real = globalThis[name]
  globalThis[name] = (...a) => { const t = real(...a); t.unref?.(); return t }
}
for (const k of ['window', 'document', 'navigator', 'Node', 'Element', 'HTMLElement', 'Event', 'CustomEvent', 'MouseEvent', 'getComputedStyle']) {
  const v = k === 'window' ? win : win[k]
  Object.defineProperty(globalThis, k, { value: typeof v === 'function' && !/^[A-Z]/.test(k) ? v.bind(win) : v, configurable: true, writable: true })
}
globalThis.Vue = Vue
const answers = {
  startup_info: { node: 'self', version: 'test' },
  model_switch_query: { ok: true, canSwitch: true, idle: true, model: null, pid: 7, sessionId: 's-1' },
}
globalThis.__TAURI__ = { core: { invoke: async cmd => answers[cmd] ?? null } }

const menu = await import('../../ui/pages/list/buddy-menu.mjs')
const { info } = await import('../../ui/pages/list/startup-prefs.mjs')
const { withActivity } = await import('../../ui/lib/roster/activity.mjs')

answers.auth_status = { signed_in: true }

const settle = async () => { for (let i = 0; i < 5; i++) await new Promise(r => setImmediate(r)) }
async function rows(extra) {
  const friend = withActivity([{ id: 'p-1', partnerId: 'p-1', nick: '甲', agent: '甲', status: 'online', node: info.node, ...extra }], new Map())[0]
  await menu.openBuddyMenu(friend, { clientX: 1, clientY: 1 })
  await settle()
  const model = menu.buddySlots.value?.model ?? null
  const out = { model, items: menu.buddyOpItems.value.map(i => ({ key: i.key, ok: i.ok })), notes: menu.buddyMenuView.value.notes }
  menu.closeBuddyMenu()
  return out
}

for (const [who, extra] of [
  ['Codex', { engine: 'codex' }],
  ['雲端代理', { engine: 'cloud', cloudNode: true }],
]) {
  test(`#7181 右鍵選單：${who} 沒有任何灰掉的項目，也不列「切換模型」`, async () => {
    const r = await rows(extra)
    assert.equal(r.model, null, '永遠不能切換模型就不列')
    assert.ok(r.items.length > 0, '封存還在')
    assert.deepEqual(r.items.filter(i => !i.ok), [])
    assert.deepEqual(r.notes, [])
  })
}

test('#7181 右鍵選單：Claude 視窗與內建通道的夥伴照舊有「切換模型」；視窗在另一台的留灰字說原因', async () => {
  assert.equal((await rows({ engine: 'claude' })).model?.ok, true)
  assert.notEqual((await rows({ engine: 'gemini', kind: 'acp' })).model, null)
  const far = await rows({ engine: 'claude', node: 'other' })
  assert.equal(far.model?.ok, false)
  assert.match(far.model.reason, /另一台/)
})

test('#7181 名單頁的「切換模型」那一列跟著 buddySlots 出現', () => {
  const html = fs.readFileSync(new URL('../../ui/pages/list/list.html', import.meta.url), 'utf8')
  assert.match(html, /<template v-if="buddySlots">\s*<li v-if="!buddyModelOp" class="model-sub">/)
})
