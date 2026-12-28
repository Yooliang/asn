import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import { Window } from 'happy-dom'

const require = createRequire(import.meta.url)
const win = new Window({ url: 'http://localhost/' })
const Vue = new Function('window', 'document', 'navigator', `${fs.readFileSync(require.resolve('vue/dist/vue.global.prod.js'), 'utf8')}\nreturn Vue`)(win, win.document, win.navigator)
for (const k of ['setInterval', 'setTimeout']) {
  const real = globalThis[k]
  globalThis[k] = (...a) => { const t = real(...a); t.unref?.(); return t }
}
for (const k of ['window', 'document', 'navigator', 'Node', 'Element', 'HTMLElement', 'SVGElement', 'Document', 'ShadowRoot']) Object.defineProperty(globalThis, k, { value: k === 'window' ? win : win[k], configurable: true, writable: true })
globalThis.Vue = Vue
let list = async () => ({ members: [] })
const room = { id: 'r1', name: '小組', is_host: true, members: [{ key: '~u:me', display_label: '小明', member_kind: 'human', role: 'owner', mine: true }], mine: [], last_seq: 0 }
const invoke = async cmd => {
  if (cmd === 'relay_list') return list()
  if (cmd === 'relay_inbox') return { messages: [] }
  if (cmd === 'relay_rooms') return { rooms: [room], signed: true }
  return cmd === 'startup_info' ? { node: 'self', version: 'test' } : null
}
globalThis.__TAURI__ = win.__TAURI__ = { core: { invoke }, event: { listen: async () => () => {}, emit: async () => {}, emitTo: async () => {} } }
for (const k of ['addEventListener', 'removeEventListener', 'dispatchEvent', 'localStorage', 'matchMedia']) if (!(k in globalThis)) globalThis[k] = typeof win[k] === 'function' ? win[k].bind(win) : win[k]

const roster = await import('../../ui/pages/list/core-roster.mjs')
const { groupFlow } = await import('../../ui/pages/list/chat-open.mjs')
const { AsnNote, AsnStatus, STATUS_TEXT } = await import('../../ui/lib/core/ui-kit.mjs')
const { GroupSheet } = await import('../../ui/lib/rooms/group-sheet.mjs')
const { LAUNCH_DEVICES_TEXT, launchDeviceRows } = await import('../../ui/lib/partner/partner-launch-ui.mjs')
const { rosterUnreadText } = await import('../../ui/lib/account/relogin-bar.mjs')

const { core } = roster
const NO_PICKS = '名單上還沒有你的夥伴'
const NO_ADD = '你名下沒有其他夥伴可以帶進來。'
const agent = (name, n, status = 'idle') => ({ name, partner_id: `p_${String(n).padStart(20, '0')}`, status, engine: 'claude' })
const pc = (...agents) => ({ members: [{ id: 'PC1', name: '辦公室', agents }] })
const fail = msg => async () => { throw new Error(msg) }
const html = fs.readFileSync(new URL('../../ui/pages/list/list.html', import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const step1 = () => {
  const from = html.lastIndexOf('</div>', html.indexOf('{{ LAUNCH_DEVICES_TEXT.none }}'))
  return html.slice(from + 6, html.indexOf('</div>', from + 6))
}
const settle = async () => { for (let i = 0; i < 8; i++) { await new Promise(r => setImmediate(r)); await Vue.nextTick() } }

function mount() {
  const box = win.document.createElement('div')
  win.document.body.append(box)
  const app = Vue.createApp({
    components: { AsnNote, AsnStatus, GroupSheet },
    setup: () => ({ ...roster, groupFlow, LAUNCH_DEVICES_TEXT, launchDeviceRows: Vue.computed(() => launchDeviceRows(roster.friends.value, { hosts: false, selfNode: 'self' })) }),
    template: `<div><section class="devices">${step1()}</section>${html.match(/<group-sheet [^\n]*<\/group-sheet>/)[0]}</div>`,
  })
  app.mount(box)
  return { devices: () => box.querySelector('.devices'), sheet: () => win.document.body.querySelector('.gs-panel'), done: () => { groupFlow.close(); app.unmount(); box.remove() } }
}
const reset = async () => { core.rosterLoaded = false; core.listFailed = false; core.friends.clear(); core.emit('state'); await settle() }
const retry = async el => { el.querySelector('.asn-status-retry').dispatchEvent(new win.MouseEvent('click', { bubbles: true })); await settle() }
const row = (el, name) => [...el.querySelectorAll('.gs-pick')].find(x => x.textContent.includes(name))

test('#8142 名單還沒回來：開新夥伴、建立群組、帶夥伴進群組都寫讀取中，不說沒有', async () => {
  await reset()
  const v = mount()
  try {
    groupFlow.openCreate(); await settle()
    for (const el of [v.devices(), v.sheet()]) {
      assert.ok(el.querySelector('.k-busy')?.textContent.includes(STATUS_TEXT.loading), el.textContent)
      assert.ok(!el.querySelector('.asn-status-retry'))
      assert.ok(!el.textContent.includes(LAUNCH_DEVICES_TEXT.none) && !el.textContent.includes(NO_PICKS), el.textContent)
    }
    await roster.refreshRooms()
    groupFlow.openManage('r1', { focusAdd: true }); await settle()
    assert.ok(v.sheet().querySelector('.gs-members .k-busy'), v.sheet().textContent)
    assert.ok(!v.sheet().textContent.includes(NO_ADD))
  } finally { v.done() }
})

test('#8142 名單讀不到：三處都寫讀不到和原因，按重試讀到之後開著的框直接換成夥伴', async () => {
  await reset()
  await roster.refreshRooms()
  const v = mount()
  try {
    for (const [msg, why] of [['HTTP 500', '後台暫時出錯'], ['network', '連不上後台（請檢查網路或代理）']]) {
      list = fail(msg)
      await core.refreshRoster()
      groupFlow.openCreate(); await settle()
      for (const el of [v.devices(), v.sheet()]) {
        assert.ok(el.querySelector('.k-unreadable')?.textContent.includes(rosterUnreadText(why)), el.textContent)
        assert.ok(!el.textContent.includes(LAUNCH_DEVICES_TEXT.none) && !el.textContent.includes(NO_PICKS))
      }
    }
    let release
    list = () => new Promise(r => { release = () => r(pc(agent('財務', 1))) })
    await retry(v.sheet())
    assert.ok(v.sheet().querySelector('.k-busy') && v.devices().querySelector('.k-busy'), '重讀的時候寫讀取中')
    release(); await settle()
    assert.ok(row(v.sheet(), '財務'), v.sheet().textContent)
    assert.ok(!v.devices().querySelector('.asn-status, .asn-note'), v.devices().textContent)

    await reset()
    list = fail('HTTP 500')
    await core.refreshRoster()
    groupFlow.openManage('r1', { focusAdd: true }); await settle()
    assert.ok(v.sheet().querySelector('.gs-members .k-unreadable'), v.sheet().textContent)
    assert.ok(!v.sheet().textContent.includes(NO_ADD))
    list = async () => pc(agent('財務', 1))
    await retry(v.sheet())
    assert.deepEqual(groupFlow.state.addable.map(a => a.label), ['財務'])
    assert.match(v.sheet().textContent, /財務.*帶進來/)
  } finally { v.done() }
})

test('#8142 讀到了、真的沒有：照原本的句子', async () => {
  await reset()
  list = async () => ({ members: [] })
  await core.refreshRoster()
  await roster.refreshRooms()
  const v = mount()
  try {
    groupFlow.openCreate(); await settle()
    assert.ok(v.devices().textContent.includes(LAUNCH_DEVICES_TEXT.none), v.devices().textContent)
    assert.ok(v.sheet().textContent.includes(NO_PICKS))
    groupFlow.openManage('r1'); await settle()
    assert.ok(v.sheet().textContent.includes(NO_ADD))
    assert.ok(!v.sheet().querySelector('.k-busy, .k-unreadable') && !v.devices().querySelector('.asn-status'))
    assert.equal(fs.readFileSync(new URL('../../ui/pages/list/list.js', import.meta.url), 'utf8').match(/\brosterGap\b/g)?.length, 2, '名單頁匯入一次、交給畫面一次')
  } finally { v.done() }
})

test('#8142 建立群組開著時名單更新：新夥伴接在後面、原本的順序不動、已勾的留著', async () => {
  await reset()
  list = async () => pc(agent('甲', 1), agent('乙', 2))
  await core.refreshRoster()
  const v = mount()
  try {
    groupFlow.openCreate(); await settle()
    const names = () => groupFlow.state.choices.map(c => c.label)
    const before = names()
    assert.equal(before.length, 2)
    const pick = groupFlow.state.choices.find(c => c.label === '乙').key
    groupFlow.togglePick(pick)
    groupFlow.state.name = '財務小組'
    list = async () => pc(agent('甲', 1, 'busy'), agent('乙', 2), agent('丙', 3))
    await core.refreshRoster(); await settle()
    assert.deepEqual(names(), [...before, '丙'])
    assert.equal(row(v.sheet(), '乙').querySelector('input').checked, true)
    assert.equal(row(v.sheet(), '丙').querySelector('input').checked, false)
    assert.equal(groupFlow.state.name, '財務小組')

    const goneId = [...core.friends.keys()].find(id => id.endsWith(agent('乙', 2).partner_id))
    assert.ok(core.friends.delete(goneId))
    core.emit('state'); await settle()
    assert.equal(roster.friends.value.some(f => f.id === goneId), false, '前提：名單上已經沒有乙')
    assert.deepEqual(groupFlow.state.picks, [pick])
    assert.ok(row(v.sheet(), '乙'), '已勾的就算暫時從名單消失也還在畫面上，能自己取消')
  } finally { v.done() }
})
