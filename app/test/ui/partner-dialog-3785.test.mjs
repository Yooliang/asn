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
for (const k of ['window', 'document', 'navigator', 'location', 'localStorage', 'Node', 'Element', 'HTMLElement', 'SVGElement', 'Text', 'Comment', 'DocumentFragment', 'Event', 'CustomEvent', 'MouseEvent', 'KeyboardEvent', 'getComputedStyle', 'addEventListener', 'removeEventListener']) {
  const v = k === 'window' ? win : win[k]
  Object.defineProperty(globalThis, k, { value: typeof v === 'function' && !/^[A-Z]/.test(k) ? v.bind(win) : v, configurable: true, writable: true })
}
globalThis.Vue = Vue
globalThis.__TAURI__ = {
  core: { invoke: async cmd => (cmd === 'startup_info' ? { node: 'self', version: 'test' } : null) },
  event: { listen: async () => () => {}, emit: async () => {} },
}

const dlg = await import('../../ui/pages/list/partner-dialog.mjs')
const { launchPrefs, remoteLaunchers } = await import('../../ui/pages/list/launch-state.mjs')
const { asnMap } = await import('../../ui/pages/list/core-roster.mjs')
const { AsnDialog } = await import('../../ui/lib/core/dialog.mjs')

const html = fs.readFileSync(new URL('../../ui/pages/list/list.html', import.meta.url), 'utf8')
const remote = (cwd) => ({ profiles: [{ id: 'claude', label: 'Claude' }], cwd_allow: cwd })

test('#3785 選別台設備：資料夾只列那台回報的，不混這台的；換設備時預設跟著換', () => {
  asnMap.value = { dgx: [{ status: 'online' }], mac: [{ status: 'online' }] }
  remoteLaunchers.value = { dgx: remote(['/home/u/proj', '/home/u/docs']), mac: remote(['/Users/u/work']) }
  launchPrefs.recentCwd = ['D:\\Github\\asn', '/home/u/docs', 'C:\\Users\\me\\x']
  dlg.partnerDlg.open = true
  dlg.pickPartnerDevice('dgx')
  assert.equal(dlg.partnerDlg.node, 'dgx')
  assert.deepEqual(dlg.partnerCwdChoices.value, ['/home/u/docs', '/home/u/proj'], '這台用過的 Windows 路徑不進別台的清單')
  assert.equal(dlg.partnerDlg.cwd, '/home/u/docs')
  dlg.pickPartnerDevice('mac')
  assert.deepEqual(dlg.partnerCwdChoices.value, ['/Users/u/work'])
  assert.equal(dlg.partnerDlg.cwd, '/Users/u/work', '預設跟著換到新選的那台')
  dlg.partnerDlg.open = false
})

test('打開對話框就重問一次各台能不能開：沒有預先選好設備時，剛在那台開放的馬上選得到', async () => {
  const real = globalThis.__TAURI__.core.invoke
  let asked = 0
  globalThis.__TAURI__.core.invoke = async (cmd, args) => {
    if (cmd !== 'relay_launchers') return real(cmd, args)
    asked++
    return { launches: [], machines: [{ node: 'dgx', name: 'dgx', platform: 'linux', launcher: remote(['/home/u/proj']) }] }
  }
  try {
    asnMap.value = { dgx: [{ status: 'online' }] }
    remoteLaunchers.value = {}
    dlg.openPartnerDlg()
    assert.equal(dlg.partnerDlg.node, '')
    assert.notEqual(dlg.launchDisableReasonFor('dgx'), '')
    await new Promise(r => realSetTimeout(r, 20))
    assert.equal(asked, 1)
    assert.equal(dlg.launchDisableReasonFor('dgx'), '')
    dlg.partnerDlg.open = false
    dlg.openPartnerDlg('dgx')
    await new Promise(r => realSetTimeout(r, 20))
    assert.equal(asked, 2)
  } finally { globalThis.__TAURI__.core.invoke = real; dlg.partnerDlg.open = false }
})

function mountPartnerDialog() {
  const tag = html.match(/<asn-dialog v-if="partnerDlg\.open"[^>]*>/)
  assert.ok(tag, '開新夥伴要用共用的對話框外殼')
  const box = document.createElement('div')
  document.body.appendChild(box)
  const app = Vue.createApp({
    components: { 'asn-dialog': AsnDialog },
    setup: () => ({ partnerDlg: dlg.partnerDlg, dismissPartnerDlg: dlg.dismissPartnerDlg }),
    template: `${tag[0]}<button class="inside" type="button">下一步</button></asn-dialog>`,
  })
  app.mount(box)
  const press = async (el, Ev, type, init = {}) => { el.dispatchEvent(new Ev(type, { bubbles: true, cancelable: true, ...init })); await Vue.nextTick() }
  return {
    esc: () => press(document.body, win.KeyboardEvent, 'keydown', { key: 'Escape' }),
    x: () => press(document.body.querySelector('.dlg-back .partner-dlg .dlg-x'), win.MouseEvent, 'click'),
    outside: () => press(document.body.querySelector('.dlg-back'), win.MouseEvent, 'mousedown'),
    shown: () => !!document.body.querySelector('.dlg-back .partner-dlg'),
    done: () => { app.unmount(); box.remove() },
  }
}

test('#3785 開新夥伴對話框：有 ✕，Esc 與 ✕ 都能關；正在送出時都不關', async () => {
  const m = mountPartnerDialog()
  try {
    dlg.partnerDlg.busy = false
    dlg.partnerDlg.open = true
    await Vue.nextTick()
    assert.ok(m.shown(), '打開時看得到')
    await m.esc()
    assert.equal(dlg.partnerDlg.open, false, 'Esc 關掉')
    dlg.partnerDlg.open = true
    await Vue.nextTick()
    await m.x()
    assert.equal(dlg.partnerDlg.open, false, '✕ 關掉')
    dlg.partnerDlg.open = true
    dlg.partnerDlg.busy = true
    await Vue.nextTick()
    await m.esc()
    await m.x()
    assert.equal(dlg.partnerDlg.open, true, '送出中不給關')
  } finally {
    dlg.partnerDlg.busy = false
    dlg.partnerDlg.open = false
    m.done()
  }
})

test('#7659 第一句話打了字，按對話框外面不關；沒打字照舊關，✕ 照舊能關', async () => {
  const m = mountPartnerDialog()
  try {
    Object.assign(dlg.partnerDlg, { busy: false, open: true, firstMessage: '幫我看這個專案' })
    await Vue.nextTick()
    await m.outside()
    assert.deepEqual([dlg.partnerDlg.open, dlg.partnerDlg.firstMessage], [true, '幫我看這個專案'])
    await m.x()
    assert.equal(dlg.partnerDlg.open, false)
    Object.assign(dlg.partnerDlg, { open: true, firstMessage: '' })
    await Vue.nextTick()
    await m.outside()
    assert.equal(dlg.partnerDlg.open, false)
  } finally {
    Object.assign(dlg.partnerDlg, { open: false, firstMessage: '' })
    m.done()
  }
})
