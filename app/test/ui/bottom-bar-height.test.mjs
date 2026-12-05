// 對話最下面那一條（.typing）：高度一律 --bar-h、文字放不下用「…」截尾而按鈕一直在、遠端打字的字精簡（#2731 之後）。
// 擁有者：「我可以接受內容變換來變換去，但是不要高度跟著變化」。真的版面高度由瀏覽器探測量（test/smoke/probes/barHeight.mjs，電腦與手機各三套外觀）；
// 這支守住它量不到的東西：樣式裡沒有寫死的高度數字、範本每一種內容的結構、遠端打字那幾句的字（用真的機器名與夥伴名算出來）。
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

const MACHINE = '30家用', NAME = 'asn西川'   // 真實的機器名與夥伴名

// ---- 文字 ----
test('遠端打字那一句：「遠端打字・夥伴（機器）・含回答權限框」，舊的長句子不在了', () => {
  const t = INPUT_TEXT.typing(MACHINE, NAME)
  assert.equal(t, '遠端打字・asn西川（30家用）・含回答權限框')
  assert.doesNotMatch(t, /你打的字會直接送進那個視窗|正在「/)
})

test('快到期：兩個常數都是「1 分鐘後結束」；接在目前狀態後面用「・」連接，不是空格', () => {
  assert.equal(REMOTE_TEXT.soon, '1 分鐘後結束')
  assert.equal(INPUT_TEXT.soon, '1 分鐘後結束')
  const typing = remoteBarState({ phase: 'typing', soon: true, note: '', warn: '', main: { waiting: INPUT_TEXT.waiting, active: INPUT_TEXT.typing(MACHINE, NAME) }, danger: true })
  assert.deepEqual(typing, { text: '遠端打字・asn西川（30家用）・含回答權限框・1 分鐘後結束', level: 'danger' })
  const waiting = remoteBarState({ phase: 'waiting', soon: true, note: '', warn: '', main: { waiting: REMOTE_TEXT.waiting, active: '' }, danger: false })
  assert.deepEqual(waiting, { text: '等那台電腦回應……・1 分鐘後結束', level: 'warn' })
})

test('被看與被打字的紅條（視窗上方）：新句子，不再有舊句子，「結束」鈕還在', () => {
  const html = read('pages/list/list.html')
  const bar = html.split('\n').find(l => l.includes('class="viewed-bar"'))
  assert.ok(bar, '找得到紅條那一行')
  assert.ok(bar.includes('⚠ 遠端打字・{{ v.who }} → {{ v.window }}・含回答權限框｜不是你請按結束'), '打字的紅條')
  assert.ok(bar.includes('遠端看畫面・{{ v.who }} → {{ v.window }}｜不是你請按結束'), '看畫面的紅條')
  assert.doesNotMatch(bar, /可以回答權限框|如果不是你|正在這台的夥伴|正在看夥伴/)
  assert.match(bar, /<button class="aero-btn" type="button" @click="stopBeingViewed\(v\.id\)">結束<\/button>/)
})

// ---- 樣式：高度只引用 --bar-h，不再寫死 22／32／44 ----
const cssFiles = () => walk(UI).filter(f => f.endsWith('.css'))
// 去掉註解後切成 [{ sel, body }]；巢狀的 @media 裡的規則也會被切出來
const rulesOf = css => [...css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(m => ({ sel: m[1].trim().replace(/^@media[^{]*\{\s*/, ''), body: m[2] }))
const BAR_CLASSES = new Set(['typing', 'typing-op', 'typing-remote', 'typing-danger', 'typing-extra', 'typing-info', 'typing-ask', 'typing-warn', 'usage-strip', 'usage-strip-off', 'usage-bar', 'bar-text'])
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
  assert.equal(decl(one('.usage-strip'), 'height'), undefined, '用量列沿用 .typing 的高度，不另外定')
  assert.equal(decl(one('.usage-bar'), 'height'), '100%', '用量列撐滿整條（手機整條可按）')
  assert.deepEqual(all.filter(r => r.file === 'themes/base/mobile.css' && /height/.test(r.body)).map(r => r.sel), [], '手機不再另外定底部列的高度')
  assert.equal(decl(one('.usage-strip-off'), 'display'), 'none', '額度列關掉時整條不佔位')
})

test('底部列的樣式：文字放不下用「…」截尾（.bar-text 可收縮），按鈕不縮（flex:none）、附加字比主要文字先縮', () => {
  const all = barRules()
  const t = all.find(r => r.sel === '.bar-text').body
  assert.equal(decl(t, 'flex'), '0 1 auto'); assert.equal(decl(t, 'min-width'), '0'); assert.equal(decl(t, 'overflow'), 'hidden')
  assert.equal(decl(t, 'text-overflow'), 'ellipsis'); assert.equal(decl(t, 'white-space'), 'nowrap')
  // 附在後面的字（語音提示、夥伴操作進度）只拿剩下的位置（基底寬 0、有空位才長）、自己也用「…」截尾；否則它會把打字中的警示擠成零寬（360 寬的電腦視窗實測發生過）
  const extra = all.find(r => r.sel === '.typing-extra').body
  assert.equal(decl(extra, 'flex'), '1 1 0px'); assert.equal(decl(extra, 'min-width'), '0'); assert.equal(decl(extra, 'overflow'), 'hidden')
  assert.equal(decl(extra, 'text-overflow'), 'ellipsis'); assert.equal(decl(extra, 'white-space'), 'nowrap')
  assert.equal(decl(rulesOf(read('themes/base/style.css')).find(r => r.sel === '.aero-btn').body, 'flex'), 'none', '按鈕本來就是 flex:none')
  const remote = all.find(r => r.sel === '.typing.typing-remote').body
  assert.doesNotMatch(remote, /white-space\s*:\s*normal|overflow\s*:\s*visible/, '遠端狀態列不再折行或溢出')
})

// ---- 範本：每一種一行的內容，文字包在 .bar-text 裡，按鈕在文字旁邊（不在裡面）；操作進度不包 ----
const typingDiv = () => { const src = read('lib/chat/chatpane/template.mjs'); const i = src.indexOf('<div class="typing"'); return src.slice(i, src.indexOf('\n  </div>', i)).split('\n').slice(1) }

test('範本：.typing 的每一種內容——文字（含夥伴操作進度）都在 .bar-text 裡、按鈕不在裡面', () => {
  const branches = typingDiv().map(l => l.trim()).filter(l => l.startsWith('<template v-'))
  assert.equal(branches.length, 9, '九種內容（危險、語音、barFirst、操作進度、遠端、跳轉、照片、等回信、額度列）一種都沒少')
  for (const b of branches) {
    const inner = b.replace(/^<template [^>]*>/, '').replace(/<\/template>$/, '')
    if (b.includes('usageShown')) { assert.match(inner, /^<usage-bar /); continue }
    assert.match(inner, /^<span class="bar-text">[^<]*<\/span>/, `文字要包在 .bar-text：${b.slice(0, 60)}`)
    const textSpan = inner.match(/^<span class="bar-text">([^<]*)<\/span>/)[1]
    assert.doesNotMatch(textSpan, /button/, '按鈕不在 .bar-text 裡')
    const rest = inner.replace(/^<span class="bar-text">[^<]*<\/span>/, '')
    assert.doesNotMatch(rest.replace(/<button[\s\S]*?<\/button>/g, '').replace(/<span class="typing-extra"[^>]*>[^<]*<\/span>/g, ''), /\{\{/, `文字以外的只能是按鈕與附加字：${b.slice(0, 60)}`)
  }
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
