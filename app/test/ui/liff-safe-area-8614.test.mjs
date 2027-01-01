import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { mountComponent, assertNoEl } from '../helpers/render.mjs'

const probe = mountComponent({ render: () => null })
const hadVue = Object.getOwnPropertyDescriptor(globalThis, 'Vue')
globalThis.Vue = probe.Vue
const { LiffApp, createLiffApp } = await import('../../ui/lib/liff/liff-app.mjs')
test.after(() => { probe.unmount(); if (hadVue) Object.defineProperty(globalThis, 'Vue', hadVue); else delete globalThis.Vue })

const read = p => fs.readFileSync(new URL(`../../ui/${p}`, import.meta.url), 'utf8')
const css = read('parts/liff.css')
const html = read('pages/liff/liff.html')
const decls = sel => css.split('\n').filter(l => l.startsWith(`${sel}{`)).map(l => l.slice(sel.length + 1, -1)).join(';')
const SAFE = 'env(safe-area-inset-bottom,0px)'

test('#8614 入口鋪到 iPhone 底部橫條底下，所以最下面的東西都要留出底部安全區', () => {
  assert.match(html, /viewport-fit=cover/)
  assert.ok(decls('.liff-foot').split(';').includes(`padding:var(--sp-3) var(--sp-3) calc(var(--sp-3) + ${SAFE})`), `最下面那排按鈕：${decls('.liff-foot')}`)
  assert.ok(decls('.liff-list').split(';').includes(`padding:0 0 ${SAFE}`), `群組清單捲到底，最後一列要停在橫條上面：${decls('.liff-list')}`)
  assert.ok(decls('.liff-chat').split(';').includes(`border-bottom:${SAFE} solid var(--panel-soft)`), `群組頁整塊對話區的底下：${decls('.liff-chat')}`)
})

test('#8614 群組頁的安全區留在整塊對話區底下：輸入列和下面的錯誤提示條都在它上面，顏色跟它們一樣', () => {
  const pane = read('lib/chat/chatpane/template.mjs')
  assert.ok(pane.indexOf('<div class="compose-row"') > 0 && pane.indexOf('<div class="typing"') > pane.indexOf('<div class="compose-row"'), '對話窗格最底下是提示條，再上面才是輸入列')
  assert.match(read('themes/base/style.css'), /^\.typing\{[^}]*background:var\(--panel-soft\)/m)
  assert.match(read('themes/modern/modern.css'), /^:root\[data-skin="modern"\] \.m-chat \.compose-row\{[^}]*background:var\(--panel-soft\)/m)
})

test('#8614 規則對得上真的畫面：群組頁的對話窗格在 .liff-chat 裡；清單頁最下面就是清單，沒有按鈕列', async () => {
  const rooms = [{ id: 'r1', name: '案子', members: [{ member: '~u:a' }], mine: [{ member: '~u:a', unread: 0 }], last_body: '好', last_seq: 1, read_seq: 1 }]
  const hostCall = async cmd => (cmd === 'relay_rooms' ? { rooms } : { messages: [] })
  let app
  const m = mountComponent(LiffApp, V => ({ app: app = createLiffApp({ hostCall, nav: () => {}, log: () => {}, every: () => 1, reactive: V.reactive }) }))
  const settle = async () => { for (let i = 0; i < 4; i++) { await new Promise(r => setTimeout(r, 0)); await m.nextTick() } }
  try {
    await app.open({ kind: 'list' }); await settle()
    assert.equal(app.state.page, 'list')
    assert.ok(m.find('main.liff > section.liff-list:last-child'), '清單是這頁最後一塊')
    assertNoEl(m, '.liff-foot')
    void app.go({ kind: 'room', id: 'r1' }); await settle()
    assert.equal(app.state.page, 'room')
    assert.ok(m.find('main.liff > .liff-chat:last-child'), '對話區是這頁最後一塊')
    assert.ok(m.find('.liff-chat > chat-pane'), '對話窗格整個在 .liff-chat 裡')
  } finally { m.unmount() }
})
