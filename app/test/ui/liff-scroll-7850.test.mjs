import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { mountComponent, assertNoEl } from '../helpers/render.mjs'

const probe = mountComponent({ render: () => null })
const hadVue = Object.getOwnPropertyDescriptor(globalThis, 'Vue')
globalThis.Vue = probe.Vue
const { LiffApp, createLiffApp } = await import('../../ui/lib/liff/liff-app.mjs')
test.after(() => { probe.unmount(); if (hadVue) Object.defineProperty(globalThis, 'Vue', hadVue); else delete globalThis.Vue })

const css = fs.readFileSync(new URL('../../ui/parts/liff.css', import.meta.url), 'utf8')
const rule = sel => css.split('\n').find(l => l.startsWith(`${sel}{`)) ?? ''
const rooms = Array.from({ length: 60 }, (_, i) => ({ id: `r${i}`, name: `群組${i}`, members: [{ member: '~u:a' }], mine: [{ member: '~u:a', unread: 0 }], last_body: '好', last_seq: 1, read_seq: 1 }))

test('#7850 整頁剛好一個畫面高，中間內容自己捲，抬頭和按鈕固定、每一列不被壓扁', () => {
  assert.match(rule('.liff'), /[{;]height:100vh;height:100dvh[;}]/)
  assert.doesNotMatch(rule('.liff'), /min-height/)
  assert.match(rule('.liff-body'), /[{;]flex:1;min-height:0;overflow-y:auto[;}]/)
  assert.match(rule('.liff-body > :not(.liff-g)'), /flex-shrink:0/)
  for (const sel of ['.liff-bar', '.liff-foot']) assert.match(rule(sel), /flex:none/, sel)
})

test('#7850 點進群組再回清單：停在離開時的位置', async () => {
  const hostCall = async cmd => (cmd === 'relay_rooms' ? { rooms } : { messages: [] })
  let app
  const m = mountComponent(LiffApp, V => ({ app: app = createLiffApp({ hostCall, nav: () => {}, log: () => {}, every: () => 1, reactive: V.reactive }) }))
  const settle = async () => { for (let i = 0; i < 4; i++) { await new Promise(r => setTimeout(r, 0)); await m.nextTick() } }
  try {
    await app.open({ kind: 'list' }); await settle()
    const before = m.find('section.liff-list')
    assert.ok(before.children.length >= rooms.length)
    before.scrollTop = 1200
    void app.go({ kind: 'room', id: 'r30' }); await settle()
    assert.equal(app.state.page, 'room')
    assertNoEl(m, 'section.liff-list')
    void app.open({ kind: 'list' }); await settle()
    assert.equal(m.find('section.liff-list').scrollTop, 1200)
  } finally { m.unmount() }
})

test('#7875 抬頭的群組名只有一行，放不下用「…」，不折成兩行被切一半', () => {
  for (const d of ['min-width:0', 'overflow:hidden', 'text-overflow:ellipsis', 'white-space:nowrap']) assert.ok(rule('.liff-title').includes(d), d)
})
