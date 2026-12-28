import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { ActionBar, OpsMenuButton } from '../../ui/lib/chat/actionbar.mjs'
import { focusMenu, leaveMenu, menuKeydown, openedByKey } from '../../ui/lib/core/menu-keys.mjs'
import { AsnPhonePlus } from '../../ui/parts/phone-frame.mjs'
import { mountComponent } from '../helpers/render.mjs'

const ITEMS = [{ key: 'info', label: '詳情…', ok: true }, { key: 'rename', label: '改名…', ok: false, reason: '沒開放' }, { key: 'invite', label: '邀請成員', ok: true }]
const settle = async m => { for (let i = 0; i < 6; i++) { await new Promise(r => setTimeout(r, 0)); await m.nextTick() } }
const focused = m => { const e = m.document.activeElement; return e === m.document.body ? '' : (e?.querySelector?.('.mi-t') ?? e)?.textContent?.trim() }
const click = async (m, el, detail) => { await m.trigger(el, 'click', { detail }); await settle(m) }
const on = (m, el) => m.document.activeElement === el
const press = async (m, key, over = {}) => { await m.trigger(m.document.activeElement, 'keydown', { key, bubbles: true, cancelable: true, ...over }); await settle(m) }
const menuOf = m => m.document.querySelector('[role="menu"]')
const run = async (component, props, fn) => { const m = mountComponent(component, props); try { await settle(m); await fn(m) } finally { m.unmount() } }

test('#7188 用鍵盤打開「管理」：焦點到第一個能選的；上下、Home、End 會移動，反灰的也停得到；Esc 回按鈕', () => run(OpsMenuButton, { items: ITEMS }, async m => {
  const btn = m.find('.abtn')
  btn.focus()
  await click(m, btn, 0)
  const seen = [focused(m)]
  for (const k of ['ArrowDown', 'ArrowDown', 'ArrowDown', 'ArrowUp', 'Home', 'End']) { await press(m, k); seen.push(focused(m)) }
  assert.deepEqual(seen, ['詳情…', '改名…', '邀請成員', '詳情…', '邀請成員', '詳情…', '邀請成員'])
  await press(m, 'Escape')
  assert.ok(!menuOf(m))
  assert.ok(on(m, btn))
}))

test('#7188 第一項反灰時，焦點先到能選的那一項；全部反灰就到第一項', async () => {
  const grey = ITEMS.map(it => ({ ...it, ok: false, reason: '沒開放' }))
  for (const [items, want] of [[[grey[0], ITEMS[2]], '邀請成員'], [grey, '詳情…']]) {
    await run(OpsMenuButton, { items }, async m => { await click(m, m.find('.abtn'), 0); assert.equal(focused(m), want) })
  }
})

test('#7188 用滑鼠打開不搶焦點；之後按下或 Tab 才進選單', () => run(OpsMenuButton, { items: ITEMS }, async m => {
  const btn = m.find('.abtn')
  for (const k of ['ArrowDown', 'Tab']) {
    btn.focus()
    await click(m, btn, 1)
    assert.ok(menuOf(m))
    assert.ok(on(m, btn))
    await press(m, k)
    assert.equal(focused(m), '詳情…')
    await press(m, 'Escape')
  }
}))

test('#7188 在選單裡按 Tab：選單關掉、從按鈕接著往下；選了一項，焦點也先回按鈕', () => run(OpsMenuButton, { items: ITEMS }, async m => {
  const btn = m.find('.abtn')
  await click(m, btn, 0)
  await press(m, 'Tab')
  assert.deepEqual([!menuOf(m), on(m, btn)], [true, true])
  await click(m, btn, 0)
  await press(m, 'Unidentified', { code: 'Tab', shiftKey: true })
  assert.deepEqual([!menuOf(m), on(m, btn)], [true, true], 'Linux 的 Shift＋Tab 送出來的 key 不是 Tab')
  await click(m, btn, 0)
  await click(m, m.document.activeElement, 0)
  assert.deepEqual([!menuOf(m), on(m, btn), m.emitted('pick')], [true, true, [['info']]])
}))

test('#7188 「切換模型」：清單問回來之後焦點才進去；選了型號，焦點回按鈕', async () => {
  const friend = { id: 'M1/小牧', node: 'M1', agent: '小牧', nick: '小牧', engine: 'claude', status: 'online', partnerId: 'p_11111111111111111111', psm: '' }
  let answer
  const api = { authStatus: async () => ({ signed_in: true }), launchers: async () => ({ machines: [] }), subagentsQuery: async () => ({}), tasksQuery: async () => ({}), modelSwitchQuery: () => new Promise(done => { answer = done }) }
  await run(ActionBar, { friend, selfNode: 'M1', skin: 'aero', api, callable: true }, async m => {
    const btn = m.find('.abtn[data-slot="model"]')
    btn.focus()
    await click(m, btn, 0)
    assert.ok(on(m, btn), '還在檢查，先留在按鈕上')
    answer({ ok: true, canSwitch: true, idle: true, model: 'claude-opus-4-1', pid: 7, sessionId: 's' })
    await settle(m)
    assert.ok(m.find('.ab-menu').contains(m.document.activeElement), m.find('.ab-menu').textContent)
    await press(m, 'Escape')
    assert.ok(on(m, btn))
    await click(m, btn, 0)
    answer({ ok: true, canSwitch: true, idle: true, model: 'claude-opus-4-1', pid: 7, sessionId: 's' })
    await settle(m)
    const other = m.findAll('.ab-menu button').find(b => b.getAttribute('aria-checked') !== 'true')
    other.focus()
    let back = false
    btn.addEventListener('focus', () => { back = true })
    await click(m, other, 0)
    assert.ok(back)
  })
})

test('#7188 窄版「＋」選單同一套', () => {
  const Host = {
    components: { AsnPhonePlus },
    setup: () => ({ open: globalThis.Vue.ref(false) }),
    template: '<asn-phone-plus :open="open" @toggle="open = !open" @close="open = false" @pick="open = false"></asn-phone-plus>',
  }
  return run(Host, {}, async m => {
    const btn = m.find('.m-icon-btn')
    await click(m, btn, 0)
    assert.equal(focused(m), '建立群組')
    await press(m, 'ArrowUp')
    assert.equal(focused(m), '新增專案…')
    await press(m, 'Escape')
    assert.deepEqual([!menuOf(m), on(m, btn)], [true, true])
    await click(m, btn, 0)
    await click(m, m.document.activeElement, 0)
    assert.ok(!menuOf(m) && on(m, btn))
    btn.blur()
    await click(m, btn, 1)
    assert.ok(menuOf(m) && !menuOf(m).contains(m.document.activeElement))
  })
})

test('#7188 沒有項目的選單，按 Tab 就關；輸入法選字中不搶；鍵盤打開只認按鍵送出的點按', () => run({ template: '<div><button class="o">開</button><ul class="none" role="menu"><li>檢查中…</li></ul><ul class="two" role="menu"><li><button role="menuitem">一</button></li><li><button role="menuitem">二</button></li></ul></div>' }, {}, async m => {
  const opener = m.find('.o'), shuts = []
  const shut = () => shuts.push(1)
  const down = (target, key, menu, over = {}) => { const e = { target, key, isComposing: false, shiftKey: false, preventDefault() { e.kept = true }, ...over }; menuKeydown(e, { menu, opener, shut }); return e.kept === true }
  opener.focus()
  assert.deepEqual([down(opener, 'Tab', m.find('.none')), shuts.length], [false, 1])
  focusMenu(m.find('.two'))
  const [one, two] = m.findAll('.two button')
  assert.equal(down(one, 'ArrowDown', m.find('.two'), { isComposing: true }), false)
  assert.ok(on(m, one))
  assert.equal(down(one, 'ArrowDown', m.find('.two')), true)
  assert.ok(on(m, two))
  leaveMenu(m.find('.none'), opener)
  assert.ok(on(m, two))
  assert.deepEqual([{ type: 'click', detail: 0 }, { type: 'click', detail: 1 }, { type: 'pointerdown', detail: 0 }, undefined].map(openedByKey), [true, false, false, false])
}))

test('#7188 名單上方「＋」接同一套：鍵盤打開就進選單，關掉時焦點回「＋」', () => {
  const read = f => fs.readFileSync(new URL(`../../ui/pages/list/${f}`, import.meta.url), 'utf8')
  assert.match(read('buddy-menu.mjs'), /if \(openedByKey\(e\)\) focusMenu\(launchPickerEl\.value\)/)
  const dlg = read('partner-dialog.mjs')
  assert.match(dlg, /export function closeLaunchPicker\(\) \{\n {2}leaveMenu\(launchPickerEl\.value, launchPickerFrom\.el\)/)
  assert.match(dlg, /menuKeydown\(e, \{ menu: launchPickerEl\.value, opener: launchPickerFrom\.el, shut: closeLaunchPicker \}\)/)
})
