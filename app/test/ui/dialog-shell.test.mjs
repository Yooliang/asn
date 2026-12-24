import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mountComponent, assertNoEl } from '../helpers/render.mjs'
import { AsnDialog } from '../../ui/lib/core/dialog.mjs'
import { AsnReloginDrawer } from '../../ui/parts/relogin-drawer.mjs'

const body = { default: () => globalThis.Vue.h('button', { class: 'inside', type: 'button' }, '裡面的鈕') }
const escape = m => m.trigger(m.document.body, 'keydown', { key: 'Escape' })
const inBody = (m, sel) => m.document.body.querySelector(sel)
const open = (props = {}) => mountComponent(AsnDialog, { title: '標題', ...props }, { slots: body })

test('#1763 R3 不指定版面就是電腦對話框：搬到 body、有 ✕，Esc 與點遮罩都會要求關閉', async () => {
  const m = open({ class: 'mine', 'data-step': 'one' })
  try {
    assertNoEl(m, '.dlg-back', '電腦版搬到 body，不留在原地')
    const box = m.document.body.querySelector('.dlg-back > .dlg')
    assert.ok(box, '有對話框')
    assert.deepEqual([box.getAttribute('class'), box.getAttribute('data-step'), box.getAttribute('aria-label'), box.getAttribute('tabindex')], ['dlg mine', 'one', '標題', '-1'])
    assert.ok(box.querySelector('.dlg-x'), '有 ✕')
    assert.ok(m.document.activeElement === box, '沒指定焦點就停在對話框')
    assertNoEl(m.document.body, '.m-ops', '電腦版不帶抽屜外殼')
    await escape(m)
    await m.trigger(box.parentElement, 'mousedown')
    await m.trigger(box, 'mousedown')
    assert.equal(m.emitted('close').length, 2, 'Esc 一次、遮罩一次；點框裡面不算')
  } finally { m.unmount() }
})

test('#4173 手機版面是底部抽屜：掛到 body、呼叫端的 class 併上去；沒有 ✕、沒給 initialFocus 焦點也進框；Esc 與點遮罩都會要求關閉', async () => {
  const m = open({ layout: 'stack', class: 'mine', 'data-step': 'one' })
  try {
    const panel = inBody(m, '.m-ops > section.m-ops-panel')
    assert.ok(panel, '抽屜外殼掛在 body')
    assert.ok(m.find('.m-ops') === null, '原地不留外殼')
    assert.deepEqual(
      ['class', 'data-step', 'role', 'aria-modal', 'aria-label', 'tabindex'].map(a => panel.getAttribute(a)),
      ['m-ops-panel mine', 'one', 'dialog', 'true', '標題', '-1'])
    assert.ok(panel.querySelector(':scope > .inside'), '內容直接放在面板裡，外面不多包一層')
    assertNoEl(m.document.body, '.dlg-back')
    assertNoEl(m.document.body, '.dlg-x')
    assert.ok(m.document.activeElement === panel, '沒給 initialFocus，焦點停在抽屜本身')
    await m.trigger(panel.querySelector('.inside'), 'click')
    await m.trigger(panel, 'click')
    assert.equal(m.emitted('close').length, 0, '點面板裡面不算關')
    await escape(m)
    assert.equal(m.emitted('close').length, 1, 'Esc 算')
    await m.trigger(inBody(m, '.m-ops'), 'click')
    assert.equal(m.emitted('close').length, 2, '點遮罩也算')
  } finally { m.unmount() }
})

test('#1763 R3 手機版面有指定 initialFocus：焦點停在那一個；找不到就停在抽屜本身', () => {
  const hit = open({ layout: 'stack', initialFocus: '.inside' })
  try { assert.ok(hit.document.activeElement === inBody(hit, '.inside'), '停在指定的那一個') } finally { hit.unmount() }
  const miss = open({ layout: 'stack', initialFocus: '.nothing' })
  try {
    const panel = inBody(miss, '.m-ops-panel')
    assert.equal(panel.getAttribute('tabindex'), '-1')
    assert.ok(miss.document.activeElement === panel, '退回抽屜本身')
  } finally { miss.unmount() }
})

test('#1763 R3 重新登入抽屜走共用外殼：開著時是抽屜、關著時整個沒有；點遮罩與 Esc 會走返回鍵的路徑、不會替使用者按任何一顆', async () => {
  const pressed = []
  const dismissed = []
  let state
  const m = mountComponent(AsnReloginDrawer, V => {
    state = V.reactive({ active: true, node: 'H', label: '工作機', account: '', step: 'prepare', req: null, left: 0, code: '', error: '', openErr: '', note: '', reason: '', needsPair: false, options: [], picking: false, pairCode: '', pairError: '' })
    return { flow: { state, press: k => pressed.push(k), dismiss: () => dismissed.push(1), choose: () => {}, openLink: () => {}, paste: () => {} } }
  })
  try {
    const panel = inBody(m, '.m-ops > section.m-ops-panel.m-rl')
    assert.ok(panel, '抽屜掛在 body')
    assert.deepEqual([panel.getAttribute('data-step'), panel.getAttribute('role')], ['prepare', 'dialog'])
    assert.equal(panel.getAttribute('aria-label'), panel.querySelector('h2.m-ops-h').textContent)
    assert.equal(panel.querySelectorAll(':scope > .m-rl-btns button').length, 3, '三顆鈕直接在面板裡')
    await escape(m)
    await m.trigger(inBody(m, '.m-ops'), 'click')
    assert.deepEqual(pressed, [])
    assert.equal(dismissed.length, 2, 'Esc 與點遮罩各走一次返回鍵的路徑')
    assert.ok(inBody(m, '.m-ops-panel'), '抽屜還開著')
    state.active = false
    await m.nextTick()
    assertNoEl(m.document.body, '.m-ops', '流程結束，整個抽屜收掉')
  } finally { m.unmount() }
})

test('#1763 R4b 對話框疊著按 Esc：只有最上層要求關閉，收掉才輪到下面；抽屜開在最上面就先收抽屜', async () => {
  const closed = []
  let upper, drawer
  const Stacked = {
    setup() {
      const { ref, h } = globalThis.Vue
      upper = ref(false)
      drawer = ref(false)
      const dlg = (title, extra = {}) => h(AsnDialog, { title, onClose: () => closed.push(title), ...extra })
      return () => [dlg('下層'), upper.value ? dlg('上層') : null, drawer.value ? dlg('抽屜', { layout: 'stack' }) : null]
    },
  }
  const m = mountComponent(Stacked)
  try {
    upper.value = true
    await m.nextTick()
    await escape(m)
    assert.deepEqual(closed, ['上層'])
    upper.value = false
    drawer.value = true
    await m.nextTick()
    await escape(m)
    assert.deepEqual(closed, ['上層', '抽屜'])
  } finally { m.unmount() }
})

test('#4173 對話框關閉後焦點回觸發鈕；焦點已移到別處時不搶回來', async () => {
  for (const layout of ['split', 'stack']) {
    let show, elsewhere
    const Host = {
      setup() {
        const { ref, h } = globalThis.Vue
        show = ref(false)
        return () => [
          h('button', { class: 'trigger', type: 'button', onClick: () => { show.value = true } }, '開'),
          h('button', { class: 'elsewhere', type: 'button' }, '別處'),
          show.value ? h(AsnDialog, { title: '標題', layout, onClose: () => { show.value = false } }, body) : null,
        ]
      },
    }
    const m = mountComponent(Host)
    try {
      const trigger = m.find('.trigger')
      elsewhere = m.find('.elsewhere')
      trigger.focus()
      await m.trigger(trigger, 'click')
      const box = inBody(m, layout === 'stack' ? '.m-ops-panel' : '.dlg')
      assert.ok(box.contains(m.document.activeElement) || m.document.activeElement === box, `${layout}：開啟時焦點進框`)
      show.value = false
      await m.nextTick()
      assert.ok(m.document.activeElement === trigger, `${layout}：關閉後焦點回觸發鈕`)
      await m.trigger(trigger, 'click')
      elsewhere.focus()
      show.value = false
      await m.nextTick()
      assert.ok(m.document.activeElement === elsewhere, `${layout}：焦點已在別處，關閉不搶`)
    } finally { m.unmount() }
  }
})

test('#4173 疊著的對話框一起關閉，焦點回最初的觸發鈕，不落到 body', async () => {
  let show
  const Host = {
    setup() {
      const { ref, h } = globalThis.Vue
      show = ref(false)
      const inner = () => h(AsnDialog, { title: '內層' }, body)
      const outerBody = { default: () => [h('button', { class: 'inside', type: 'button' }, '裡面的鈕'), inner()] }
      return () => [
        h('button', { class: 'trigger', type: 'button', onClick: () => { show.value = true } }, '開'),
        show.value ? h(AsnDialog, { title: '外層' }, outerBody) : null,
      ]
    },
  }
  const m = mountComponent(Host)
  try {
    const trigger = m.find('.trigger')
    trigger.focus()
    await m.trigger(trigger, 'click')
    assert.ok(m.document.body.querySelectorAll('.dlg').length === 2, '兩層都開著')
    show.value = false
    await m.nextTick()
    assert.ok(m.document.activeElement === trigger, '一起關閉後焦點回最初觸發鈕')
  } finally { m.unmount() }
})

test('#7205 對話框開著，Tab 與 Shift+Tab 只在框內轉，不跑到被蓋住的畫面', async () => {
  const H = (...a) => globalThis.Vue.h(...a)
  const press = (m, el, shiftKey = false) => m.trigger(el, 'keydown', { key: 'Tab', shiftKey })
  const focused = m => m.document.activeElement
  const tabHost = (title, body, layout) => ({
    setup() {
      const { ref, h } = globalThis.Vue
      const show = ref(false)
      return () => [
        h('button', { class: 'trigger', type: 'button', onClick: () => { show.value = true } }, '開'),
        h('button', { class: 'behind', type: 'button' }, '被蓋住的畫面'),
        show.value ? h(AsnDialog, { title, layout, onClose: () => { show.value = false } }, { default: body }) : null,
      ]
    },
  })

  const partner = mountComponent(tabHost('開新夥伴', () => [
    H('input', { class: 'name', type: 'text' }),
    H('button', { class: 'cancel', type: 'button' }, '取消'),
    H('button', { class: 'create', type: 'button' }, '建立'),
    H('button', { class: 'off', type: 'button', disabled: true }, '停用'),
    H('button', { class: 'gone', type: 'button', hidden: true }, '隱藏'),
  ]))
  try {
    const trigger = partner.find('.trigger')
    trigger.focus()
    await partner.trigger(trigger, 'click')
    const box = inBody(partner, '.dlg')
    const x = box.querySelector('.dlg-x')
    const name = box.querySelector('.name')
    const create = box.querySelector('.create')
    create.focus()
    await press(partner, create)
    assert.ok(focused(partner) === x, '最後一顆按 Tab 回到第一顆，不跑到背後的最小化')
    await press(partner, x, true)
    assert.ok(focused(partner) === create, 'Shift+Tab 從第一顆回到最後一顆；反灰與藏起來的鈕不算')
    box.focus()
    await press(partner, box)
    assert.ok(focused(partner) === x, '焦點停在框本身時 Tab 進到第一顆')
    name.focus()
    await press(partner, name)
    assert.ok(focused(partner) === name, '框中間不攔，照瀏覽器走')
    await escape(partner)
    assert.ok(focused(partner) === trigger, 'Esc 關掉後焦點回原本的按鈕')
  } finally { partner.unmount() }

  const group = mountComponent(tabHost('建立群組', () => [
    H('input', { class: 'r1', type: 'radio', name: 'kind', value: 'a' }),
    H('input', { class: 'r2', type: 'radio', name: 'kind', value: 'b', checked: true }),
    H('input', { class: 'r3', type: 'radio', name: 'kind', value: 'c' }),
  ]))
  try {
    const trigger = group.find('.trigger')
    await group.trigger(trigger, 'click')
    const box = inBody(group, '.dlg')
    const x = box.querySelector('.dlg-x')
    const r2 = box.querySelector('.r2')
    const r3 = box.querySelector('.r3')
    x.focus()
    await press(group, x, true)
    assert.ok(focused(group) === r2, '單選鈕一組只停一站：Shift+Tab 停在被選中的那顆')
    r3.focus()
    await press(group, r3)
    assert.ok(focused(group) === x, 'Tab 從這一組往後走，回到第一顆')
  } finally { group.unmount() }

  const stacked = mountComponent({
    setup() {
      const { ref, h } = globalThis.Vue
      const upper = ref(false)
      return () => [
        h('button', { class: 'up', type: 'button', onClick: () => { upper.value = true } }, '開上層'),
        h(AsnDialog, { title: '下層' }, { default: () => [h('button', { class: 'low', type: 'button' }, '下層鈕')] }),
        upper.value ? h(AsnDialog, { title: '上層', class: 'upper' }, { default: () => [h('button', { class: 'ua', type: 'button' }, '上一'), h('button', { class: 'ub', type: 'button' }, '上二')] }) : null,
      ]
    },
  })
  try {
    await stacked.trigger(stacked.find('.up'), 'click')
    const upperBox = stacked.document.body.querySelector('.dlg.upper')
    const ux = upperBox.querySelector('.dlg-x')
    const ub = upperBox.querySelector('.ub')
    ub.focus()
    await press(stacked, ub)
    assert.ok(focused(stacked) === ux, '疊著時只管最上面那個：Tab 轉回上層第一顆，不跑到下層')
    await press(stacked, ux, true)
    assert.ok(focused(stacked) === ub, '疊著時 Shift+Tab 轉回上層最後一顆')
  } finally { stacked.unmount() }

  const drawer = mountComponent(tabHost('手機抽屜', () => [
    H('button', { class: 'a', type: 'button' }, '第一'),
    H('button', { class: 'b', type: 'button' }, '第二'),
  ], 'stack'))
  try {
    await drawer.trigger(drawer.find('.trigger'), 'click')
    const panel = inBody(drawer, '.m-ops-panel')
    const a = panel.querySelector('.a')
    const b = panel.querySelector('.b')
    b.focus()
    await press(drawer, b)
    assert.ok(focused(drawer) === a, '手機抽屜同樣在框內轉')
    a.focus()
    await press(drawer, a, true)
    assert.ok(focused(drawer) === b, '手機抽屜 Shift+Tab 也在框內轉')
  } finally { drawer.unmount() }
})
