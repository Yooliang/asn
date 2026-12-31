import { beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { mountComponent } from '../helpers/render.mjs'
import { LiffApp, createLiffApp } from '../../ui/lib/liff/liff-app.mjs'
import { createWindowHub } from '../../ui/lib/core/event-hub.mjs'
import { cleanDrafts, draftsOf, quoteKey, setDraftKeeper } from '../../ui/lib/chat/draft-store.mjs'
import { followWindowDraft, keepWindowDrafts } from '../../ui/lib/chat/window-drafts.mjs'
import { createWebDrafts } from '../../ui/lib/web/web-drafts.mjs'
import { createAppDrafts, DRAFTS_LOAD_MS } from '../../ui/lib/chat/app-drafts.mjs'

const warm = mountComponent({ render: () => null })
globalThis.Vue = warm.Vue
const { ChatPane } = await import('../../ui/lib/chat/chatpane.mjs')
const { roomItems, roomPseudoFriend } = await import('../../ui/lib/mobile/mobile-rooms.mjs')
warm.unmount()
const V = warm.Vue
beforeEach(() => { globalThis.Vue = V })

const G = 'g0123456789ab', H = 'g0123456789ac'
const me = { key: '~u:u1', label: '小明', member_kind: 'human', mine: true }
const ai = { key: 'x:r2', label: '財務（阿華）', display_label: '財務（阿華）', name: '財務', member_kind: 'ai' }
const QUOTED = '↩ 回覆 財務（阿華）：第 2 則\n@財務（阿華） 這張發票請重開'
const line = seq => ({ seq, body: `第 ${seq} 則`, from: 'x:r2', from_kind: 'ai', from_display_label: '財務（阿華）', at: '2026-12-24T00:00:00Z' })
const settle = async m => { for (let i = 0; i < 12; i++) { await new Promise(r => setTimeout(r)); await m.nextTick() } }

async function liff(t) {
  const posts = [], wait = {}
  const call = async (cmd, args) => {
    if (cmd === 'relay_rooms') return { rooms: [G, H].map(id => ({ id, name: id === G ? '客戶群' : '別的群', last_seq: 3, mine: wait.nobody ? [] : [{ member: '~u:u1', unread: 0 }], members: [me, ai] })), left_rooms: [] }
    if (cmd === 'relay_room_read') { await wait.read; return { messages: [1, 2, 3].filter(s => s > args.since).map(line), last_seq: 3 } }
    if (/room_post/.test(cmd)) { posts.push(args.body); return { seq: 4 } }
    return {}
  }
  let app = null
  const m = mountComponent({ components: { LiffApp }, setup() { app = createLiffApp({ hostCall: call, nav() {}, reactive: globalThis.Vue.reactive, every: () => 0 }); return { app } }, template: '<LiffApp :app="app"/>' }, {}, { globals: { requestAnimationFrame: f => setTimeout(f) } })
  m.app.component('chat-pane', ChatPane)
  t.after(() => m.unmount())
  const pane = () => { let found = null; const walk = v => { if (v?.component) { if (v.component.type === ChatPane) found = v.component; walk(v.component.subTree) } for (const c of Array.isArray(v?.children) ? v.children : []) if (c && typeof c === 'object') walk(c) }; walk(m.app._instance?.subTree ?? m.app._container._vnode); return found }
  return {
    m, posts, wait, app, pane,
    go: async to => { await app.open(to); await settle(m) },
    reply: async () => { pane().setupState.startReply(pane().props.log[1], 1); await settle(m) },
    type: async text => { const box = m.find('textarea'); box.value = text; box.dispatchEvent(new m.window.Event('input', { bubbles: true })); await settle(m) },
    bar: () => m.findAll('.reply-bar-text').map(e => e.textContent),
    send: async () => { pane().setupState.send(); await settle(m) },
  }
}

test('#8484 回覆到一半回清單、看別的群組、再回來送出：引用和 @ 都還在；送出後不留，別的群組沒有', async t => {
  const p = await liff(t)
  await p.go({ kind: 'room', id: G })
  await p.reply()
  await p.type('這張發票請重開')
  await p.go({ kind: 'list' })
  await p.go({ kind: 'room', id: H })
  assert.deepEqual([p.bar(), p.m.find('textarea').value], [[], ''])
  await p.go({ kind: 'list' })
  await p.go({ kind: 'room', id: G })
  assert.deepEqual([p.bar(), p.m.find('textarea').value], [['回覆 財務（阿華）：第 2 則'], '這張發票請重開'])
  await p.send()
  assert.deepEqual(p.posts.map(x => [x.body, x.reply_to]), [[QUOTED, 2]])
  await p.go({ kind: 'list' })
  await p.go({ kind: 'room', id: G })
  assert.deepEqual([p.bar(), p.m.find('textarea').value], [[], ''])
})

test('#8484 按 ✕ 不回覆了：離開再回來也不會又出現，打的字照留', async t => {
  const p = await liff(t)
  await p.go({ kind: 'room', id: G })
  await p.reply()
  await p.type('先打著')
  await p.m.trigger(p.m.find('.reply-bar button'), 'click')
  await p.go({ kind: 'list' })
  await p.go({ kind: 'room', id: G })
  assert.deepEqual([p.bar(), p.m.find('textarea').value], [[], '先打著'])
})

test('#8484 LINE 入口：群組讀得慢，退回清單再點進去照樣轉圈，讀到了才顯示', async t => {
  const p = await liff(t)
  let go
  p.wait.read = new Promise(r => { go = r })
  void p.app.open({ kind: 'room', id: G }); await settle(p.m)
  assert.deepEqual([p.app.state.chat, !!p.pane()], ['busy', false])
  void p.app.open({ kind: 'list' }); await settle(p.m)
  void p.app.open({ kind: 'room', id: G }); await settle(p.m)
  assert.deepEqual([p.app.state.chat, !!p.pane()], ['busy', false])
  go(); await settle(p.m)
  assert.deepEqual([p.app.state.chat, p.pane()?.props.log.length], ['ready', 3])
})

test('#8484 LINE 入口：群組裡沒有自己的身分，寫出原因，不會一直轉圈或變成空白', async t => {
  const p = await liff(t)
  p.wait.nobody = true
  await p.go({ kind: 'room', id: G })
  assert.equal(p.app.state.chat, 'unreadable')
  assert.match(p.app.state.chatText, /沒有你的身分/)
})

const quote = { author: '財務（阿華）', excerpt: '第 2 則', shown: '第 2 則', seq: 2, index: 1, mention: '財務（阿華）' }
test('#8484 重開之後引用跟著打到一半的字回來；沒有字的引用、壞掉的引用不帶回來', t => {
  t.after(() => setDraftKeeper(null))
  const m = new Map(), storage = { getItem: k => m.get(k) ?? null, setItem: (k, v) => m.set(k, v), removeItem: k => m.delete(k) }
  const open = () => { setDraftKeeper(createWebDrafts({ storage, owner: () => 'a@example.com', log() {} })); return draftsOf(null) }
  const first = open()
  first.write('room:a', '重開')
  first.setQuote('room:a', quote)
  first.setQuote('room:b', quote)
  const again = open()
  assert.deepEqual([again.read('room:a'), again.quote('room:a'), again.quote('room:b')], ['重開', quote, null])
  assert.equal(again.quote('room:a'), again.quote('room:a'), '同一份引用每次拿到同一個物件')
  for (const bad of ['{壞的', '{"author":1,"excerpt":"x"}', 'null']) {
    again.write(quoteKey('room:a'), bad)
    assert.equal(again.quote('room:a'), null)
  }
  assert.deepEqual(cleanDrafts({ a: 'x', [quoteKey('a')]: '{}', [quoteKey('b')]: '{}' }), { a: 'x', [quoteKey('a')]: '{}' })
})

test('#8484 存檔讀得慢，這段時間已經在打新的字：不會把上次的引用接到新的字上', async () => {
  const later = []
  let load, fire
  const store = { load: () => new Promise(r => { load = r }), save: async () => {} }
  const ready = createAppDrafts({ store, onHide() {}, log() {}, timers: { setTimeout: (fn, ms) => { if (ms === DRAFTS_LOAD_MS) fire = fn; return 1 }, clearTimeout() {} } })
  fire()
  const keep = await ready
  keep.onLate(texts => later.push(texts))
  keep.save({ 'room:a': '新的字' })
  load({ texts: { 'room:a': '舊的字', [quoteKey('room:a')]: JSON.stringify(quote), 'room:b': '另一個', [quoteKey('room:b')]: JSON.stringify(quote) } })
  await new Promise(r => setTimeout(r))
  assert.deepEqual(later, [{ 'room:b': '另一個', [quoteKey('room:b')]: JSON.stringify(quote) }])
})

test('#8484 分開的對話視窗：關掉再開，引用跟著字回來；取消了就不回來', async t => {
  const regs = new Set()
  const listen = async (evt, fn) => { const r = { evt, fn }; regs.add(r); return () => regs.delete(r) }
  const emit = async (evt, p) => { for (const r of [...regs]) if (r.evt === evt) r.fn(p) }
  const beat = async () => { for (let i = 0; i < 5; i++) await new Promise(r => setTimeout(r)) }
  keepWindowDrafts({ hub: createWindowHub({ listen, emit }), emit, drafts: draftsOf({}) })
  const open = async () => {
    const hub = createWindowHub({ listen, emit }), drafts = draftsOf({}), scope = V.effectScope()
    scope.run(() => followWindowDraft({ hub, emit, drafts, key: () => 'p_a', watch: V.watch }))
    await beat()
    return { drafts, close: () => { scope.stop(); hub.dispose() } }
  }
  const one = await open()
  one.drafts.write('p_a', '重開')
  one.drafts.setQuote('p_a', quote)
  await beat(); one.close()
  const two = await open()
  assert.deepEqual([two.drafts.read('p_a'), two.drafts.quote('p_a')], ['重開', quote])
  two.drafts.setQuote('p_a', null)
  await beat(); two.close()
  const three = await open()
  assert.deepEqual([three.drafts.read('p_a'), three.drafts.quote('p_a')], ['重開', null])
  three.close()
})

const members = [me, { key: 'x:r1', label: '小寶', member_kind: 'human' }, { ...ai, mine: false }]
const friend = roomPseudoFriend(roomItems([{ id: 'g1', name: '專案群', members, mine: [{ member: '~u:u1' }] }])[0])
async function at(text, caret) {
  const m = mountComponent(ChatPane, { friend, log: [], enterSends: true })
  const box = m.find('textarea')
  box.value = text; box.dispatchEvent(new m.window.Event('input', { bubbles: true })); await m.nextTick()
  box.dispatchEvent(new m.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); await m.nextTick()
  Object.defineProperty(box, 'selectionStart', { configurable: true, get: () => caret })
  await m.trigger(box, 'click')
  const menu = m.findAll('.mention-menu .mention-name').length
  box.dispatchEvent(new m.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); await m.nextTick()
  const out = [menu > 0, m.emitted('send')?.[0]?.[0] ?? null, box.value]
  m.unmount()
  return out
}

test('#8484 游標點在打好的 @ 名字中間：不跳選單，Enter 照樣送出，名字不重複；還沒打完的照樣跳', async () => {
  const text = '@財務（阿華） 請看這份'
  assert.deepEqual(await at(text, 2), [false, text, ''])
  assert.deepEqual(await at('請 @財務（阿華）', 4), [false, '請 @財務（阿華）', ''])
  for (const end of ['」請看', '、請看', '；請看', '）請看', '…', '/明天', '-草稿']) {
    const text = `@財務（阿華）${end}`
    assert.deepEqual(await at(text, 2), end === '-草稿' ? [true, null, '@財務（阿華） ' + text.slice(2)] : [false, text, ''], end)
  }
  assert.deepEqual(await at('@財', 2), [true, null, '@財務（阿華） '])
  assert.deepEqual((await at('@財 請看', 2)).slice(0, 2), [true, null])
})

test('#8484 底下有一則沒送出的，往上捲著看時別人又講話：「捲到最新」照樣出現；自己又有一則沒送出就捲到底', async () => {
  const them = n => ({ k: 'them', id: `m${n}`, seq: n, t: n, text: `第 ${n} 則`, who: '小寶' }), unsent = n => ({ k: 'unsent', id: `u${n}`, n, t: 90 + n, text: '沒送出', why: '連不上' })
  const rows = n => Array.from({ length: n }, (_, i) => them(i + 1))
  for (const tail of [[], [unsent(1)]]) {
    let props, top = 0
    const m = mountComponent(ChatPane, W => (props = W.reactive({ friend, log: [...rows(10), ...tail], noBar: true })), {})
    const box = m.find('.msgs'), height = () => props.log.length * 100, clamp = v => Math.max(0, Math.min(v, height() - 300))
    Object.defineProperties(box, { scrollTop: { configurable: true, get: () => top, set: v => { top = clamp(v) } }, scrollHeight: { configurable: true, get: height }, clientHeight: { configurable: true, get: () => 300 } })
    const beat = async () => { for (let i = 0; i < 4; i++) await m.nextTick() }
    const scroll = async v => { top = clamp(v); box.dispatchEvent(new m.window.Event('scroll')); await beat() }
    const button = () => m.findAll('.to-latest-btn').length
    await beat(); await scroll(height()); await scroll(200)
    assert.equal(button(), 0)
    props.log = [...rows(11), ...tail]; await beat()
    assert.equal(button(), 1, tail.length ? '有沒送出的' : '沒有沒送出的')
    props.log = [...rows(11), ...tail, unsent(2)]; await beat()
    assert.deepEqual([button(), top], [0, clamp(height())])
    m.unmount()
  }
})
