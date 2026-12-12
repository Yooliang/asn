import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mountComponent } from '../helpers/render.mjs'

globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} }
const hadVue = Object.getOwnPropertyDescriptor(globalThis, 'Vue')
const probe = mountComponent({ render() { return globalThis.Vue.h('i') } })
globalThis.Vue = probe.Vue
const { CallView } = await import('../../ui/lib/call/call-view.mjs')
const { Annotator } = await import('../../ui/lib/photo/annotator.mjs')
probe.unmount()
if (hadVue) Object.defineProperty(globalThis, 'Vue', hadVue); else delete globalThis.Vue

const callState = (o = {}) => ({ phase: 'listening', muted: false, seconds: 5, level: 0, heard: '', reply: '', note: '', ...o })
const callBtns = m => [...m.document.body.querySelectorAll('.call-actions button')]

test('#2105 電腦小檔 B（掛載）：靜音鈕的 aria-pressed 跟著靜音狀態傳到真的按鈕上', async () => {
  const off = mountComponent(CallView, { state: callState(), name: '小乙' })
  assert.equal(callBtns(off)[0].getAttribute('aria-pressed'), 'false')
  assert.equal(callBtns(off)[0].textContent.trim(), '靜音')
  off.unmount()
  const on = mountComponent(CallView, { state: callState({ muted: true }), name: '小乙' })
  assert.equal(callBtns(on)[0].getAttribute('aria-pressed'), 'true')
  assert.equal(callBtns(on)[0].textContent.trim(), '取消靜音')
  on.unmount()
})

test('#2105 電腦小檔 B（掛載）：通話開始中靜音鈕不能按，開始後才能按；掛斷鈕隨時能按', async () => {
  const starting = mountComponent(CallView, { state: callState({ phase: 'starting' }), name: '小乙' })
  const [mute, hang] = callBtns(starting)
  assert.equal(mute.disabled, true)
  assert.equal(hang.disabled, false)
  assert.ok(hang.classList.contains('st-danger'))
  starting.unmount()
  const ready = mountComponent(CallView, { state: callState(), name: '小乙' })
  assert.equal(callBtns(ready)[0].disabled, false)
  await ready.trigger(callBtns(ready)[0], 'click')
  assert.equal(ready.emitted('mute').length, 1)
  await ready.trigger(callBtns(ready)[1], 'click')
  assert.equal(ready.emitted('hangup').length, 1)
  ready.unmount()
})

test('#2105 電腦小檔 B（掛載）：標註忙碌時取消與傳送都不能按；不忙時各發各的事件、取消在左', async () => {
  const foot = m => [...m.document.body.querySelectorAll('.an-foot .asn-actions button')]
  const busy = mountComponent(Annotator, { blob: {}, busy: true })
  assert.deepEqual(foot(busy).map(b => b.textContent.trim()), ['取消', '傳送中…'])
  assert.ok(foot(busy).every(b => b.disabled), '忙碌時兩顆都鎖住')
  busy.unmount()
  const idle = mountComponent(Annotator, { blob: {}, busy: false })
  const [cancel, send] = foot(idle)
  assert.deepEqual([cancel.textContent.trim(), send.textContent.trim()], ['取消', '傳送'])
  assert.ok(!cancel.disabled && !send.disabled)
  assert.ok(send.classList.contains('lv-primary'))
  await idle.trigger(cancel, 'click')
  assert.equal(idle.emitted('cancel').length, 1)
  idle.unmount()
})
