import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mountComponent, assertNoEl } from '../helpers/render.mjs'

const hadVue = Object.getOwnPropertyDescriptor(globalThis, 'Vue')
const probe = mountComponent({ render() { return globalThis.Vue.h('i') } })
globalThis.Vue = probe.Vue
const { ChatPane } = await import('../../ui/lib/chat/chatpane.mjs')
probe.unmount()
if (hadVue) Object.defineProperty(globalThis, 'Vue', hadVue); else delete globalThis.Vue

const LIST = {
  commands: [{ name: 'compact', source: 'builtin', description: '壓縮目前的對話' }, { name: 'model', source: 'builtin', description: '切換模型' }, { name: 'effort', source: 'builtin', description: '' }, { name: 'mobile', source: 'plugin', description: '' }],
  models: ['default', 'opus'],
}
const settle = async (m, ms = 0) => { await new Promise(r => setTimeout(r, ms)); for (let i = 0; i < 8; i++) { await new Promise(r => setTimeout(r, 0)); await m.nextTick() } }
const claude = (id = '甲', o = {}) => ({ id, nick: id, engine: 'claude', status: 'idle', modLoaded: true, ...o })

const open = async ({ friend = claude(), list = () => LIST, enterSends = true, log = [] } = {}) => {
  let state
  const asked = [], sent = []
  const Shell = { inheritAttrs: false, render() { return globalThis.Vue.h(ChatPane, { ...this.$attrs, friend: state.friend, onSend: t => sent.push(t) }) } }
  const m = mountComponent(Shell, Vue => { state = Vue.reactive({ friend }); return { log, active: true, enterSends, commandsFor: list && (f => { asked.push(f.id); return list(f) }) } })
  await settle(m)
  const box = () => m.find('.composer textarea')
  const type = async (text, caret = text.length) => { box().value = text; box().selectionStart = box().selectionEnd = caret; await m.trigger(box(), 'input'); await settle(m) }
  const key = async k => { await m.trigger(box(), 'keydown', { key: k }); await settle(m) }
  const rows = () => m.findAll('.mention-menu .mention-name').map(e => e.textContent)
  return { m, state, box, type, key, rows, asked, sent }
}
const run = (name, opts, body) => test(name, async () => { const p = await open(opts); try { await body(p) } finally { p.m.unmount() } })

run('#6470 一對一打 / 跳出指令，組名與說明都在；打字會篩選', {}, async p => {
  await p.type('/')
  assert.deepEqual(p.rows(), ['/compact', '/model', '/effort', '/mobile'])
  assert.deepEqual(p.m.findAll('.mention-head').map(e => e.textContent), ['內建', '外掛'])
  assert.equal(p.m.find('.mention-menu').getAttribute('aria-label'), '選擇指令')
  assert.equal(p.m.find('.mention-desc').textContent, '壓縮目前的對話')
  await p.type('/mo')
  assert.deepEqual(p.rows(), ['/model', '/mobile'])
  await p.type('/zzz')
  assertNoEl(p.m, '.mention-menu', '沒有相符的不顯示')
})

run('#6470 選一項只填字、游標在最後、不送出；model 接著列可選模型', {}, async p => {
  await p.type('/ef')
  await p.key('Tab')
  assert.equal(p.box().value, '/effort ')
  assert.equal(p.box().selectionStart, 8)
  assertNoEl(p.m, '.mention-menu')
  await p.type('/mo')
  await p.key('Enter')
  assert.equal(p.box().value, '/model ')
  assert.deepEqual(p.rows(), ['default', 'opus'])
  await p.key('ArrowDown')
  await p.key('Enter')
  assert.equal(p.box().value, '/model opus')
  assertNoEl(p.m, '.mention-menu')
  assert.deepEqual(p.sent, [])
})

run('#6470 已經打完整的指令，按一次 Enter 就送出', {}, async p => {
  await p.type('/compact')
  assert.deepEqual(p.rows(), ['/compact'])
  await p.key('Enter')
  assert.deepEqual(p.sent, ['/compact'])
  assertNoEl(p.m, '.mention-menu')
})

run('#6470 Enter 設成換行時，打完整了按 Enter 是選定、不送出', { enterSends: false }, async p => {
  await p.type('/compact')
  await p.key('Enter')
  assert.equal(p.box().value, '/compact ')
  assert.deepEqual(p.sent, [])
})

run('#6470 按「傳送」、按 Esc、換到別的對話，選單都會關', {}, async p => {
  await p.type('/compact')
  await p.m.trigger(p.m.find('form.composer'), 'submit')
  await settle(p.m)
  assertNoEl(p.m, '.mention-menu', '送出後')
  await p.type('/')
  await p.key('Escape')
  assertNoEl(p.m, '.mention-menu', 'Esc 後')
  assert.equal(p.box().value, '/')
  await p.type('/')
  p.state.friend = claude('乙')
  await settle(p.m)
  assertNoEl(p.m, '.mention-menu', '換對話後')
  assert.equal(p.box().value, '')
})

for (const [why, friend, text] of [
  ['沒有外掛', claude('甲', { modLoaded: false }), '/'], ['離線或不知道有沒有外掛', claude('甲', { modLoaded: null }), '/'], ['不是 Claude', claude('甲', { engine: 'gemini' }), '/'],
  ['群組', { id: '群', nick: '群', room: true, engine: 'room', status: 'idle', modLoaded: true, mentionable: [] }, '/'], ['不是開在最前面', claude(), 'a/b'], ['路徑', claude(), '/usr/bin'],
]) run(`#6470 ${why}：不跳，而且沒有去要清單`, { friend }, async p => {
  await p.type(text)
  assertNoEl(p.m, '.mention-menu')
  assert.deepEqual(p.asked, [])
})

run('#6470 沒有接上清單來源時跟以前一樣：不跳、照常送出', { list: null }, async p => {
  const said = [], keep = [console.warn, console.error]
  console.warn = console.error = (...a) => said.push(a.join(' '))
  try { await p.type('/compact') } finally { [console.warn, console.error] = keep }
  assert.deepEqual(said, [])
  assertNoEl(p.m, '.mention-menu')
  await p.key('Enter')
  assert.deepEqual(p.sent, ['/compact'])
})

test('#6470 清單比較慢：先寫「正在讀取…」，這時 Enter 照樣送出；回來前換了人就不開', async () => {
  let give
  const p = await open({ list: () => new Promise(r => { give = r }) })
  try {
    await p.type('/')
    assertNoEl(p.m, '.mention-menu', '0.3 秒內不閃')
    await settle(p.m, 350)
    assert.equal(p.m.find('.mention-note').textContent, '正在讀取…')
    give(LIST)
    await settle(p.m)
    assert.equal(p.rows().length, 4)
    await p.type('/comp')
    await settle(p.m, 350)
    await p.key('Enter')
    assert.deepEqual(p.sent, ['/comp'])
    give(LIST)
    await settle(p.m)
    assertNoEl(p.m, '.mention-menu', '送出後才回來的不開')
    await p.type('/')
    p.state.friend = claude('乙')
    await settle(p.m)
    give(LIST)
    await settle(p.m, 350)
    assertNoEl(p.m, '.mention-menu', '換人後才回來的不開')
  } finally { p.m.unmount() }
})

test('#6470 讀不到：說明加「重試」，按了再要一次', async () => {
  let ok = false
  const p = await open({ list: () => (ok ? Promise.resolve(LIST) : Promise.reject(new Error('連不上'))) })
  try {
    await p.type('/')
    assert.match(p.m.find('.mention-note').textContent, /讀不到指令清單，可以直接打完送出/)
    ok = true
    await p.m.trigger(p.m.find('.mention-note .asn-btn'), 'click')
    await settle(p.m)
    assert.equal(p.rows().length, 4)
    assert.equal(p.asked.length, 2)
  } finally { p.m.unmount() }
})

run('#6470 正在回覆某一則時不跳；開著時按了回覆就關', { log: [{ k: 'them', t: Date.now(), text: '你好', who: '甲', seq: 7 }] }, async p => {
  await p.type('/')
  assert.equal(p.rows().length, 4)
  await p.m.trigger(p.m.find('.msgs .msg .m-body'), 'contextmenu')
  await settle(p.m)
  await p.m.trigger(p.m.find('.msg-menu-item[data-key="reply"]'), 'click')
  await settle(p.m)
  assert.ok(p.m.find('.reply-bar'), '進入回覆')
  assertNoEl(p.m, '.mention-menu')
  await p.type('/co')
  assertNoEl(p.m, '.mention-menu')
  assert.equal(p.asked.length, 1, '回覆中不去要清單')
})

test('#6470 清單回來前就離開打字框：不跳', async () => {
  let give
  const p = await open({ list: () => new Promise(r => { give = r }) })
  try {
    await p.type('/')
    await p.m.trigger(p.box(), 'blur')
    await settle(p.m, 350)
    assertNoEl(p.m, '.mention-menu', '不寫「正在讀取…」')
    give(LIST)
    await settle(p.m)
    assertNoEl(p.m, '.mention-menu', '回來了也不開')
  } finally { p.m.unmount() }
})

test('#6470 打進終端時不跳、也不去要清單；選單開著時切到終端就關', async () => {
  let pane, state
  const asked = []
  const Pane = { ...ChatPane, components: { ...ChatPane.components, TermView: { props: ['partnerId'], setup: () => () => null } } }
  const Shell = { inheritAttrs: false, render() { return globalThis.Vue.h(Pane, { ...this.$attrs, friend: state.friend, ref: el => { if (el) pane = el } }) } }
  const termViewApi = { state: async () => ({ state: 'ok' }), input: async () => ({}) }
  const m = mountComponent(Shell, Vue => { state = Vue.reactive({ friend: { ...claude('M1/a'), node: 'M1', agent: 'a', partnerId: `p_${'a'.repeat(20)}` } }); return { log: [], active: true, selfNode: 'M1', termViewApi, commandsFor: f => { asked.push(f.id); return LIST } } })
  const type = async text => { const b = m.find('.composer textarea'); b.value = text; b.selectionStart = b.selectionEnd = text.length; await m.trigger(b, 'input'); await settle(m) }
  try {
    await settle(m)
    await type('/')
    assert.equal(m.findAll('.mention-menu .mention-name').length, 4)
    pane.toggleTerm()
    await settle(m)
    assert.equal(pane.termCompose, true)
    assertNoEl(m, '.mention-menu', '切到終端後')
    await type('/co')
    assertNoEl(m, '.mention-menu', '打進終端時')
    assert.deepEqual(asked, ['M1/a'])
  } finally { m.unmount() }
})
