// 過渡期的漂移守門（#3179 階段 4 PR-1）：電腦窄版對話頁照手機現有畫面做成新元件（lib/roster/narrow-chat-head.mjs、narrow-ops-sheet.mjs、
// narrow-chat-view.mjs 的 NARROW_CHAT_PANE_PROPS），不改手機檔。擁有者決定手機最後直接用電腦窄版（階段 5），在那之前手機（pages/m/m.html）可能還會被修，
// 這支測試讀手機頁的原始碼，對照窄版元件的原文與實際渲染：標題列的 class 全集與順序、返回箭頭、頭像、狀態行、⋯、選單項目與順序、對話窗格的固定參數。
// 手機改了、窄版沒跟著改，這裡就紅，訊息開頭是「過渡期手機改了窄版要跟著改」。階段 5 手機換成窄版根畫面、手機那份退場時，這支測試與手機那份一起刪。
// 檢查寫成純函式 driftProblems(手機頁原文)：真的 m.html 要回空陣列；另有幾個「手機被改過的原文」要被抓到（守門自己的還原驗證）。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { mountComponent } from '../helpers/render.mjs'
import { NARROW_CHAT_PANE_PROPS, narrowHeadView, narrowOpsView } from '../../ui/lib/roster/narrow-chat-view.mjs'
import { NARROW_HEAD_TEMPLATE, NarrowChatHead } from '../../ui/lib/roster/narrow-chat-head.mjs'
import { NARROW_OPS_TEMPLATE, NarrowOpsSheet } from '../../ui/lib/roster/narrow-ops-sheet.mjs'
import { cases } from '../partner-menu-cases.mjs'

const read = rel => fs.readFileSync(new URL(`../../ui/${rel}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const PREFIX = '過渡期手機改了窄版要跟著改'

// ---------- 從手機頁切出三段 ----------
const slice = (src, from, to, what) => {
  const a = src.indexOf(from)
  if (a < 0) return { error: `${PREFIX}：手機頁找不到「${what}」的起點（${from}）；請確認它搬去哪裡、窄版元件要跟著對` }
  const b = src.indexOf(to, a + from.length)
  if (b < 0) return { error: `${PREFIX}：手機頁找不到「${what}」的終點（${to}）` }
  return { text: src.slice(a, b + to.length) }
}
const phoneParts = src => ({
  head: slice(src, '<header class="m-head m-chathead" :class="{ \'is-busy\'', '</header>', '對話頁標題列'),
  sheet: slice(src, `<div class="m-ops" v-if="nav.sheet === 'ops'"`, `<template v-else-if="ops.phase === 'rename'">`, '⋯ 選單（選單那一頁）'),
  pane: slice(src, '<chat-pane v-if="chatFriend"', 'ref="chatPaneEl">', '對話窗格'),
})

// ---------- class 全集（靜態的 class 與 :class 裡的名字；'st-' 這類結尾是橫線的當前綴） ----------
const classTokens = html => {
  const out = new Set()
  for (const m of html.matchAll(/(?<![:\w-])class="([^"]*)"/g)) for (const t of m[1].split(/\s+/).filter(Boolean)) out.add(t)
  // :class 裡的名字：物件的 key（'is-busy': 條件、on: 條件）、字串接上變數的前綴（'st-' + 狀態）；條件式裡拿來比較的字串（=== 'busy'）不算
  for (const m of html.matchAll(/:class="([^"]*)"/g)) {
    for (const q of m[1].matchAll(/'([\w-]+)'\s*[:+]/g)) out.add(q[1])
    for (const k of m[1].matchAll(/[{,]\s*(\w+)\s*:/g)) out.add(k[1])
  }
  return out
}
const diffSets = (a, b) => [[...a].filter(x => !b.has(x)), [...b].filter(x => !a.has(x))]

// 一份原文裡這幾個標記出現的先後順序（找不到的標記不排）
const orderOf = (html, marks) => marks.map(m => [m, html.indexOf(m)]).filter(([, i]) => i >= 0).sort((a, b) => a[1] - b[1]).map(([m]) => m)

// 兩邊都要找得到的小地方：同一個正規式對手機原文與窄版範本各比一次
const BOTH_HEAD = [
  ['返回鈕 class', /<button class="m-icon-btn m-back"/],
  ['返回箭頭的線條', /<path d="M15 4\.5L7\.5 12 15 19\.5"[^>]*stroke-width="2\.6"/],
  ['返回箭頭 28 見方', /<svg class="m-ic" viewBox="0 0 24 24" width="28" height="28"[^>]*><path d="M15 4\.5/],
  ['頭像 44 見方', /<img class="m-pic"[^>]*width="44" height="44">/],
  ['名牌頭像 28 見方', /<img class="m-plate-pic"[^>]*width="28" height="28">/],
  ['名牌的名字', /<b class="m-plate-name"/],
  ['名牌的副標與人數', /<small class="m-plate-sub"[\s\S]*<small class="m-plate-count"/],
  ['忙碌小標籤', /<span class="l-busy">/],
  ['標題與狀態行', /<div class="m-head-tx">[\s\S]*<div class="m-title"[\s\S]*<div class="m-conn"[\s\S]*<span class="m-conn-tx">/],
  ['⋯ 三個圓點', /<circle cx="5" cy="12" r="2\.4"[^>]*\/><circle cx="12" cy="12" r="2\.4"[^>]*\/><circle cx="19" cy="12" r="2\.4"/],
  ['⋯ 鈕 class', /class="m-icon-btn m-head-more"/],
  ['看終端鈕 class', /class="m-icon-btn m-head-term"/],
  ['群組離線名單', /<div class="m-head-offline"[\s\S]*class="m-offline-btn"[\s\S]*class="m-plus-back"[\s\S]*class="m-plus-menu m-offline-menu" [^>]*role="group" aria-label="離線的成員"/],
  ['離線名單可點的那幾列', /:class="\{ 'mem-pick': it\.key \}"/],
  ['通話鈕', /class="m-icon-btn m-head-call"[^>]*aria-label="通話" title="通話"/],
  ['喚醒鈕', /class="m-icon-btn m-head-call m-head-wake"[^>]*aria-label="喚醒" title="喚醒"/],
]
const BOTH_SHEET = [
  ['浮層與面板屬性', /<section class="m-ops-panel" data-toast-anchor="sheet" role="dialog" aria-modal="true" :aria-label=/],
  ['標題', /<h2 class="m-ops-h">/],
  ['用量那一列', /class="m-ops-item usage-menu-item"/],
  ['共用說明', /<p class="m-ops-shared"[^>]*role="note">/],
  ['管理項目的變灰與說明', /class="m-ops-item" :class="\{ off: !i\.ok \}" :aria-disabled="i\.ok \? 'false' : 'true'" :aria-describedby="i\.ok \? null : 'ops-why-' \+ i\.key"/],
  ['項目圖示與危險色', /<line-icon class="mi-ic" :class="\{ danger: isDangerItem\(i\) \}" :name="itemIcon\(i\)">/],
  ['項目文字與原因', /<span class="m-opt-t">[\s\S]*<small class="m-opt-why" :id="'ops-why-' \+ i\.key" v-if="!i\.ok && i\.why">/],
  ['取消鈕', /<button type="button" class="m-btn m-ops-cancel"[^>]*>取消<\/button>/],
]

// 窄版標題列根元素的底色 class 由 narrowHeadView 的 rootClass 產生（範本只寫 :class="view.rootClass"），也算窄版標題列的 class
const ROOT_CLASSES = Object.keys(narrowHeadView({ friend: cases()[0].friend }).rootClass)
const NARROW = { head: NARROW_HEAD_TEMPLATE, headClasses: ROOT_CLASSES, sheet: NARROW_OPS_TEMPLATE, props: NARROW_CHAT_PANE_PROPS }

export function driftProblems(phoneSrc, narrow = NARROW) {
  const problems = []
  const parts = phoneParts(phoneSrc)
  for (const [k, p] of Object.entries(parts)) if (p.error) problems.push(p.error)
  if (problems.length) return problems
  const { head, sheet, pane } = { head: parts.head.text, sheet: parts.sheet.text, pane: parts.pane.text }

  // 標題列：class 全集、順序、各小地方、底色規則
  const [onlyPhoneH, onlyNarrowH] = diffSets(classTokens(head), new Set([...classTokens(narrow.head), ...narrow.headClasses]))
  if (onlyPhoneH.length) problems.push(`${PREFIX}：手機標題列多了 class ${onlyPhoneH.join('、')}，窄版標題列（lib/roster/narrow-chat-head.mjs）沒有`)
  if (onlyNarrowH.length) problems.push(`${PREFIX}：窄版標題列多了 class ${onlyNarrowH.join('、')}，手機標題列已經沒有`)
  const HEAD_ORDER = ['m-back', 'class="m-plate"', 'm-head-term', 'm-head-offline', 'm-head-call"', 'm-head-wake', 'class="m-pic"', 'm-head-tx', 'm-head-more']
  const [po, no] = [orderOf(head, HEAD_ORDER), orderOf(narrow.head, HEAD_ORDER)]
  if (po.join() !== no.join()) problems.push(`${PREFIX}：標題列從左到右的順序不同\n  手機：${po.join(' → ')}\n  窄版：${no.join(' → ')}`)
  for (const [name, re] of BOTH_HEAD) {
    if (!re.test(head)) problems.push(`${PREFIX}：手機標題列的「${name}」寫法變了（${re}）`)
    if (!re.test(narrow.head)) problems.push(`${PREFIX}：窄版標題列的「${name}」跟手機不一樣（${re}）`)
  }
  if (!/headTone\(chatFriend\.status, chatFriend\) === 'busy'/.test(head)) problems.push(`${PREFIX}：手機標題列忙碌底色的規則變了，narrowHeadView 的 is-busy 要跟著改`)
  if (!/!chatFriend\.room && headTone\(chatFriend\.status, chatFriend\) === 'offline'/.test(head)) problems.push(`${PREFIX}：手機標題列離線底色的規則變了，narrowHeadView 的 is-offline 要跟著改`)

  // ⋯ 選單：class 全集、項目順序（窄版沒有手機長按名單才有的置頂）、各小地方
  const menuOnly = sheet.slice(0, sheet.indexOf('</template>'))
  const [onlyPhoneS, onlyNarrowS] = diffSets(classTokens(menuOnly), classTokens(narrow.sheet))
  if (onlyPhoneS.length) problems.push(`${PREFIX}：手機 ⋯ 選單多了 class ${onlyPhoneS.join('、')}，窄版選單（lib/roster/narrow-ops-sheet.mjs）沒有`)
  if (onlyNarrowS.length) problems.push(`${PREFIX}：窄版選單多了 class ${onlyNarrowS.join('、')}，手機選單已經沒有`)
  // [名稱, 手機的標記, 窄版的標記]：兩邊 v-for 的寫法不同，順序比的是名稱；置頂只有手機（從名單長按才有）
  const SHEET_MARKS = [
    ['標題', 'm-ops-h', 'm-ops-h'], ['用量', 'usage-menu-item', 'usage-menu-item'], ['置頂', 'pickPin', null], ['共用說明', 'm-ops-shared', 'm-ops-shared'],
    ['管理項目', 'v-for="i in opsView.rows"', 'v-for="i in view.rows"'], ['邀請與群組', 'v-for="g in groupItems"', 'v-for="g in view.groups"'], ['取消', 'm-ops-cancel', 'm-ops-cancel'],
  ]
  const nameOrder = (html, side) => SHEET_MARKS.map(([name, p, n]) => [name, (side === 0 ? p : n) ? html.indexOf(side === 0 ? p : n) : -1]).filter(([, i]) => i >= 0).sort((a, b) => a[1] - b[1]).map(([name]) => name)
  const [ps, ns] = [nameOrder(menuOnly, 0).filter(x => x !== '置頂'), nameOrder(narrow.sheet, 1)]
  if (!/pickPin/.test(menuOnly)) problems.push(`${PREFIX}：手機 ⋯ 選單不再有置頂那一列，請確認窄版選單要不要跟著調整（目前窄版刻意沒有）`)
  if (ps.length !== SHEET_MARKS.length - 1) problems.push(`${PREFIX}：手機 ⋯ 選單有項目的寫法變了，順序比對找不到（找到 ${ps.join('、')}）`)
  if (ps.join() !== ns.join()) problems.push(`${PREFIX}：⋯ 選單的項目順序不同\n  手機（不含置頂）：${ps.join(' → ')}\n  窄版：${ns.join(' → ')}`)
  for (const [name, re] of BOTH_SHEET) {
    if (!re.test(menuOnly)) problems.push(`${PREFIX}：手機 ⋯ 選單的「${name}」寫法變了（${re}）`)
    if (!re.test(narrow.sheet)) problems.push(`${PREFIX}：窄版 ⋯ 選單的「${name}」跟手機不一樣（${re}）`)
  }
  if (!/@click\.self="back"/.test(sheet.slice(0, 300))) problems.push(`${PREFIX}：手機 ⋯ 選單點浮層外面收起的寫法變了`)

  // 對話窗格：手機寫死的字面參數（:x="true"、x="字串"），逐個等於窄版的單一來源；固定外觀三個都取固定長相
  const literal = {}
  for (const m of pane.matchAll(/ :([a-z]+(?:-[a-z]+)*)="(true|false)"/g)) literal[m[1]] = m[2] === 'true'
  for (const m of pane.matchAll(/ ([a-z]+(?:-[a-z]+)*)="([^"]+)"/g)) if (!/^(ref|key|v-.*)$/.test(m[1])) literal[m[1]] = m[2]
  const camel = s => s.replace(/-(\w)/g, (_, c) => c.toUpperCase())
  const phoneProps = Object.fromEntries(Object.entries(literal).map(([k, v]) => [camel(k), v]))
  for (const k of ['dpMode', 'bubble', 'toolbar']) {
    if (!new RegExp(` :${k.replace(/[A-Z]/g, c => '-' + c.toLowerCase())}="fixedLook\\.${k}"`).test(pane)) problems.push(`${PREFIX}：手機對話窗格的 ${k} 不再取 fixedLook.${k}`)
    phoneProps[k] = narrow.props[k]
  }
  for (const [k, v] of Object.entries(phoneProps)) {
    if (!(k in narrow.props)) problems.push(`${PREFIX}：手機對話窗格多了固定參數 ${k}="${v}"，NARROW_CHAT_PANE_PROPS（lib/roster/narrow-chat-view.mjs）沒有`)
    else if (narrow.props[k] !== v) problems.push(`${PREFIX}：手機對話窗格的 ${k} 是 ${JSON.stringify(v)}，窄版是 ${JSON.stringify(narrow.props[k])}`)
  }
  for (const k of Object.keys(narrow.props)) if (!(k in phoneProps)) problems.push(`${PREFIX}：窄版固定參數 ${k} 手機已經不寫死了`)
  return problems
}

// ---------- 守門本身 ----------
const PHONE = read('pages/m/m.html')

test('漂移守門：手機現在的標題列、⋯ 選單、對話窗格固定參數，窄版元件都對得上', () => {
  assert.deepEqual(driftProblems(PHONE), [])
})

test('漂移守門的還原驗證：手機被改過的原文（多一個 class、少一個圓點、順序對調、參數變了、整段搬走）都抓得到', () => {
  const must = (src, re, why) => {
    const p = driftProblems(src)
    assert.ok(p.length > 0, `${why}：沒被抓到`)
    assert.ok(p.some(x => x.startsWith(PREFIX) && re.test(x)), `${why}：訊息不對\n${p.join('\n')}`)
  }
  const change = (from, to) => { assert.ok(PHONE.includes(from), `手機頁找不到 ${from}`); return PHONE.replace(from, to) }
  must(change('class="m-plate-count"', 'class="m-plate-count m-plate-new"'), /m-plate-new/, '標題列多 class')
  must(change('<circle cx="19" cy="12" r="2.4" fill="currentColor"/>', ''), /⋯ 三個圓點/, '少一個圓點')
  must(change(`:src="avOf(chatFriend)" alt="" width="44" height="44">`, `:src="avOf(chatFriend)" alt="" width="48" height="48">`), /頭像 44 見方/, '頭像尺寸變')
  must(change('aria-label="回夥伴" title="回夥伴"', 'aria-label="返回" title="返回"').replace('M15 4.5L7.5 12 15 19.5', 'M15 4L7 12 15 20'), /返回箭頭的線條/, '返回箭頭變')
  must(change('<button type="button" class="m-btn m-ops-cancel" @click="back">取消</button>', '<button type="button" class="m-btn m-ops-cancel" @click="back">關閉</button>'), /取消鈕/, '取消鈕字變')
  must(change(':hide-busy-warn="true"', ':hide-busy-warn="false"'), /hideBusyWarn/, '手機參數值變')
  must(change(':camera="true"', ':camera="true" :demo-flag="true"'), /demoFlag/, '手機多一個固定參數')
  must(change(':dp-mode="fixedLook.dpMode"', ':dp-mode="prefs.dpMode"'), /dpMode/, '固定外觀不再取固定長相')
  must(change(`<header class="m-head m-chathead" :class="{ 'is-busy'`, `<header class="m-head m-chathead" :class="{ 'is-quiet'`), /找不到「對話頁標題列」/, '標題列整段改了起點')
  const swapped = change('<img class="m-pic" :class="\'st-\' + chatFriend.status" :src="avOf(chatFriend)" alt="" width="44" height="44">', '').replace('<button class="m-icon-btn m-head-more"', '<img class="m-pic" :class="\'st-\' + chatFriend.status" :src="avOf(chatFriend)" alt="" width="44" height="44"><button class="m-icon-btn m-head-more"')
  must(swapped, /從左到右的順序不同/, '頭像挪到 ⋯ 旁邊')
  must(change(`<button v-for="g in groupItems"`, `<button v-for="x in groupItems"`).replace(/pickGroup\(g\.key\)/, 'pickGroup(x.key)').replace(`<button v-for="i in opsView.rows"`, `<button v-for="g in groupItems" :key="g.key" type="button" class="m-ops-item" @click="pickGroup(g.key)"><span>x</span></button><button v-for="i in opsView.rows"`), /項目順序不同/, '群組項目挪到管理項目前')
})

test('窄版元件實際渲染的 class 全集，等於它自己範本宣告的（沒有靠條件偷渡的 class）', () => {
  const byCase = new Map(cases().map(c => [c.name, c]))
  const friend = { ...byCase.get('claude|idle|P|ok').friend, device: '工作機', psm: '寫測試' }
  const roomF = { ...byCase.get('room|idle|P|ok').friend, psm: '3 人' }
  const offline = { label: '2 人離線', aria: 'a', title: 't', items: [{ key: 'k', label: '小明' }] }
  const rendered = new Set()
  const grab = (C, props) => {
    const m = mountComponent(C, props)
    try { for (const el of [m.container, ...m.findAll('*')]) for (const c of el.classList ?? []) rendered.add(c) } finally { m.unmount() }
  }
  const base = { friend, avatar: 'x', view: narrowHeadView({ friend, skin: 'line', hasOps: true, wake: false, call: { show: true }, term: { label: 't', line: 'term', on: true } }) }
  grab(NarrowChatHead, base)
  grab(NarrowChatHead, { friend, avatar: 'x', view: narrowHeadView({ friend, skin: 'line', hasOps: true, wake: true }) })
  grab(NarrowChatHead, { friend: { ...friend, status: 'busy' }, avatar: 'x', view: narrowHeadView({ friend: { ...friend, status: 'busy' }, skin: 'line', hasOps: true }) })
  grab(NarrowChatHead, { friend: { ...friend, status: 'offline' }, avatar: 'x', view: narrowHeadView({ friend: { ...friend, status: 'offline' }, hasOps: true }) })
  grab(NarrowChatHead, { friend: roomF, avatar: 'x', offlineOpen: true, view: narrowHeadView({ friend: roomF, skin: 'line', hasOps: true, offline }) })
  const sheetCase = cases().find(c => narrowOpsView({ friend: c.friend, ctx: c.ctx }).notes.length && narrowOpsView({ friend: c.friend, ctx: c.ctx }).groups.length)
  assert.ok(sheetCase, '要有同時有說明與群組項目的情境')
  grab(NarrowOpsSheet, { view: narrowOpsView({ friend: sheetCase.friend, ctx: sheetCase.ctx, usage: { label: '用量' } }) })
  const declared = new Set([...classTokens(NARROW_HEAD_TEMPLATE), ...ROOT_CLASSES, ...classTokens(NARROW_OPS_TEMPLATE)])
  const stray = [...rendered].filter(c => !declared.has(c) && ![...declared].some(d => d.endsWith('-') && c.startsWith(d)) && !/^(lic|usage-ic|usage-ic-\w+|danger|st-\w+)$/.test(c))
  assert.deepEqual(stray, [], '渲染出來卻沒在範本裡宣告的 class')
})
