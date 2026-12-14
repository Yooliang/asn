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
for (const k of ['window', 'document', 'navigator', 'Node', 'Element', 'HTMLElement', 'Event', 'CustomEvent', 'MouseEvent', 'getComputedStyle']) {
  const v = k === 'window' ? win : win[k]
  Object.defineProperty(globalThis, k, { value: typeof v === 'function' && !/^[A-Z]/.test(k) ? v.bind(win) : v, configurable: true, writable: true })
}
globalThis.Vue = Vue
globalThis.__TAURI__ = { core: { invoke: async cmd => (cmd === 'startup_info' ? { node: 'self', version: 'test' } : null) } }

const { DISMISS_PENDING_KEY, dismissPending, pendingFriend } = await import('../../ui/lib/partner/partner.mjs')
const { buildPartnerMenu } = await import('../../ui/lib/partner/partner-menu.mjs')
const { narrowOpsView } = await import('../../ui/lib/roster/narrow-chat-view.mjs')

const ctx = { signedIn: true, loaded: true, supported: true, machines: { H: { online: true, launcher: true } } }
const pend = () => pendingFriend({ node: 'H', device: '設備H', name: '測試夥伴', profileId: 'codex', mode: 'new', launchDisplay: 'foreground', t0: 1 })

test('#4014 啟動中暫時列右鍵有能按的「移除這一列」，其他管理項目照舊變灰並講原因', () => {
  const rows = buildPartnerMenu(pend(), ctx, 'context')
  const dismiss = rows.find(r => r.key === `p:${DISMISS_PENDING_KEY}`)
  assert.ok(dismiss, '啟動中列要有移除這一列')
  assert.equal(dismiss.label, '移除這一列')
  assert.equal(dismiss.ok, true)
  assert.equal(rows.find(r => r.key === 'p:close').ok, false)
  assert.equal(rows.find(r => r.key === 'p:archive').ok, false)
})

test('#4014 一般夥伴沒有「移除這一列」；手機與管理入口也不放', () => {
  const normal = { node: 'H', agent: '小武', nick: '小武', partnerId: 'p_00000000000000000001', status: 'idle', engine: 'claude' }
  assert.equal(buildPartnerMenu(normal, ctx, 'context').some(r => r.key === `p:${DISMISS_PENDING_KEY}`), false)
  assert.equal(buildPartnerMenu(pend(), ctx, 'panel').some(r => r.key === `p:${DISMISS_PENDING_KEY}`), false)
  assert.equal(buildPartnerMenu(pend(), ctx, 'phone').some(r => r.key === DISMISS_PENDING_KEY), false)
})

test('#4014 電腦窄版「⋯」選單有能按的「移除這一列」；手機與一般夥伴不放', () => {
  const rows = narrowOpsView({ friend: pend(), ctx }).rows
  const dismiss = rows.find(r => r.key === DISMISS_PENDING_KEY)
  assert.ok(dismiss, '電腦窄版啟動中列要有移除這一列')
  assert.equal(dismiss.label, '移除這一列')
  assert.equal(dismiss.ok, true)
  assert.equal(narrowOpsView({ friend: pend(), ctx, isPhone: true }).rows.some(r => r.key === DISMISS_PENDING_KEY), false, '手機沒有這台電腦的暫時列，不放')
  const normal = { node: 'H', agent: '小武', nick: '小武', partnerId: 'p_00000000000000000001', status: 'idle', engine: 'claude' }
  assert.equal(narrowOpsView({ friend: normal, ctx }).rows.some(r => r.key === DISMISS_PENDING_KEY), false, '一般夥伴不放')
})

test('#4014 移除只拿掉那一列，其他啟動中列留著', () => {
  const a = pend(), b = pend()
  assert.deepEqual(dismissPending([a, b], a.id), [b])
  assert.deepEqual(dismissPending([a], '不存在'), [a])
  assert.deepEqual(dismissPending(null, a.id), [])
})

const menu = await import('../../ui/pages/list/buddy-menu.mjs')
const { launchPending } = await import('../../ui/pages/list/launch-state.mjs')

test('#4014 分派：點「移除這一列」真的拿掉啟動中列，不掉進操作對話框', () => {
  const a = pend(), b = pend()
  launchPending.value = [a, b]
  menu.buddyMenuFriend.value = a
  Object.assign(menu.opDlg, { open: false, op: '', friend: null, item: null })
  menu.openPartnerOp({ key: DISMISS_PENDING_KEY, ok: true, reason: '' })
  assert.deepEqual(launchPending.value, [b], '只拿掉點的那一列')
  assert.equal(menu.opDlg.open, false, '不能掉進操作對話框')
})

test('#4014 窄版分派：照「⋯」選單那列的代號送出，真的拿掉啟動中列', () => {
  const a = pend(), b = pend()
  launchPending.value = [a, b]
  const row = narrowOpsView({ friend: a, ctx }).rows.find(r => r.key === DISMISS_PENDING_KEY)
  assert.ok(row, '窄版選單要有移除這一列')
  Object.assign(menu.opDlg, { open: false, op: '', friend: null, item: null })
  menu.openPartnerOpFor(a, row.key)
  assert.deepEqual(launchPending.value, [b], '只拿掉點的那一列')
  assert.equal(menu.opDlg.open, false, '不能掉進操作對話框')
})

test('#4014 分派守門：不是啟動中列誤送移除代號，不會拿掉任何列', () => {
  const a = pend()
  launchPending.value = [a]
  menu.buddyMenuFriend.value = { id: a.id, node: 'H', agent: '小武', nick: '小武', partnerId: 'p_00000000000000000001', status: 'idle', engine: 'claude' }
  Object.assign(menu.opDlg, { open: false, op: '', friend: null, item: null })
  menu.openPartnerOp({ key: DISMISS_PENDING_KEY, ok: true, reason: '' })
  assert.deepEqual(launchPending.value, [a], '一般夥伴不能被移除這一列拿掉')
  Object.assign(menu.opDlg, { open: false, op: '', friend: null, item: null })
  launchPending.value = []
})
