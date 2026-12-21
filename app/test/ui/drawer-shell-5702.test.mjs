import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mountComponent, assertNoEl } from '../helpers/render.mjs'
import { PANEL_HEIGHT, firePointer, gripOf, pullDown, waitSettle } from '../helpers/sheet-pull.mjs'
import { AsnDialog } from '../../ui/lib/core/dialog.mjs'
import { AsnConfirm } from '../../ui/lib/core/ui-kit.mjs'
import { AsnAddPickDrawer } from '../../ui/parts/add-pick-drawer.mjs'
import { AsnQuotaWallDrawer } from '../../ui/parts/quota-wall-drawer.mjs'
import { AsnReloginDrawer } from '../../ui/parts/relogin-drawer.mjs'
import { AsnSecretSheet } from '../../ui/parts/secret-sheet.mjs'
import { AsnTermReqSheet } from '../../ui/parts/term-req-sheet.mjs'
import { AsnLeaveAsk } from '../../ui/parts/leave-ask.mjs'
import { AsnUrlsDrawer } from '../../ui/parts/urls-drawer.mjs'

const inner = { default: () => globalThis.Vue.h('button', { class: 'inside', type: 'button' }, '裡面的鈕') }
const escape = m => m.trigger(m.document.body, 'keydown', { key: 'Escape' })
const bodyFind = (m, sel) => m.document.body.querySelector(sel)
const style = m => bodyFind(m, '.m-ops').getAttribute('style') ?? ''

const DRAWERS = [
  { kind: 'add-pick', C: AsnAddPickDrawer, props: () => ({ addPick: { st: { vendor: 'claude' }, close() {}, choose() {} }, vendors: [{ key: 'claude', label: 'Claude' }] }) },
  { kind: 'quota-wall', C: AsnQuotaWallDrawer, props: () => ({ cell: { vendor: 'claude', account: 'a', pct: 40 }, partners: [] }) },
  { kind: 'relogin', C: AsnReloginDrawer, props: V => ({ flow: { state: V.reactive({ active: true, node: 'H', label: '工作機', account: '', step: 'prepare', req: null, left: 0, code: '', error: '', openErr: '', note: '', reason: '', needsPair: false, options: [], picking: false, pairCode: '', pairError: '' }), press() {}, dismiss() {}, choose() {}, openLink() {}, paste() {} } }) },
  { kind: 'secret-ask', C: AsnSecretSheet, props: V => ({ flow: V.reactive({ sec: { cur: { link: '', nodeName: '工作機', program: 'x', purpose: 'y', fingerprint: 'z' }, busy: false, error: '', openErr: '', secret: '' }, secCountdown: '', answerSecret() {}, laterSecret() {}, secOpenPage() {} }) }) },
  { kind: 'term-ask', C: AsnTermReqSheet, props: V => ({ flow: V.reactive({ tq: { cur: { kind: 'send', deviceName: 'd', term: 't', folder: '', preview: 'p', enter: true, options: [] }, busy: false, error: '', choice: null }, tqCountdown: '', decideTermReq() {}, laterTermReq() {} }) }) },
  { kind: 'narrow-leave', C: AsnLeaveAsk, props: () => ({ st: { open: true, text: { title: '離開', lead: '要離開嗎', leave: '離開', stay: '留下' } } }) },
  { kind: 'linkpick', C: AsnUrlsDrawer, props: () => ({ view: { items: [{ url: 'https://a.example', full: 'https://a.example' }] } }) },
]

test('#5702 掛載點：七個抽屜放進帶 .nsw-pager 祖先的容器，抽屜仍掛在 body 底下、不在軌道裡，且各只有一條橫線', async () => {
  for (const { kind, C, props } of DRAWERS) {
    const Host = { render: () => globalThis.Vue.h('div', { class: 'nsw-pager' }, [globalThis.Vue.h('div', { class: 'nf-host' }, [globalThis.Vue.h(C, props(globalThis.Vue))])]) }
    const m = mountComponent(Host)
    try {
      const shell = bodyFind(m, '.m-ops.sheet')
      assert.ok(!!shell, `${kind}：有抽屜外殼`)
      assert.ok(!!m.find('.nsw-pager'), `${kind}：前提：軌道祖先真的在`)
      assert.ok(shell.isConnected, `${kind}：外殼在文件裡`)
      assert.ok(shell.closest('.nsw-pager') === null, `${kind}：不在軌道裡`)
      assert.ok(shell.parentElement === m.document.body, `${kind}：直接掛在 body 底下`)
      assert.ok(m.find('.m-ops') === null, `${kind}：軌道裡沒留外殼`)
      assert.equal(m.document.body.querySelectorAll('.m-ops-grip').length, 1, `${kind}：外殼只有一條橫線`)
      assert.equal(m.document.body.querySelectorAll('.m-rl-grip').length, 0, `${kind}：手寫橫線已拿掉`)
      assert.equal(m.document.body.querySelectorAll('.m-ops-panel .m-ops-h').length, 1, `${kind}：標題由內容自供、只有一個`)
    } finally { m.unmount() }
  }
})

test('#5702 Esc：抽屜蓋在對話框上時先關抽屜；關掉之後才輪到下面的對話框', async () => {
  const closed = []
  let drawer
  const Stacked = {
    setup() {
      const { ref, h } = globalThis.Vue
      drawer = ref(false)
      return () => [h(AsnDialog, { title: '下層', onClose: () => closed.push('對話框') }), drawer.value ? h(AsnDialog, { title: '抽屜', layout: 'stack', onClose: () => { closed.push('抽屜'); drawer.value = false } }) : null]
    },
  }
  const m = mountComponent(Stacked)
  try {
    drawer.value = true
    await m.nextTick()
    await escape(m)
    assert.deepEqual(closed, ['抽屜'])
    await m.nextTick()
    await escape(m)
    assert.deepEqual(closed, ['抽屜', '對話框'])
  } finally { m.unmount() }
})

test('#5702 Esc：忙碌時抽屜不關；不忙了才關；輸入框聚焦時照樣關', async () => {
  const m = mountComponent(AsnDialog, { title: '抽屜', layout: 'stack', busy: true }, { slots: { default: () => globalThis.Vue.h('input', { class: 'field' }) } })
  try {
    bodyFind(m, '.field').focus()
    await escape(m)
    await m.trigger(bodyFind(m, '.m-ops'), 'click')
    assert.equal(m.emitted('close').length, 0, '忙碌時 Esc 與點遮罩都不關')
  } finally { m.unmount() }
  let on
  const closes = []
  const Live = { setup() { const { ref, h } = globalThis.Vue; on = ref(true); return () => h(AsnDialog, { title: '抽屜', layout: 'stack', busy: on.value, onClose: () => closes.push(1) }, { default: () => globalThis.Vue.h('input', { class: 'field' }) }) } }
  const n = mountComponent(Live)
  try {
    bodyFind(n, '.field').focus()
    assert.ok(n.document.activeElement === bodyFind(n, '.field'), '前提：焦點在輸入框')
    await escape(n)
    assert.equal(closes.length, 0, '忙碌時不關')
    on.value = false
    await n.nextTick()
    await escape(n)
    assert.equal(closes.length, 1, '不忙了，輸入框聚焦時 Esc 照樣關')
  } finally { n.unmount() }
})

test('#5702 抽屜裡有確認框時，Esc 只讓確認框取消，抽屜本身不再多送一次關閉', async () => {
  const m = mountComponent(AsnLeaveAsk, { st: { open: true, text: { title: '離開', lead: '要離開嗎', leave: '離開', stay: '留下' } } })
  try {
    for (let i = 0; i < 4; i++) { await new Promise(r => setTimeout(r, 0)); await m.nextTick() }
    await escape(m)
    assert.deepEqual(m.emitted('answer'), [[false]])
  } finally { m.unmount() }
})

test('#5702 下拉：過門檻先播完關閉動畫再送 close；沒過門檻彈回不送；動畫期間位移跟手', async () => {
  const m = mountComponent(AsnDialog, { title: '抽屜', layout: 'stack' }, { slots: inner })
  try {
    assert.ok(!!gripOf(m), '前提：有手把')
    await pullDown(m, { by: 40 })
    assert.equal(m.emitted('close').length, 0, '沒過門檻不關')
    assert.match(style(m), /--sheet-dy:\s*0px/, '彈回原位')
    await pullDown(m, { by: 200 })
    assert.equal(m.emitted('close').length, 0, '動畫播完前不送 close')
    assert.match(style(m), new RegExp(`--sheet-dy:\\s*${PANEL_HEIGHT + 48}px`))
    assert.ok(bodyFind(m, '.m-ops').classList.contains('is-settle'))
    await waitSettle()
    assert.equal(m.emitted('close').length, 1, '播完送出一次')
    await m.nextTick()
    assert.match(style(m), /--sheet-dy:\s*0px/, '呼叫端沒把它收掉時，抽屜滑回原位，不會卡在畫面外')
  } finally { m.unmount() }
})

test('#5702 下拉：忙碌不關、手把以外不處理、pointercancel 彈回', async () => {
  const m = mountComponent(AsnDialog, { title: '抽屜', layout: 'stack', busy: true }, { slots: inner })
  try {
    await pullDown(m, { by: 250 })
    await waitSettle()
    assert.equal(m.emitted('close').length, 0, '忙碌時拖過門檻也不關')
    assert.match(style(m), /--sheet-dy:\s*0px/)
  } finally { m.unmount() }
  const n = mountComponent(AsnDialog, { title: '抽屜', layout: 'stack' }, { slots: inner })
  try {
    await pullDown(n, { by: 250, target: bodyFind(n, '.inside') })
    await pullDown(n, { by: 250, target: bodyFind(n, '.m-ops-panel') })
    await waitSettle()
    assert.equal(n.emitted('close').length, 0, '內容與面板上拖不動')
    assert.match(style(n), /--sheet-dy:\s*0px/)
    const grip = gripOf(n)
    Object.defineProperty(bodyFind(n, '.m-ops-panel'), 'offsetHeight', { value: PANEL_HEIGHT, configurable: true })
    firePointer(n, grip, 'pointerdown', 100)
    firePointer(n, grip, 'pointermove', 220)
    await n.nextTick()
    assert.match(style(n), /--sheet-dy:\s*120px/, '拖到一半位移跟手')
    firePointer(n, grip, 'pointercancel', 220)
    await n.nextTick()
    await waitSettle()
    assert.equal(n.emitted('close').length, 0)
    assert.match(style(n), /--sheet-dy:\s*0px/)
  } finally { n.unmount() }
})

test('#5702 下拉：減少動態效果時立即送 close，不播動畫', async () => {
  const m = mountComponent(AsnDialog, { title: '抽屜', layout: 'stack' }, { slots: inner, globals: { matchMedia: q => ({ matches: /reduce/.test(q) }) } })
  try {
    await pullDown(m, { by: 250 })
    assert.equal(m.emitted('close').length, 1, '不等動畫')
  } finally { m.unmount() }
})

test('#5702 手把事件不往上傳：按下時外層收不到', async () => {
  let seen = 0
  const Wrap = { setup: () => () => globalThis.Vue.h('div', { class: 'outer', onPointerdown: () => { seen++ } }, [globalThis.Vue.h(AsnDialog, { title: '抽屜', layout: 'stack' }, inner)]) }
  const m = mountComponent(Wrap)
  try {
    firePointer(m, gripOf(m), 'pointerdown', 100)
    assert.equal(seen, 0)
    assertNoEl(m, '.m-ops')
  } finally { m.unmount() }
})

test('#5702 確認框在抽屜開著之後才出現：Esc 先讓確認框取消，抽屜不跟著關', async () => {
  let showConfirm
  const answers = []
  const Late = {
    components: { AsnDialog, AsnConfirm },
    setup() { const { ref } = globalThis.Vue; showConfirm = ref(false); return { showConfirm, answers } },
    template: `<asn-dialog layout="stack" title="抽屜" @close="answers.push('close')"><asn-confirm v-if="showConfirm" text="確定嗎" yes="好" @no="answers.push('no')"></asn-confirm></asn-dialog>`,
  }
  const m = mountComponent(Late)
  try {
    showConfirm.value = true
    for (let i = 0; i < 4; i++) { await new Promise(r => setTimeout(r, 0)); await m.nextTick() }
    assert.ok(!!bodyFind(m, '.asn-confirm-text'), '前提：確認框真的在抽屜裡')
    await escape(m)
    assert.deepEqual(answers, ['no'])
  } finally { m.unmount() }
})
