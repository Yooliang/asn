// 對話最下面那一條（.typing）：高度一律 --bar-h、文字放不下用「…」截尾、條上沒有按鈕、固定頭尾不截（#2731 之後；#2762 起正在打字時條上不寫字）。
// 擁有者：「我可以接受內容變換來變換去，但是不要高度跟著變化」。真的版面高度由瀏覽器探測量（test/smoke/probes/barHeight.mjs，電腦與手機各三套外觀）；
// 這支守住它量不到的東西：樣式裡沒有寫死的高度數字、範本每一種內容的結構（.typing 內容行剛好兩行、標籤只准那幾種）、遠端狀態那幾句的字與固定尾巴（用真的狀態函式算出來）。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { INPUT_TEXT } from '../../ui/lib/term/term-remote-input.mjs'
import { REMOTE_TEXT, remoteBarState } from '../../ui/lib/term/term-remote.mjs'
import { mountComponent } from '../helpers/render.mjs'

// chatpane.mjs 在載入當下就解構全域 Vue，要用 mountComponent 共用的那一份真的 Vue（做法同 partner-op-lastrecv-2177.test.mjs）
const hadVue = Object.getOwnPropertyDescriptor(globalThis, 'Vue')
const probe = mountComponent({ render() { return globalThis.Vue.h('i') } })
globalThis.Vue = probe.Vue
const { ChatPane } = await import('../../ui/lib/chat/chatpane.mjs')
probe.unmount()
if (hadVue) Object.defineProperty(globalThis, 'Vue', hadVue); else delete globalThis.Vue

const UI = fileURLToPath(new URL('../../ui/', import.meta.url))
const read = f => fs.readFileSync(path.join(UI, f), 'utf8').replace(/\r\n/g, '\n')
const walk = d => fs.readdirSync(d, { withFileTypes: true }).flatMap(e => (e.isDirectory() ? (e.name === 'vendor' ? [] : walk(path.join(d, e.name))) : [path.join(d, e.name)]))
const settle = async m => { for (let i = 0; i < 6; i++) { await new Promise(r => setTimeout(r, 0)); await m.nextTick() } }

const NAME = 'asn阿藍'   // 示範用的夥伴名（長度與一般夥伴名相近）

// ---- 文字 ----
test('正在打字時底部條不寫字（#2762）：打字那一句與固定頭尾都拿掉了，舊的長句子也不在', () => {
  for (const k of ['typing', 'typingHead', 'typingTail']) assert.equal(INPUT_TEXT[k], undefined, `INPUT_TEXT.${k} 已拿掉`)
  const main = { waiting: INPUT_TEXT.waiting }
  assert.equal(remoteBarState({ phase: 'typing', soon: false, note: '', warn: '', main }), null, '打字中沒有警告：條上不寫字，回到額度列')
  for (const phase of ['starting', 'waiting', 'typing', 'ended']) {
    const s = remoteBarState({ phase, soon: false, note: '對方沒有允許', warn: '', main })
    assert.doesNotMatch(JSON.stringify(s), /遠端打字|含回答權限框|你打的字會直接送進那個視窗|正在「/, `${phase}：沒有舊句子`)
  }
})

test('快到期：兩個常數都是「1 分鐘後結束」；接在等待那一句後面用「・」連接（固定尾巴）；正在看、正在打字時只剩這一句', () => {
  assert.equal(REMOTE_TEXT.soon, '1 分鐘後結束')
  assert.equal(INPUT_TEXT.soon, '1 分鐘後結束')
  const waiting = remoteBarState({ phase: 'waiting', soon: true, note: '', warn: '', main: { waiting: REMOTE_TEXT.waiting } })
  assert.deepEqual(waiting, { text: '等那台電腦回應……・1 分鐘後結束', level: 'warn', tail: '・1 分鐘後結束' }, '等待中快到期：「・1 分鐘後結束」是固定的尾巴')
  for (const phase of ['watching', 'typing']) assert.deepEqual(remoteBarState({ phase, soon: true, note: '', warn: '', main: { waiting: INPUT_TEXT.waiting } }), { text: '1 分鐘後結束', level: 'warn' }, `${phase}：只剩這一句時整句就是它，不拆`)
})

test('打字送不出去的紅字：整句是它自己的（danger），不帶固定頭尾，快到期也不改它；結束的說明也不帶', () => {
  const main = { waiting: INPUT_TEXT.waiting }
  for (const soon of [false, true]) {
    const s = remoteBarState({ phase: 'typing', soon, note: '', warn: '打太快了，這段沒有送出，請再試一次', main })
    assert.deepEqual(s, { text: '打太快了，這段沒有送出，請再試一次', level: 'danger' })
    assert.equal(s.head, undefined); assert.equal(s.tail, undefined)
  }
  assert.equal(remoteBarState({ phase: 'ended', soon: false, note: '對方沒有允許', warn: '', main }).tail, undefined)
})

test('別台連到這台：視窗上方的紅條（含「結束」鈕）拿掉了，名單頁與所有樣式檔都沒有 .viewed-bar；字改寫在底部條（寫法見 being-viewed-bar.test.mjs）', () => {
  const html = read('pages/list/list.html')
  assert.doesNotMatch(html, /viewed-bar|不是你請按結束|stopBeingViewed\(v\.id\)/, '名單頁沒有紅條那一行')
  for (const f of walk(UI).filter(p => p.endsWith('.css'))) assert.doesNotMatch(fs.readFileSync(f, 'utf8'), /viewed-bar/, `${path.relative(UI, f)}：紅條的樣式一起拿掉`)
  // 底部條的範本還是只有那三段（固定頭、中間、固定尾），沒有為別台連線多出元件或按鈕
  assert.doesNotMatch(read('lib/chat/chatpane/template.mjs'), /viewed|beingViewed/, '範本不為這件事多一個節點，字走 createBarStatus')
})

// ---- 樣式：高度只引用 --bar-h，不再寫死 22／32／44 ----
const cssFiles = () => walk(UI).filter(f => f.endsWith('.css'))
// 去掉註解後切成 [{ sel, body }]；巢狀的 @media 裡的規則也會被切出來
const rulesOf = css => [...css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(m => ({ sel: m[1].trim().replace(/^@media[^{]*\{\s*/, ''), body: m[2] }))
const BAR_CLASSES = new Set(['typing', 'typing-op', 'typing-remote', 'typing-danger', 'typing-info', 'typing-ask', 'typing-warn', 'usage-strip', 'usage-strip-off', 'usage-bar', 'bar-text'])
// 規則的「主角」：逗號分開的每一段選擇器，最後一個複合選擇器上的 class 裡有底部列的 class
const aboutBar = sel => sel.split(',').some(s => { const last = s.trim().split(/[\s>+~]+/).pop(); return [...last.matchAll(/\.([\w-]+)/g)].some(m => BAR_CLASSES.has(m[1])) })
const barRules = () => cssFiles().flatMap(f => rulesOf(fs.readFileSync(f, 'utf8')).filter(r => aboutBar(r.sel)).map(r => ({ ...r, file: path.relative(UI, f).replace(/\\/g, '/') })))
const decl = (body, prop) => (body.match(new RegExp(`(?:^|;)\\s*${prop}\\s*:\\s*([^;]+)`)) || [])[1]?.trim()

test('底部列的樣式：全部 css（含三套外觀與手機）裡沒有任何一條寫死 height／min-height／max-height 的數字', () => {
  const rules = barRules()
  assert.ok(rules.length >= 15, `找得到底部列相關的規則（找到 ${rules.length} 條）`)
  for (const r of rules) for (const p of ['height', 'min-height', 'max-height']) {
    const v = decl(r.body, p)
    if (v !== undefined) assert.match(v, /^(?:var\(--bar-h\)|auto|0|100%|none)$/, `${r.file} 的「${r.sel}」${p}:${v} 不能寫死數字（要引用 --bar-h）`)
  }
})

test('底部列的樣式：--bar-h 只在 :root 定義一次、是 32px；.typing 用它；操作進度跟其他訊息一樣一行、固定高度；手機沒有另外的高度', () => {
  const base = read('themes/base/style.css').replace(/\s+/g, ' ')
  assert.equal(base.match(/--bar-h:/g).length, 1, '只定義一次')
  assert.match(base, /:root\{--bar-h:32px\}/)
  const all = barRules()
  const one = sel => { const r = all.filter(x => x.sel === sel); assert.equal(r.length, 1, `「${sel}」要剛好一條規則，找到 ${r.length}`); return r[0].body }
  const typing = one('.typing')
  assert.equal(decl(typing, 'height'), 'var(--bar-h)'); assert.equal(decl(typing, 'display'), 'flex'); assert.equal(decl(typing, 'align-items'), 'center')
  const op = one('.typing.typing-op')
  for (const p of ['height', 'min-height', 'max-height']) assert.equal(decl(op, p), undefined, `操作進度不另外定高度（${p}），一律吃 .typing 的 --bar-h`)
  assert.doesNotMatch(op, /white-space\s*:\s*normal|overflow\s*:\s*visible|overflow-wrap/, '操作進度也是一行、放不下用「…」截尾，不折行')
  const strips = all.filter(x => x.sel === '.usage-strip')
  assert.equal(strips.length, 2, `「.usage-strip」主規則加窄版（≤640）內距規則共兩條，找到 ${strips.length}`)
  for (const r of strips) assert.equal(decl(r.body, 'height'), undefined, '用量列沿用 .typing 的高度，不另外定（窄版那條也不准）')
  assert.equal(strips.filter(r => decl(r.body, 'display') === 'flex').length, 1, '主規則一條')
  assert.deepEqual(strips.filter(r => decl(r.body, 'display') !== 'flex').map(r => r.body.trim()), ['padding:0 var(--sp-2)'], '窄版那條只收左右內距')
  assert.equal(decl(one('.usage-bar'), 'height'), '100%', '用量列撐滿整條（手機整條可按）')
  assert.deepEqual(all.filter(r => r.file === 'themes/base/mobile.css' && /height/.test(r.body)).map(r => r.sel), [], '手機不再另外定底部列的高度')
  assert.equal(decl(one('.usage-strip-off'), 'display'), 'none', '額度列關掉時整條不佔位')
})

test('底部列的樣式：文字放不下用「…」截尾（.bar-text 可收縮）；已經沒有附加字與按鈕的樣式', () => {
  const all = barRules()
  const t = all.find(r => r.sel === '.bar-text').body
  assert.equal(decl(t, 'flex'), '0 1 auto'); assert.equal(decl(t, 'min-width'), '0'); assert.equal(decl(t, 'overflow'), 'hidden')
  assert.equal(decl(t, 'text-overflow'), 'ellipsis')
  assert.equal(decl(t, 'white-space'), 'pre', '一行不折行；用 pre 而不是 nowrap，名字那段結尾的空白才不被吃掉（別台連線那句「名字 」+「正在遠端…」，見 being-viewed-bar.test.mjs）')
  const remote = all.find(r => r.sel === '.typing.typing-remote').body
  assert.doesNotMatch(remote, /white-space\s*:\s*normal|overflow\s*:\s*visible/, '遠端狀態列不再折行或溢出')
  assert.ok(!all.some(r => r.sel === '.typing-extra' || /\.typing-remote\s+\.aero-btn/.test(r.sel)), '條上沒有附加字，也沒有為條上按鈕留的樣式')
  // 固定頭尾（別台連線的「正在遠端查看」「正在遠端操控」、等待中快到期的「・1 分鐘後結束」）不縮不截：範本裡用 style="flex:none"，不新增 class、也不多一條 .typing 的樣式規則
  assert.ok(!all.some(r => /\.typing>?\s*span/.test(r.sel)), '沒有另外為頭尾寫 .typing 底下的規則（提示清單 .typing 用處數只准減不准增）')
  assert.match(read('lib/chat/chatpane/template.mjs'), /<span v-if="barMsg\.head" style="flex:none"/)
})

// ---- 範本：條上只有兩種內容——訊息（一個 .bar-text，一行字）與額度列；沒有按鈕、沒有點擊 ----
const typingDiv = () => { const src = read('lib/chat/chatpane/template.mjs'); const i = src.indexOf('<div class="typing"'); return src.slice(i, src.indexOf('\n  </div>', i)).split('\n').slice(1) }

test('範本：.typing 只有兩種內容——訊息（中間一段包在 .bar-text 裡，可選的固定頭尾在它前後）與額度列；沒有按鈕、沒有點擊', () => {
  const lines = typingDiv().map(l => l.trim()).filter(Boolean)
  const branches = lines.filter(l => l.startsWith('<template v-'))
  assert.equal(branches.length, 2, '兩種內容：訊息、額度列')
  assert.match(branches[0], /^<template v-if="barMsg"><span v-if="barMsg\.head" style="flex:none" :title="barMsg\.title">\{\{ barMsg\.head \}\}<\/span><span class="bar-text" :title="barMsg\.title">\{\{ barMsg\.mid \}\}<\/span><span v-if="barMsg\.tail" style="flex:none" :title="barMsg\.title">\{\{ barMsg\.tail \}\}<\/span><\/template>$/)
  assert.match(branches[1], /^<template v-else-if="usageShown"><usage-bar /)
  const all = lines.join('\n')
  assert.doesNotMatch(all, /<button|<a\s|role="button"|@click/, '條上沒有按鈕、沒有點擊（只有滑鼠停住與按著暫停倒數的指標事件）')
})

test('範本守門：.typing 裡的內容行剛好兩行、標籤只有 template／span／usage-bar；多加一行或多一種標籤（例如在訊息旁再塞一個 <span v-if>）就紅', () => {
  const lines = typingDiv().map(l => l.trim()).filter(Boolean)
  assert.equal(lines.length, 2, `內容行剛好兩行（訊息、額度列），現在 ${lines.length} 行：\n${lines.join('\n')}`)
  const tags = [...new Set([...lines.join('\n').matchAll(/<\/?([a-zA-Z][\w-]*)/g)].map(m => m[1]))].sort()
  assert.deepEqual(tags, ['span', 'template', 'usage-bar'], '標籤只有這三種；要加別的，先改固定函式與這條守門並列給領隊')
  // 訊息那一行裡的 span：只有三個（固定頭、中間 .bar-text、固定尾），而且除了 v-if、:title、class="bar-text" 沒有別的屬性
  const spans = [...lines[0].matchAll(/<span\b([^>]*)>/g)].map(m => m[1].trim())
  assert.deepEqual(spans, ['v-if="barMsg.head" style="flex:none" :title="barMsg.title"', 'class="bar-text" :title="barMsg.title"', 'v-if="barMsg.tail" style="flex:none" :title="barMsg.title"'])
})

const F = (o = {}) => ({ id: 'M1/p1', node: 'M1', agent: 'a', nick: 'a', engine: 'claude', status: 'idle', partnerId: 'p_' + 'a'.repeat(20), ...o })
const mountPane = async propsFn => { const m = mountComponent(ChatPane, propsFn); await settle(m); return m }

test('真的掛載：等回信與夥伴操作進度的字都在 .bar-text 裡；兩種都只有一條 .typing', async () => {
  let props
  const m = await mountPane(V => (props = V.reactive({ friend: F({ waiting: true }), log: [], noBar: true, opNote: null })))
  try {
    assert.equal(m.findAll('.typing').length, 1)
    assert.equal(m.find('.typing .bar-text').textContent.trim(), '✎ 已送出，等對方回信…')
    props.opNote = { text: `${NAME}：已關閉`, phase: 'done' }
    await settle(m)
    const bar = m.find('.typing')
    assert.match(bar.className, /typing-op/)
    assert.equal(bar.querySelector('.bar-text')?.textContent.trim(), `${NAME}：已關閉`)
    assert.equal(bar.textContent.trim(), `${NAME}：已關閉`)
  } finally { m.unmount() }
})
