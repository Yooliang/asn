// 別台電腦連到這台的夥伴終端（看畫面或打字）：原本是視窗上方一條紅條（含「結束」鈕），現在寫在對話底部那一條訊息列（開發紀律四之二，擁有者 2026-12-06）：
//   ・三種寫法（一位在看／一位在打字／多位）、名字再長也只截名字，「正在遠端操控／查看」不動；
//   ・優先級高過遠端打字、不留記錄、不自己消失（連線結束才撤回）、不屬於哪位夥伴（每個開著的對話窗格都寫同一句）；
//   ・本人在這台切到那位夥伴的「終端」＝結束別台對那位夥伴的連線（只結束那位的）；連線來時終端本來就開著，不踢本人；
//   ・沒有任何窗格看得到底部條時，把被連的夥伴的對話叫出來；獨立對話視窗從名單快照拿到同一份名單。
// 文字用真的夥伴名與設備名；時間用假時鐘（只收 5 秒那一種），證明這一條根本沒排計時。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mountComponent } from '../helpers/render.mjs'
import { jsSource } from '../helpers/js-module.mjs'
import { BAR_PRIORITY, BAR_PRIORITY_MAX } from '../../ui/lib/status/bar-status.mjs'
import { VIEWED_VERB, createViewedOpener, viewedBarLine, viewedBarShown, viewedIdsOf, viewedOpenTarget } from '../../ui/lib/term/term-viewed.mjs'

const hadVue = Object.getOwnPropertyDescriptor(globalThis, 'Vue')
const probe = mountComponent({ render() { return globalThis.Vue.h('i') } })
globalThis.Vue = probe.Vue
const { ChatPane } = await import('../../ui/lib/chat/chatpane.mjs')
probe.unmount()
if (hadVue) Object.defineProperty(globalThis, 'Vue', hadVue); else delete globalThis.Vue

const settle = async m => { for (let i = 0; i < 8; i++) { await new Promise(r => setTimeout(r, 0)); await m.nextTick() } }
const PID_A = 'p_' + 'a'.repeat(20), PID_B = 'p_' + 'b'.repeat(20)
const F = (o = {}) => ({ id: 'M1/' + PID_A, node: 'M1', agent: 'a', nick: 'asn西川', engine: 'claude', status: 'idle', partnerId: PID_A, ...o })
const V = (o = {}) => ({ id: 'v1', who: '30家用（指紋 1a2b3c4d）', window: 'asn西川', input: false, partnerId: PID_A, ...o })
const bar = m => m.find('.typing')
const barText = m => bar(m).textContent.replace(/\s+/g, ' ').trim()

function fakeFive() {
  const real = { st: globalThis.setTimeout, ct: globalThis.clearTimeout }
  const pending = new Map(), armed = []; let seq = 0
  globalThis.setTimeout = (f, ms, ...a) => { if (ms > 4000 && ms <= 12000) { const id = `five-${++seq}`; pending.set(id, f); armed.push(ms); return id } return real.st(f, ms, ...a) }
  globalThis.clearTimeout = id => { if (typeof id === 'string' && pending.has(id)) pending.delete(id); else real.ct(id) }
  return { pending, armed, fire() { const fs = [...pending.values()]; pending.clear(); fs.forEach(f => f()) }, restore() { globalThis.setTimeout = real.st; globalThis.clearTimeout = real.ct } }
}

// 外殼：拿到 ChatPane 實例（直接呼叫 setRemoteBar、toggleTerm），收它發的 bar-record、viewed-stop
let cp = null
const records = [], stops = []
const Shell = { inheritAttrs: false, render() { return globalThis.Vue.h(ChatPane, { ...this.$attrs, onBarRecord: e => records.push(e), onViewedStop: id => stops.push(id), ref: el => { cp = el } }) } }
const mountShell = async propsFn => { records.length = 0; stops.length = 0; const m = mountComponent(Shell, propsFn); await settle(m); return m }

// ---- 文字：三種寫法 ----
test('一位在看：「{名} 正在遠端查看」；一位在打字：「{名} 正在遠端操控」；沒有人連回 null', () => {
  assert.deepEqual(VIEWED_VERB, { view: '正在遠端查看', type: '正在遠端操控' })
  assert.deepEqual(viewedBarLine([V()]), { text: '30家用（指紋 1a2b3c4d） 正在遠端查看', tail: '正在遠端查看' })
  assert.deepEqual(viewedBarLine([V({ input: true })]), { text: '30家用（指紋 1a2b3c4d） 正在遠端操控', tail: '正在遠端操控' })
  assert.equal(viewedBarLine([]), null); assert.equal(viewedBarLine(undefined), null); assert.equal(viewedBarLine('oops'), null)
  assert.equal(viewedBarLine([{ who: '沒有連線編號的列' }]), null, '沒有連線編號的列不算')
})

test('名字裡有換行、連續空白、tab：壓成一行、去頭尾空白，同一台電腦換行不同寫法仍算同一個人（#2785）', () => {
  assert.deepEqual(viewedBarLine([V({ who: '  30家用\n（指紋\t1a2b3c4d）  ' })]), { text: '30家用 （指紋 1a2b3c4d） 正在遠端查看', tail: '正在遠端查看' })
  assert.doesNotMatch(viewedBarLine([V({ who: '筆電\r\n二樓' })]).text, /[\r\n\t]/, '顯示的字不含換行與 tab')
  assert.equal(viewedBarLine([V({ id: 'a', who: '筆電\n二樓' }), V({ id: 'b', who: '筆電 二樓', input: true })]).text, '筆電 二樓 正在遠端操控', '換行與空白寫法不同的同一個名字只算一個人')
  assert.equal(viewedBarLine([V({ who: ' \n\t ' })]).text, '一台電腦 正在遠端查看', '整個名字都是空白＝當沒有名字')
})

test('多位：「{第一位名}等 {n} 人正在遠端操控」——有人打字就寫操控、打字的排第一位；全部只看才寫查看；不加別的字', () => {
  const view = [V({ id: 'a', who: '筆電' }), V({ id: 'b', who: '手機' }), V({ id: 'c', who: '平板' })]
  assert.deepEqual(viewedBarLine(view), { text: '筆電等 3 人正在遠端查看', tail: '等 3 人正在遠端查看' })
  const mixed = [V({ id: 'a', who: '筆電' }), V({ id: 'b', who: '手機', input: true }), V({ id: 'c', who: '平板' })]
  assert.deepEqual(viewedBarLine(mixed), { text: '手機等 3 人正在遠端操控', tail: '等 3 人正在遠端操控' }, '打字的排前面、寫操控')
  assert.equal(viewedBarLine([V({ id: 'a', who: '筆電' }), V({ id: 'b', who: '手機', input: true })]).text, '手機等 2 人正在遠端操控')
  for (const l of [viewedBarLine(view), viewedBarLine(mixed)]) assert.doesNotMatch(l.text, /→|・|請|結束|終端|權限/, '沒有教學字、沒有「→ 哪位夥伴」、沒有「・」')
})

test('同一台電腦同時連這台的幾位夥伴只算一個人（有任何一條在打字就寫操控）；順序不看事件順序，字不會跳動', () => {
  const same = [V({ id: 'b', who: '筆電', partnerId: PID_B }), V({ id: 'a', who: '筆電', input: true })]
  assert.equal(viewedBarLine(same).text, '筆電 正在遠端操控', '兩條連線、同一台電腦＝一個人')
  const x = [V({ id: 'x', who: '甲' }), V({ id: 'y', who: '乙' })]
  assert.equal(viewedBarLine(x).text, viewedBarLine([...x].reverse()).text, '來的順序不同、字相同（HashMap 的順序不定）')
})

test('固定尾巴：tail 一定是整句的結尾，名字（中間）再長，「正在遠端操控／查看」都在不會被截的那一段', async () => {
  const { barTextParts } = await import('../../ui/lib/status/bar-status.mjs')
  for (const list of [[V({ who: '辦公室三樓會議室旁邊那台很久沒重開的舊電腦（指紋 1a2b3c4d，第一次連線）' })], [V({ input: true }), V({ id: 'b', who: '手機' })]]) {
    const l = viewedBarLine(list)
    assert.ok(l.text.endsWith(l.tail))
    const p = barTextParts(l.text, '', l.tail)
    assert.equal(p.head, ''); assert.equal(p.tail, l.tail.replace(/\s+/g, ' ')); assert.equal(p.mid + p.tail, l.text)
    assert.match(p.tail, /正在遠端(操控|查看)$/)
  }
})

test('名字與「正在遠端…」之間的空白算在名字那一段，固定尾巴開頭不帶空白；.bar-text 要是 white-space:pre 這個空白才留得住（拿掉任何一邊，名字就貼著「正在遠端…」）', async () => {
  const { barTextParts } = await import('../../ui/lib/status/bar-status.mjs')
  // 條是 flex，固定尾巴是獨立的區塊，區塊開頭的空白會被瀏覽器吃掉；而且字進條前被 oneLine 壓成單一一般空白（不間斷空白也會被洗掉），所以空白只能放名字那一段的結尾
  for (const input of [false, true]) {
    const l = viewedBarLine([V({ input })])
    assert.doesNotMatch(l.tail, /^\s/, '尾巴開頭沒有空白')
    const p = barTextParts(l.text, '', l.tail)
    assert.match(p.mid, /\S $/, '名字那一段結尾剛好一個空白'); assert.equal(p.mid + p.tail, l.text)
  }
  const many = viewedBarLine([V({ id: 'a', who: '筆電' }), V({ id: 'b', who: '手機' })])
  assert.doesNotMatch(barTextParts(many.text, '', many.tail).mid, /\s$/, '多位時名字直接接「等 n 人…」，名字那一段結尾沒有空白')
  const css = (await import('node:fs')).readFileSync(new URL('../../ui/themes/base/style.css', import.meta.url), 'utf8')
  assert.match(css, /\.bar-text\{[^}]*white-space:pre(?![-\w])/, '.bar-text 是 white-space:pre：結尾的空白不被吃掉（仍然一行、不折行）')
})

test('優先級：高過遠端打字送不出去的紅字，在 0～99 之內；引用 BAR_PRIORITY 的名字，呼叫端不寫數字', () => {
  assert.equal(BAR_PRIORITY.beingViewed, 95)
  assert.ok(BAR_PRIORITY.beingViewed > BAR_PRIORITY.remoteTyping && BAR_PRIORITY.beingViewed <= BAR_PRIORITY_MAX)
  for (const [k, v] of Object.entries(BAR_PRIORITY)) if (k !== 'beingViewed') assert.ok(v < BAR_PRIORITY.beingViewed, `${k} 比別台連線低`)
})

// ---- 真的掛載：底部條上的樣子 ----
test('一位在看：條上寫那一句（現有的紅色樣式 danger）、固定尾巴獨立一段、tooltip 是整句、沒有按鈕、不留記錄、沒排任何自己消失的計時', async () => {
  const t = fakeFive()
  const m = await mountShell(Vue => Vue.reactive({ friend: F(), log: [], noBar: true, beingViewed: [V()] }))
  try {
    assert.equal(barText(m), '30家用（指紋 1a2b3c4d） 正在遠端查看')
    assert.match(bar(m).className, /typing-remote/); assert.match(bar(m).className, /typing-danger/)
    const spans = [...bar(m).children]
    assert.deepEqual(spans.map(s => s.tagName), ['SPAN', 'SPAN'], '沒有固定頭：中間＋固定尾巴')
    assert.ok(spans[0].classList.contains('bar-text')); assert.equal(spans[0].textContent, '30家用（指紋 1a2b3c4d） ', '名字後面的空白算在名字這一段（尾巴開頭的空白在 flex 條裡會被吃掉）')
    assert.equal(spans[1].textContent, '正在遠端查看'); assert.equal(spans[1].classList.contains('bar-text'), false, '固定尾巴不是會被截的那一段')
    assert.equal(spans.every(s => s.getAttribute('title') === '30家用（指紋 1a2b3c4d） 正在遠端查看'), true, 'tooltip 就是整句（沒有另外的名冊）')
    assert.equal(bar(m).querySelector('button'), null, '條上沒有按鈕')
    assert.equal(records.length, 0, '不留記錄')
    assert.equal(t.pending.size, 0, '不排自己消失的計時（seconds: 0）'); assert.deepEqual(t.armed, [])
    t.fire(); await settle(m)
    assert.equal(barText(m), '30家用（指紋 1a2b3c4d） 正在遠端查看', '再久也還在，連線結束才撤回')
  } finally { t.restore(); m.unmount() }
})

test('名字再長：條上分兩段，名字在會被截的 .bar-text、「正在遠端操控」在 flex:none 的固定尾巴；多位時尾巴是「等 n 人正在遠端操控」', async () => {
  const long = '辦公室三樓會議室旁邊那台很久沒重開的舊電腦（指紋 1a2b3c4d，第一次連線）'
  const m = await mountShell(Vue => Vue.reactive({ friend: F(), log: [], noBar: true, beingViewed: [V({ who: long, input: true })] }))
  try {
    const spans = [...bar(m).children]
    assert.equal(spans[0].textContent, long + ' '); assert.ok(spans[0].classList.contains('bar-text'))
    assert.equal(spans[1].textContent, '正在遠端操控'); assert.match(spans[1].getAttribute('style'), /flex:\s*none|flex-grow:\s*0;\s*flex-shrink:\s*0/, '固定尾巴不縮（範本寫 flex:none）')
    m.unmount()
    const m2 = await mountShell(Vue => Vue.reactive({ friend: F(), log: [], noBar: true, beingViewed: [V({ who: long, input: true }), V({ id: 'v2', who: '手機' })] }))
    try {
      const s2 = [...bar(m2).children]
      assert.equal(s2[0].textContent, long); assert.equal(s2[1].textContent, '等 2 人正在遠端操控')
    } finally { m2.unmount() }
  } finally { try { m.unmount() } catch { /* 已經卸載 */ } }
})

test('先後：別台連線（95）蓋住遠端打字送不出去的紅字（90）；連線結束就撤回、底下的紅字露出來；全部沒了回到額度列', async () => {
  let props
  const m = await mountShell(Vue => (props = Vue.reactive({ friend: F(), log: [], noBar: true })))
  try {
    assert.ok(m.find('.typing .usage-bar'), '沒有人連線：額度列')
    // 底下那條紅字：真的 remoteBarState 對「打字送不出去」算出來的狀態（Rust 端回的白話，view_input.rs 的 TOO_FAST）
    const { remoteBarState } = await import('../../ui/lib/term/term-remote.mjs')
    const SEND_FAIL = '打太快了，這段沒有送出，請再試一次'
    cp.setRemoteBar('input', remoteBarState({ phase: 'typing', soon: false, note: '', warn: SEND_FAIL, main: { waiting: '' } })); await settle(m)
    assert.equal(barText(m), SEND_FAIL)
    props.beingViewed = [V({ input: true })]; await settle(m)
    assert.equal(barText(m), '30家用（指紋 1a2b3c4d） 正在遠端操控', '別台連線最上面（這一條不受打字紅字影響，照舊 95）')
    assert.equal(cp.bar.list()[0].priority, BAR_PRIORITY.beingViewed)
    props.beingViewed = []; await settle(m)
    assert.equal(barText(m), SEND_FAIL, '撤回後底下的露出來')
    cp.setRemoteBar('input', null); await settle(m)
    assert.ok(m.find('.typing .usage-bar'))
  } finally { m.unmount() }
})

test('連線的人變了：看→打字改寫「操控」、多一位改寫「等 2 人」、少一位退回、最後一位結束就撤回；不留任何記錄', async () => {
  let props
  const m = await mountShell(Vue => (props = Vue.reactive({ friend: F(), log: [], noBar: true, beingViewed: [V()] })))
  try {
    assert.match(barText(m), /正在遠端查看$/)
    props.beingViewed = [V({ input: true })]; await settle(m)
    assert.equal(barText(m), '30家用（指紋 1a2b3c4d） 正在遠端操控')
    props.beingViewed = [V({ input: true }), V({ id: 'v2', who: '手機' })]; await settle(m)
    assert.equal(barText(m), '30家用（指紋 1a2b3c4d）等 2 人正在遠端操控')
    props.beingViewed = [V({ id: 'v2', who: '手機' })]; await settle(m)
    assert.equal(barText(m), '手機 正在遠端查看')
    props.beingViewed = []; await settle(m)
    assert.ok(m.find('.typing .usage-bar'), '最後一位結束就撤回')
    assert.equal(records.length, 0)
  } finally { m.unmount() }
})

test('不屬於哪位夥伴：每個開著的對話窗格都寫同一句，換看另一位夥伴也不消失', async () => {
  const Pair = { inheritAttrs: false, props: ['a', 'b'], render() { const h = globalThis.Vue.h; return h('div', [h(ChatPane, { ...this.a }), h(ChatPane, { ...this.b })]) } }
  let a
  const m = mountComponent(Pair, Vue => {
    a = Vue.reactive({ friend: F(), log: [], noBar: true, beingViewed: [V()] })
    return { a, b: Vue.reactive({ friend: F({ id: 'M1/' + PID_B, partnerId: PID_B, nick: '小文' }), log: [], noBar: true, beingViewed: [V()] }) }
  })
  try {
    await settle(m)
    const bars = () => m.findAll('.typing').map(x => x.textContent.replace(/\s+/g, ' ').trim())
    assert.deepEqual(bars(), ['30家用（指紋 1a2b3c4d） 正在遠端查看', '30家用（指紋 1a2b3c4d） 正在遠端查看'])
    a.friend = F({ id: 'M1/p_' + 'c'.repeat(20), partnerId: 'p_' + 'c'.repeat(20), nick: '小武' }); await settle(m)
    assert.equal(bars()[0], '30家用（指紋 1a2b3c4d） 正在遠端查看', '換夥伴不會清掉這一句（它不屬於哪位夥伴）')
  } finally { m.unmount() }
})

// ---- 本人在這台切到那位夥伴的「終端」：結束別台的連線 ----
const termApi = { state: async () => ({ state: 'ok' }), available: async () => true, notices: async () => [] }
const fakeTerminal = () => { globalThis.Terminal = class { attachCustomWheelEventHandler() {} open() {} onData() {} write() {} dispose() {} resize() {} focus() {} clear() {} reset() {} loadAddon() {} get buffer() { return { active: { cursorY: 0, baseY: 0, length: 0 } } } } }

test('切到「終端」：只結束連到這位夥伴（夥伴代號相同）的連線；別位夥伴的、沒帶夥伴代號的不動；切回訊息不結束任何東西', async () => {
  fakeTerminal()
  const list = [V({ id: 'v1' }), V({ id: 'v2', input: true }), V({ id: 'v3', who: '手機', partnerId: PID_B }), V({ id: 'v4', who: '平板', partnerId: null })]
  const m = await mountShell(Vue => Vue.reactive({ friend: F(), log: [], selfNode: 'M1', termViewApi: termApi, eventHub: { subscribe: () => () => {}, readyFor: async () => {}, emit() {} }, beingViewed: list }))
  try {
    assert.equal(cp.canTermView, true, '這位夥伴在這台、終端在共用服務裡：有「終端」入口')
    assert.equal(barText(m), '30家用（指紋 1a2b3c4d）等 3 人正在遠端操控', '三台電腦連著（其中一台在打字）：不分連到哪位夥伴，每個窗格都寫同一句')
    cp.toggleTerm(); await settle(m)
    assert.equal(cp.termViewOn, true)
    assert.deepEqual([...stops].sort(), ['v1', 'v2'], '只結束連到這位夥伴的兩條')
    cp.toggleTerm(); await settle(m)
    assert.deepEqual([...stops].sort(), ['v1', 'v2'], '切回訊息不結束任何東西')
  } finally { m.unmount(); delete globalThis.Terminal }
})

test('連線來時本機終端本來就開著：不踢本人（#597），照常寫那一句；要結束就切走再切回來', async () => {
  fakeTerminal()
  let props
  const m = await mountShell(Vue => (props = Vue.reactive({ friend: F(), log: [], selfNode: 'M1', termViewApi: termApi, eventHub: { subscribe: () => () => {}, readyFor: async () => {}, emit() {} }, beingViewed: [] })))
  try {
    cp.toggleTerm(); await settle(m)
    assert.equal(cp.termViewOn, true); assert.deepEqual(stops, [], '終端打開時沒有人連線，沒東西可結束')
    props.beingViewed = [V({ id: 'v1' })]; await settle(m)
    assert.equal(barText(m), '30家用（指紋 1a2b3c4d） 正在遠端查看', '照常顯示')
    assert.deepEqual(stops, [], '終端本來就開著：不結束、不踢本人')
    assert.equal(cp.termViewOn, true, '本機終端還開著')
    cp.toggleTerm(); await settle(m); assert.deepEqual(stops, [], '切走不結束')
    cp.toggleTerm(); await settle(m)
    assert.deepEqual(stops, ['v1'], '切回來才結束')
  } finally { m.unmount(); delete globalThis.Terminal }
})

test('換成別位夥伴的窗格再切到終端：結束的是現在這位的連線，不是前一位的', async () => {
  fakeTerminal()
  let props
  const m = await mountShell(Vue => (props = Vue.reactive({ friend: F(), log: [], selfNode: 'M1', termViewApi: termApi, eventHub: { subscribe: () => () => {}, readyFor: async () => {}, emit() {} }, beingViewed: [V({ id: 'v1' }), V({ id: 'v3', partnerId: PID_B })] })))
  try {
    props.friend = F({ id: 'M1/' + PID_B, partnerId: PID_B, nick: '小文' }); await settle(m)
    cp.toggleTerm(); await settle(m)
    assert.deepEqual(stops, ['v3'])
  } finally { m.unmount(); delete globalThis.Terminal }
})

test('viewedIdsOf：沒有夥伴代號就一條都不認（不靠名字猜）', () => {
  assert.deepEqual(viewedIdsOf([V({ id: 'a' }), V({ id: 'b', partnerId: PID_B }), V({ id: 'c', window: 'asn西川', partnerId: null })], PID_A), ['a'])
  assert.deepEqual(viewedIdsOf([V()], ''), []); assert.deepEqual(viewedIdsOf([V()], undefined), []); assert.deepEqual(viewedIdsOf(null, PID_A), [])
})

// ---- 沒有任何窗格看得到底部條：把被連的夥伴的對話叫出來 ----
test('這次新出現的連線所指的夥伴才叫出來：本來就連著的不重複叫、不認得的夥伴代號不叫、沒帶代號不叫', () => {
  const friendIdOf = pid => ({ [PID_A]: 'M1/' + PID_A, [PID_B]: 'M1/' + PID_B })[pid] ?? ''
  assert.equal(viewedOpenTarget([], [V({ id: 'a' })], friendIdOf), 'M1/' + PID_A)
  assert.equal(viewedOpenTarget([V({ id: 'a' })], [V({ id: 'a' })], friendIdOf), '', '本來就連著的不再叫')
  assert.equal(viewedOpenTarget([V({ id: 'a' })], [V({ id: 'a' }), V({ id: 'b', partnerId: PID_B })], friendIdOf), 'M1/' + PID_B, '只看新來的那條')
  assert.equal(viewedOpenTarget([], [V({ partnerId: null })], friendIdOf), '', '舊的紀錄沒帶夥伴代號：不猜')
  assert.equal(viewedOpenTarget([], [V({ partnerId: 'p_' + 'f'.repeat(20) })], friendIdOf), '', '名單上沒有這位：不開')
  assert.equal(viewedOpenTarget([V()], [], friendIdOf), '', '連線結束不開任何東西')
})

test('哪些情況算「有窗格看得到底部條」：整合模式要主視窗看得到、目前分頁是對話、窄視窗沒停在名單；分開模式要有對話視窗開著而且看得到', () => {
  const ok = { merged: true, mainVisible: true, activeIsChat: true, listOnly: false }
  assert.equal(viewedBarShown(ok), true)
  for (const k of ['mainVisible', 'activeIsChat']) assert.equal(viewedBarShown({ ...ok, [k]: false }), false, `${k} 不成立：名單首頁、通知頁、設定頁、最小化的主視窗`)
  assert.equal(viewedBarShown({ ...ok, listOnly: true }), false, '窄視窗停在名單')
  assert.equal(viewedBarShown({ merged: false, chatsVisible: 0 }), false); assert.equal(viewedBarShown({ merged: false, chatsVisible: 2 }), true)
})

test('接線（名單視窗）：事件進來存起來並同步快照、再交給 createViewedOpener；它拿的是現在的名單、用夥伴代號組出的對話代號（不比名字）、既有的 barPaneShown 與 openChat', () => {
  const open = jsSource('ui/pages/list/chat-open.mjs')
  assert.match(open, /watchBeingViewed\(core\.hub, list => \{[^}]*beingViewed\.value = list[^}]*sync\(\)[^}]*openViewedChat\(prev, list\)/s)
  assert.match(open, /const openViewedChat = createViewedOpener\(\{\s*current: \(\) => beingViewed\.value,\s*friendIdOf: pid => \{ const fid = friendId\(info\.node, pid\); return fid && core\.friends\.has\(fid\) \? fid : '' \},\s*shown: barPaneShown,\s*open: openChat,/)
  assert.ok(open.indexOf('const openViewedChat = createViewedOpener') < open.indexOf('watchBeingViewed(core.hub'), '先建好再訂閱：事件一來就用得到')
  assert.match(open, /c\.op === 'viewed-stop'\) \{ if \(typeof c\.id === 'string' && c\.id\) await stopBeingViewed\(c\.id\) \}/, '獨立對話視窗請名單視窗結束連線')
  assert.doesNotMatch(open.slice(open.indexOf('const openViewedChat = createViewedOpener'), open.indexOf('async function barPaneShown')), /\.window\b|\.agent\b|\.nick\b/, '不用名字認夥伴')
})

// ---- 真的執行 createViewedOpener（不比對原始碼）：假的名單、假的「有沒有窗格看得到」、假的開對話，事件的先後與等待由測試控制 ----
const FRIEND_OF = { [PID_A]: 'M1/' + PID_A, [PID_B]: 'M1/' + PID_B }
const friendIdOf = pid => FRIEND_OF[pid] ?? ''
const gate = () => { let go; const wait = new Promise(r => { go = r }); return { wait, go } }
function openerRig({ shown = async () => false, open = async () => {} } = {}) {
  const seen = { shown: 0, opened: [], logs: [] }
  let list = []
  const opener = createViewedOpener({
    current: () => list,
    friendIdOf,
    shown: () => { seen.shown++; return shown() },
    open: id => { seen.opened.push(id); return open(id) },
    log: (what, why) => seen.logs.push(`${what} ${why}`),
  })
  // 跟名單頁的 watchBeingViewed 回呼一樣：先存下新名單，再呼叫 openViewedChat(舊名單, 新名單)
  const feed = next => { const prev = list; list = next; return opener(prev, next) }
  return { seen, feed, setList: next => { list = next } }
}

test('沒有窗格看得到底部條：連線一出現就打開被連那位夥伴的對話（用夥伴代號組出的對話代號）', async () => {
  const r = openerRig()
  await r.feed([V()])
  assert.deepEqual(r.seen.opened, ['M1/' + PID_A]); assert.equal(r.seen.shown, 1); assert.deepEqual(r.seen.logs, [])
})

test('已經有窗格看得到底部條：不開（紅字本來就看得到）', async () => {
  const r = openerRig({ shown: async () => true })
  await r.feed([V()])
  assert.deepEqual(r.seen.opened, []); assert.equal(r.seen.shown, 1)
})

test('沒帶夥伴代號、名單上沒有這位、連線結束、本來就連著的：連問窗格都不問、不開', async () => {
  const r = openerRig()
  await r.feed([V({ partnerId: null })]); await r.feed([]); await r.feed([V({ partnerId: 'p_' + 'f'.repeat(20) })])
  const same = [V({ id: 'keep' })]; r.setList(same); await r.feed(same)
  assert.equal(r.seen.shown, 0, '都不是「新出現、指到名單上的夥伴」，不用問'); assert.deepEqual(r.seen.opened, [])
})

test('等視窗回答的時候連線已經結束：不開（不為早就沒人在看的連線叫出對話）', async () => {
  const g = gate()
  const r = openerRig({ shown: () => g.wait.then(() => false) })
  const pending = r.feed([V()])
  r.setList([]); g.go()
  await pending
  assert.equal(r.seen.shown, 1, '有問過'); assert.deepEqual(r.seen.opened, [], '回來時連線已經沒了，不開')
})

test('等視窗回答的時候同一台電腦又連進來一條（同一位夥伴）：只開一次，不重複開', async () => {
  const g = gate()
  const r = openerRig({ shown: () => g.wait.then(() => false) })
  const first = r.feed([V({ id: 'a' })])
  const second = r.feed([V({ id: 'a' }), V({ id: 'b' })])
  g.go(); await Promise.all([first, second])
  assert.deepEqual(r.seen.opened, ['M1/' + PID_A], '兩條連線指的是同一位夥伴，只開一次'); assert.equal(r.seen.shown, 1, '第二個事件看到那位正在開，連問都不問')
})

test('等的時候第一條連線結束、同一位的第二條又進來：那位夥伴還有人在連，照常開一次', async () => {
  const g = gate()
  const r = openerRig({ shown: () => g.wait.then(() => false) })
  const first = r.feed([V({ id: 'a' })])
  const second = r.feed([V({ id: 'b' })])
  g.go(); await Promise.all([first, second])
  assert.deepEqual(r.seen.opened, ['M1/' + PID_A])
})

test('兩位不同的夥伴同時被連：各開各的', async () => {
  const g = gate()
  const r = openerRig({ shown: () => g.wait.then(() => false) })
  const a = r.feed([V({ id: 'a' })])
  const b = r.feed([V({ id: 'a' }), V({ id: 'b', who: '手機', partnerId: PID_B })])
  g.go(); await Promise.all([a, b])
  assert.deepEqual([...r.seen.opened].sort(), ['M1/' + PID_A, 'M1/' + PID_B])
})

test('開完之後又有新的連線、窗格仍然看不到：照常再開（「正在開」只管開的當下，不會永遠擋住）', async () => {
  const r = openerRig()
  await r.feed([V({ id: 'a' })])
  await r.feed([V({ id: 'a' }), V({ id: 'b' })])
  assert.deepEqual(r.seen.opened, ['M1/' + PID_A, 'M1/' + PID_A])
})

test('開不起來或問視窗失敗：不往外丟、寫一行原文，之後的連線照常處理', async () => {
  let boom = true
  const r = openerRig({ open: async () => { if (boom) throw new Error('視窗開不了') } })
  await r.feed([V({ id: 'a' })])
  assert.equal(r.seen.logs.length, 1); assert.match(r.seen.logs[0], /別台連線時沒能打開那位夥伴的對話 視窗開不了/)
  boom = false
  await r.feed([V({ id: 'a' }), V({ id: 'b' })])
  assert.deepEqual(r.seen.opened, ['M1/' + PID_A, 'M1/' + PID_A], '上一次失敗不會讓那位夥伴永遠打不開')
  const bad = createViewedOpener({ current: () => [V()], friendIdOf, shown: async () => { throw new Error('問不到視窗') }, open: async () => { throw new Error('不該被呼叫') }, log: (what, why) => bad.logs.push(why) })
  bad.logs = []
  await bad(undefined, [V()])
  assert.deepEqual(bad.logs, ['問不到視窗'])
})

test('接線（獨立對話視窗）：名單快照帶 beingViewed（開窗時的 hello 也會拿到目前有誰連著），視窗把它交給 ChatPane；切到「終端」時請名單視窗結束連線', () => {
  assert.match(jsSource('ui/pages/list/core-roster.mjs'), /emit\('asn:state', \{[^\n]*beingViewed: beingViewed\.value \}\)/)
  const chat = jsSource('ui/pages/chat/chat.js')
  assert.match(chat, /const beingViewed = computed\(\(\) => snap\.value\?\.beingViewed \?\? \[\]\)/)
  assert.match(chat, /viewedStop: vid => emit\('asn:cmd', \{ op: 'viewed-stop', id: vid \}\)/)
  assert.match(chat, /compactLimit, beingViewed, plain/, '回傳給畫面')
})
