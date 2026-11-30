// 共用浮層外殼 AsnDialog（#1763 D1）：電腦（split）的預設值要跟舊版一模一樣，手機（stack）的預設是「什麼都不主動做」。
// 真的掛到 happy-dom 裡、真的按鍵／點擊；close 事件用陣列記下原因。
import test from 'node:test'
import assert from 'node:assert/strict'
import { Window } from 'happy-dom'
import { closesDialog, resolveDialog, NO_LABEL_WARNING } from '../ui/lib/dialog.mjs'

const win = new Window({ url: 'http://localhost/' })
Object.assign(globalThis, { window: win, document: win.document, HTMLElement: win.HTMLElement, Element: win.Element, Node: win.Node, SVGElement: win.SVGElement, Event: win.Event, MouseEvent: win.MouseEvent, KeyboardEvent: win.KeyboardEvent })
const Vue = await import('vue')   // 要等 document 就位才載入，Vue 的 DOM 層才抓得到它
globalThis.Vue = Vue
const { AsnDialog } = await import('../ui/lib/dialog.mjs')

const q = (sel, root = document) => root.querySelector(sel)
const key = (k, extra = {}) => { const e = new win.KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...extra }); document.dispatchEvent(e); return e }
const fire = (el, type) => el.dispatchEvent(new win.MouseEvent(type, { bubbles: true, cancelable: true }))

/** 掛一個浮層；slot 裡有一個按鈕 .in 和一個輸入框 .pw。before＝掛之前先放一顆有焦點的按鈕（看焦點有沒有被搶走） */
function mount(props = {}, { provideLayout = '', before = false } = {}) {
  document.body.innerHTML = ''
  if (before) { const b = document.createElement('button'); b.className = 'before'; document.body.appendChild(b); b.focus() }
  const host = document.createElement('div'); document.body.appendChild(host)
  const closes = []
  const app = Vue.createApp({ render: () => Vue.h(AsnDialog, { ...props, onClose: r => closes.push(r) }, { default: () => [Vue.h('button', { class: 'in' }, '內容'), Vue.h('input', { class: 'pw', type: 'password' })] }) })
  if (provideLayout) app.provide('asn:layout', provideLayout)
  app.mount(host)
  return { closes, unmount: () => app.unmount() }
}
const withWarnings = fn => { const seen = []; const orig = console.warn; console.warn = (...a) => seen.push(a.join(' ')); try { return [fn(), seen] } finally { console.warn = orig } }
const active = () => document.activeElement?.className ?? ''

test('純邏輯：Esc 才關、已被攔下的不關', () => {
  assert.equal(closesDialog({ key: 'Escape' }), true)
  assert.equal(closesDialog({ key: 'Escape', defaultPrevented: true }), false)
  assert.equal(closesDialog({ key: 'a' }), false)
})

test('resolveDialog：電腦預設＝✕ 有、Esc 關、點遮罩關、焦點在浮層；手機預設＝都不做、焦點 none', () => {
  const d = resolveDialog({ title: 'T' })
  assert.deepEqual([d.layout, d.showClose, d.closeOnBackdrop, d.closeOnEsc, d.focus, d.restoreFocus, d.role, d.label], ['split', true, true, true, 'panel', false, 'dialog', 'T'])
  assert.equal(resolveDialog({ title: 'T', initialFocus: '.x' }).focus, '.x')
  const m = resolveDialog({ layout: 'stack', ariaLabel: 'A' })
  assert.deepEqual([m.layout, m.showClose, m.closeOnBackdrop, m.closeOnEsc, m.focus, m.restoreFocus, m.label], ['stack', false, false, false, 'none', false, 'A'])
  assert.equal(resolveDialog({}, 'stack').layout, 'stack', '沒給 layout 就看 provide 來的')
  assert.equal(resolveDialog({ layout: 'split' }, 'stack').layout, 'split', 'prop 優先')
  assert.equal(resolveDialog({ role: 'banana' }).role, 'dialog', '不認得的 role 退回 dialog')
  assert.equal(resolveDialog({ layout: 'stack', closeOnBackdrop: true, focus: 'panel' }).closeOnBackdrop, true)
})

test('電腦預設：同樣的外殼（.dlg-back／.dlg、標題、✕）、焦點在對話框', () => {
  const r = mount({ title: '設定' })
  assert.equal(!!q('body > .dlg-back > .dlg'), true, 'teleport 到 body')
  assert.equal(q('.dlg').getAttribute('role'), 'dialog')
  assert.equal(q('.dlg').getAttribute('aria-modal'), 'true')
  assert.equal(q('.dlg').getAttribute('aria-label'), '設定')
  assert.equal(q('.dlg').getAttribute('tabindex'), '-1')
  assert.equal(q('.dlg-head h3').textContent, '設定')
  assert.equal(q('.dlg-x').getAttribute('aria-label'), '關閉')
  assert.equal(!!q('.dlg-body .in'), true)
  assert.equal(active(), 'dlg', '預設焦點落在對話框本身')
  assert.equal(document.activeElement.tagName === 'INPUT', false, '不聚焦輸入框')
  r.unmount()
})

test('電腦預設：✕ 通知 x、Esc 通知 esc（且擋下按鍵）、點遮罩通知 backdrop、點裡面不通知', () => {
  const r = mount({ title: '設定' })
  fire(q('.dlg-x'), 'click')
  assert.deepEqual(r.closes, ['x'])
  const e = key('Escape')
  assert.equal(e.defaultPrevented, true)
  assert.deepEqual(r.closes, ['x', 'esc'])
  fire(q('.dlg'), 'mousedown')
  fire(q('.in'), 'mousedown')
  assert.deepEqual(r.closes, ['x', 'esc'], '在對話框裡按下不關')
  fire(q('.dlg-back'), 'mousedown')
  assert.deepEqual(r.closes, ['x', 'esc', 'backdrop'])
  key('Enter')
  assert.equal(r.closes.length, 3)
  r.unmount()
  key('Escape')
  assert.equal(r.closes.length, 3, '卸載後 Esc 不再通知')
})

test('電腦預設：initialFocus 找得到就聚焦它，找不到退回對話框；focus 屬性同義', () => {
  let r = mount({ title: 'T', initialFocus: '.in' }); assert.equal(active(), 'in'); r.unmount()
  r = mount({ title: 'T', initialFocus: '.nope' }); assert.equal(active(), 'dlg'); r.unmount()
  r = mount({ title: 'T', focus: '.pw' }); assert.equal(active(), 'pw', '呼叫端明寫選擇器才會聚焦輸入框'); r.unmount()
  r = mount({ title: 'T', focus: 'none' }, { before: true }); assert.equal(active(), 'before', 'none 不動焦點'); r.unmount()
})

test('電腦：用屬性關掉 ✕、Esc、點遮罩；role 可換成 alertdialog；panelClass／panelAttrs 加在對話框上', () => {
  const r = mount({ title: 'T', showClose: false, closeOnEsc: false, closeOnBackdrop: false, role: 'alertdialog', panelClass: 'wide', panelAttrs: { 'data-x': '1' } })
  assert.equal(!!q('.dlg-x'), false, '✕ 不畫')
  key('Escape'); fire(q('.dlg-back'), 'mousedown')
  assert.deepEqual(r.closes, [])
  assert.equal(q('.dlg').getAttribute('role'), 'alertdialog')
  assert.equal(q('.dlg').className, 'dlg wide')
  assert.equal(q('.dlg').getAttribute('data-x'), '1')
  r.unmount()
})

test('手機預設：div.m-ops > section.m-ops-panel；不 teleport、不畫標題與 ✕、不搶焦點', () => {
  const r = mount({ layout: 'stack', ariaLabel: '重新登入' }, { before: true })
  assert.equal(!!q('.m-ops > section.m-ops-panel .in'), true)
  assert.equal(!!q('.dlg-back') || !!q('.dlg'), false, '不是電腦那一套')
  assert.equal(!!q('.dlg-x') || !!q('.dlg-head'), false)
  assert.equal(q('.m-ops').parentElement.parentElement.tagName, 'BODY', '留在原位，不 teleport')
  const p = q('.m-ops-panel')
  assert.equal(p.getAttribute('role'), 'dialog'); assert.equal(p.getAttribute('aria-modal'), 'true'); assert.equal(p.getAttribute('aria-label'), '重新登入')
  assert.equal(p.hasAttribute('tabindex'), false)
  assert.equal(active(), 'before', '焦點沒被搶走（有輸入框的抽屜一聚焦手機就彈鍵盤）')
  assert.equal(q('.m-ops').className, 'm-ops', '不加新 class')
  r.unmount()
})

test('手機預設：Esc、點遮罩、點裡面都不通知關閉', () => {
  const r = mount({ layout: 'stack', ariaLabel: 'A' })
  key('Escape'); fire(q('.m-ops'), 'click'); fire(q('.in'), 'click'); fire(q('.m-ops-panel'), 'click')
  assert.deepEqual(r.closes, [])
  r.unmount()
})

test('手機：closeOnBackdrop／closeOnEsc 打開才通知；點面板裡面不算點遮罩', () => {
  const r = mount({ layout: 'stack', ariaLabel: 'A', closeOnBackdrop: true, closeOnEsc: true })
  fire(q('.in'), 'click'); fire(q('.m-ops-panel'), 'click')
  assert.deepEqual(r.closes, [])
  fire(q('.m-ops'), 'click')
  assert.deepEqual(r.closes, ['backdrop'])
  key('Escape')
  assert.deepEqual(r.closes, ['backdrop', 'esc'])
  r.unmount()
})

test('手機：focus 給選擇器或 panel 才會動焦點；role／class／屬性照給', () => {
  let r = mount({ layout: 'stack', ariaLabel: 'A', focus: 'panel' }); assert.equal(active(), 'm-ops-panel'); r.unmount()
  r = mount({ layout: 'stack', ariaLabel: 'A', focus: '.in' }); assert.equal(active(), 'in'); r.unmount()
  r = mount({ layout: 'stack', ariaLabel: 'A', role: 'alertdialog', maskClass: 'm-rl-mask', panelClass: 'm-rl', panelAttrs: { 'data-step': 'open' } })
  assert.equal(q('.m-ops').className, 'm-ops m-rl-mask')
  assert.equal(q('.m-ops-panel').className, 'm-ops-panel m-rl')
  assert.equal(q('.m-ops-panel').getAttribute('role'), 'alertdialog')
  assert.equal(q('.m-ops-panel').getAttribute('data-step'), 'open')
  r.unmount()
})

test('版面來源：provide 的 asn:layout 生效、prop 優先', () => {
  let r = mount({ ariaLabel: 'A' }, { provideLayout: 'stack' }); assert.equal(!!q('.m-ops-panel'), true); r.unmount()
  r = mount({ ariaLabel: 'A', layout: 'split' }, { provideLayout: 'stack' }); assert.equal(!!q('.dlg'), true); r.unmount()
})

test('restoreFocus：打開才在關掉時把焦點還給原來的元素；預設不還', () => {
  let r = mount({ title: 'T', restoreFocus: true }, { before: true })
  assert.equal(active(), 'dlg'); r.unmount(); assert.equal(active(), 'before')
  r = mount({ title: 'T' }, { before: true }); assert.equal(active(), 'dlg'); r.unmount(); assert.equal(active() === 'before', false, '預設跟舊版一樣不還')
})

test('缺 ariaLabel（也沒 title）要警告；有 title 或 ariaLabel 就不吵', () => {
  const [r1, w1] = withWarnings(() => mount({ layout: 'stack' })); r1.unmount()
  assert.deepEqual(w1, [NO_LABEL_WARNING])
  const [r2, w2] = withWarnings(() => mount({ layout: 'stack', ariaLabel: 'A' })); r2.unmount()
  const [r3, w3] = withWarnings(() => mount({ title: 'T' })); r3.unmount()
  assert.deepEqual([w2, w3], [[], []])
})
