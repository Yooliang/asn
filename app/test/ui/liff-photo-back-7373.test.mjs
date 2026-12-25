import { test } from 'node:test'
import assert from 'node:assert/strict'
import { assertNoEl, mountComponent } from '../helpers/render.mjs'
import { mountLiff } from '../../ui/lib/liff/liff-boot.mjs'

const shell = mountComponent({ render: () => null })
const { ChatPane } = await import('../../ui/lib/chat/chatpane.mjs')

const G = 'g0123456789ab', PIC = 'aaaaaaaa-bbbb-4ccc-8ddd-000000000001'
const row = { id: G, name: '客戶群', last_seq: 1, mine: [{ member: '~u:u1', unread: 0 }], members: [{ key: '~u:u1', label: '我', member_kind: 'human', mine: true }, { key: 'W~甲', label: '甲', member_kind: 'ai', mine: true }] }
const message = { seq: 1, body: '看圖', from: 'W~甲', from_kind: 'ai', at: '2026-12-24T00:00:00Z', attachments: [{ id: PIC, kind: 'image', name: 'a.webp', mime: 'image/webp', bytes: 44, width: 40, height: 30 }] }

function browser(start) {
  const entries = [{ path: start, state: null }]
  let at = 0
  const listeners = {}
  const pop = async () => { await null; listeners.popstate?.({ state: entries[at].state }) }
  return {
    location: { get pathname() { return entries[at].path }, search: '', hash: '' },
    history: {
      get state() { return entries[at].state },
      pushState: (state, _t, path) => { entries.splice(at + 1, Infinity, { path, state }); at += 1 },
      replaceState: (state, _t, path) => { entries[at] = { path, state } },
      back: () => { if (at > 0) { at -= 1; void pop() } },
    },
    addEventListener: (name, fn) => { listeners[name] = fn },
    get at() { return at },
  }
}

const settle = async () => { for (let i = 0; i < 15; i++) { await new Promise(r => setTimeout(r)); await shell.nextTick() } }

async function open() {
  const root = document.createElement('div')
  document.body.appendChild(root)
  const page = browser(`/c/${G}`)
  let vm = null, reads = 0
  const Vue = { ...shell.Vue, createApp: (...a) => (vm = shell.Vue.createApp(...a)) }
  const hostCall = async cmd => cmd === 'relay_rooms' ? { rooms: [row], left_rooms: [] } : cmd === 'relay_room_read' ? (reads += 1, { messages: [message], last_seq: 1 }) : {}
  const m = mountLiff({ Vue, login: { boot: async () => ({ ok: true }) }, hostCall, page, parts: { 'chat-pane': ChatPane }, el: root, log: () => {},
    photoApi: { fetch: async () => ({ data_url: 'data:image/webp;base64,UklGRg==' }), save: async () => {} } })
  await m.done
  await settle()
  const tapPhoto = async () => { root.querySelector(`[data-att="${PIC}"]`).click(); await settle() }
  const back = async () => { page.history.back(); await settle() }
  return { root, page, app: m.app, tapPhoto, back, reads: () => reads, close: () => { vm.unmount(); root.remove() } }
}

test('#7373 LINE 入口看照片時按返回：只關照片，人還在群組；再按才回清單', async () => {
  const p = await open()
  try {
    assert.equal(p.page.at, 1)
    const reads = p.reads()
    await p.tapPhoto()
    assert.ok(document.querySelector('.photo-viewer'))
    await p.back()
    assert.equal(p.reads(), reads, '不重開群組')
    assertNoEl(document, '.photo-viewer')
    assert.equal(p.app.state.page, 'room')
    await p.tapPhoto()
    assert.ok(document.querySelector('.photo-viewer'))
    await p.back()
    await p.back()
    assert.equal(p.app.state.page, 'list')
  } finally { p.close() }
})

test('#7373 用關閉鈕關照片：多的那筆歷程一起拿掉，按一次返回就回清單', async () => {
  const p = await open()
  try {
    const reads = p.reads()
    for (const time of ['第一次', '第二次']) {
      await p.tapPhoto()
      assert.equal(p.page.at, 2, time)
      document.querySelector('.photo-viewer [aria-label^="關"]').click()
      await settle()
      assertNoEl(document, '.photo-viewer')
      assert.equal(p.page.at, 1, time)
      assert.equal(p.app.state.page, 'room')
    }
    assert.equal(p.reads(), reads, '不重開群組')
    await p.back()
    assert.equal(p.app.state.page, 'list')
  } finally { p.close() }
})

test('#7373 訊息選單開著時按返回：只收選單，人還在群組', async () => {
  const p = await open()
  try {
    const openMenu = async () => { p.root.querySelector('.msg.has-menu .m-body').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 5, clientY: 5, button: 2 })); await settle() }
    await openMenu()
    assert.ok(document.querySelector('.msg-menu'))
    await p.back()
    assertNoEl(document, '.msg-menu')
    assert.equal(p.app.state.page, 'room')
    await openMenu()
    ;[...document.querySelectorAll('.msg-menu button')].find(b => b.textContent.includes('回覆')).click()
    await settle()
    assert.equal(p.page.at, 1)
    assert.ok(document.querySelector('.reply-bar'))
    await p.back()
    assert.equal(p.app.state.page, 'list')
  } finally { p.close() }
})

test.after(() => shell.unmount())
