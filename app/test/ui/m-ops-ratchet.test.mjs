import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { scanUi } from '../helpers/ui-class-scan.mjs'

const APP = fileURLToPath(new URL('../../', import.meta.url))
const GOLDEN = path.join(APP, 'test/golden/m-ops-shells.json')
const SHELL = 'ui/lib/core/dialog.mjs'
const SHARED_DRAWERS = { 'ui/lib/rooms/group-sheet.mjs': 'group', 'ui/lib/launch/model-picker.mjs': 'model-pick', 'ui/parts/relogin-drawer.mjs': 'relogin', 'ui/parts/add-pick-drawer.mjs': 'add-pick', 'ui/parts/quota-wall-drawer.mjs': 'quota-wall', 'ui/parts/urls-drawer.mjs': 'linkpick', 'ui/parts/secret-sheet.mjs': 'secret-ask', 'ui/parts/term-req-sheet.mjs': 'term-ask', 'ui/parts/leave-ask.mjs': 'narrow-leave', 'ui/parts/card-submit.mjs': 'card-submit', 'ui/parts/phone-frame.mjs': 'ops', 'ui/pages/list/list.html': 'usage', 'ui/parts/known-peers.mjs': 'peer-verify', 'ui/lib/partner/partner-ops-ui.mjs': 'partner-op', 'ui/parts/launch-dialogs.mjs': 'launch-notice', 'ui/parts/project-dialogs.mjs': 'project-dlg', 'ui/parts/account-dialogs.mjs': 'device-acct', 'ui/parts/cloud-claim.mjs': 'claim', 'ui/lib/partner/takeover.mjs': 'takeover', 'ui/lib/settings/settings-panel.mjs': 'tm-confirm', 'ui/parts/partner-note.mjs': 'partner-note' }
const UNUSED_DRAWERS = []
const FIXED_LAYERS = {
  '.m-ops.sheet': '共用抽屜外殼（dialog.mjs 的 stack 版型）',
  '.m-ops': '共用抽屜外殼的基底樣式（mobile.css 與皮膚遮罩色），手寫外殼已清零，m-ops-shells.json 的基準為空',
  '.m-ops:has(> .m-rl)': '授權抽屜原有的遮罩樣式，帶授權專用的遮罩色；token 三支 relogin-drawer 守門釘住它，要動得連同三支一起改，不屬於三個手寫抽屜搬家的範圍',
  '.dlg-back': '共用對話框外殼的遮罩（dialog.mjs 的 split 版型）',
  '.photo-viewer': '看圖全螢幕，不是抽屜',
  '.annot': '標註全螢幕，不是抽屜',
  '.drop-hint': '拖檔案進視窗時整個視窗的放開提示，只在拖著檔案時出現、不吃滑鼠事件，不是抽屜',
  '.voice-screen': '語音通話全螢幕，不是抽屜',
  '.msg-menu-layer': '訊息長按選單的整層遮罩，不是抽屜',
  '.msg-menu-layer .msg-menu-done': '訊息選單的「完成」鈕，貼在選單層裡',
  'body > .callview.mobile': '通話全螢幕，不是抽屜',
  '#web-login,#web-name': '網頁版登入與取名全螢幕，不是抽屜',
  '.asn-more-back': '「更多」選單的透明點擊攔截層，不畫面板',
  '.m-plus-back': '加號選單的透明點擊攔截層，不畫面板',
  '#app[v-cloak]~.boot-fail': '啟動失敗訊息，畫面還沒掛好時用',
  '.web-boot-note,.web-old-note': '網頁版與 LINE 入口載不完、系統太舊的說明，畫面還沒掛好時用',
  '#app[v-cloak]~#splash': '啟動畫面，畫面還沒掛好時用',
}
const UPDATE = 'ASN_GOLDEN_UPDATE=1 node --test test/ui/m-ops-ratchet.test.mjs'

const walk = dir => fs.readdirSync(path.join(APP, dir), { withFileTypes: true }).flatMap(e =>
  e.isDirectory() ? (e.name === 'vendor' ? [] : walk(`${dir}/${e.name}`)) : /\.(mjs|js|html)$/.test(e.name) ? [`${dir}/${e.name}`] : [])
const cssFiles = dir => fs.readdirSync(path.join(APP, dir), { withFileTypes: true }).flatMap(e =>
  e.isDirectory() ? (e.name === 'vendor' ? [] : cssFiles(`${dir}/${e.name}`)) : e.name.endsWith('.css') ? [`${dir}/${e.name}`] : [])
const fixedLayerSelectors = css => {
  const out = []
  for (const m of css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const body = m[2].replace(/\s/g, '')
    if (!/(^|;)position:fixed(;|$)/.test(body)) continue
    const bottom = /(^|;)bottom:[^;]+(;|$)/.test(body) || /(justify-content|align-items):(flex-end|end)(;|$)/.test(body)
    if (bottom || /(^|;)inset:0(;|$)/.test(body)) out.push(m[1].trim().replace(/\s+/g, ' '))
  }
  return out
}
const sources = new Map(walk('ui').map(f => [f, fs.readFileSync(path.join(APP, f), 'utf8')]))
const sorted = entries => Object.fromEntries([...entries].sort(([a], [b]) => a.localeCompare(b)))

const shellCounts = () => {
  const { byFile } = scanUi(APP, { re: /^m-ops(-panel)?$/, roleAny: false })
  const rows = [...byFile].flatMap(([cls, files]) => [...files].map(([file, n]) => ({ file, cls, n })))
    .filter(r => !r.file.endsWith('.css') && r.file !== SHELL)
  return sorted([...new Set(rows.map(r => r.file))].map(f => [f, sorted(rows.filter(r => r.file === f).map(r => [r.cls, r.n]))]))
}

const TAG = /<asn-dialog\b(?:"[^"]*"|'[^']*'|[^<>"'])*>|\bh\(\s*AsnDialog\b/g
const dialogs = [...sources].filter(([f]) => f !== SHELL).flatMap(([file, text]) => [...text.matchAll(TAG)].map(m => ({ file, tag: m[0] })))
const hasLayout = tag => /\s(?::|v-bind:)?layout=/.test(tag)
const isDrawer = tag => tag.startsWith('h(') || /\sv-bind="/.test(tag) || (hasLayout(tag) && !/\slayout="split"/.test(tag))
const onPhoneSide = file => file.startsWith('ui/parts/')
const noLayoutCounts = () => {
  const files = dialogs.filter(d => onPhoneSide(d.file) && !hasLayout(d.tag)).map(d => d.file)
  return sorted([...new Set(files)].map(f => [f, files.filter(x => x === f).length]))
}

const pushed = new Set([...sources.values()].flatMap(t => [...t.matchAll(/\bsheet: '([a-z-]+)'/g)].map(m => m[1])))

const lowered = golden => {
  const now = shellCounts(), bare = noLayoutCounts()
  const min = (base, actual) => Object.fromEntries(Object.entries(base).map(([k, n]) => [k, Math.min(n, actual?.[k] ?? 0)]).filter(([, n]) => n > 0))
  return {
    shells: Object.fromEntries(Object.entries(golden.shells).map(([f, row]) => [f, min(row, now[f])]).filter(([, row]) => Object.keys(row).length)),
    noLayout: min(golden.noLayout, bare),
    handBack: golden.handBack.filter(name => pushed.has(name)),
  }
}
if (process.env.ASN_GOLDEN_UPDATE === '1') fs.writeFileSync(GOLDEN, `${JSON.stringify(lowered(JSON.parse(fs.readFileSync(GOLDEN, 'utf8'))), null, 2)}\n`)
const golden = JSON.parse(fs.readFileSync(GOLDEN, 'utf8'))

test('#1763 R3 手寫的底部抽屜外殼只准減少（新抽屜用 <asn-dialog layout="stack">）', () => {
  assert.deepEqual(shellCounts(), golden.shells, `多了＝新抽屜請用共用外殼；少了＝跑 ${UPDATE} 把基準往下調（只會往下改）`)
})

test('#1763 R3 共用元件裡沒講版面的 <asn-dialog> 只准減少', () => {
  assert.deepEqual(noLayoutCounts(), golden.noLayout, `新的 <asn-dialog> 要寫 layout="split" 或 layout="stack"；少了＝跑 ${UPDATE}`)
})

test('#1763 R3 用共用外殼的抽屜都登記了記錄名稱，返回鍵接了 bindSheetBack', () => {
  assert.deepEqual([...new Set(dialogs.filter(d => isDrawer(d.tag)).map(d => d.file))].sort(), [...Object.keys(SHARED_DRAWERS), ...UNUSED_DRAWERS].sort(), '新的抽屜版對話框：在 SHARED_DRAWERS 登記它的記錄名稱，返回鍵用 bindSheetBack 接')
  for (const name of Object.values(SHARED_DRAWERS)) {
    assert.ok([...sources].some(([f, t]) => f.startsWith('ui/pages/') && (t.includes(`bindSheetBack({ record: '${name}'`) || t.includes(`bindNarrowBoxBack('${name}'`) || t.includes(`createBoxHold('${name}'`) || t.includes(`createSheetHold({ record: '${name}'`))), `「${name}」抽屜沒有接 bindSheetBack，系統返回鍵不會收它`)
    assert.ok(!pushed.has(name), `「${name}」已走 bindSheetBack，不要另外自己推記錄`)
  }
})

test('#1763 R3 手寫返回、還沒換成 bindSheetBack 的抽屜只准減少', () => {
  assert.deepEqual([...pushed].sort(), golden.handBack, `多了＝新抽屜的返回鍵用 bindSheetBack；少了＝跑 ${UPDATE}`)
})

test('#5702 新的底部面板或全螢幕遮罩（position:fixed 加貼底或 inset:0）一律紅：要用共用抽屜；真的不是抽屜才進白名單並寫理由', () => {
  const found = [...new Set(cssFiles('ui').flatMap(f => fixedLayerSelectors(fs.readFileSync(path.join(APP, f), 'utf8'))))].sort()
  assert.ok(found.length >= 10, '前提：掃得到既有的固定層，掃描規則沒有空過')
  assert.ok(found.includes('.m-ops.sheet') && found.includes('.photo-viewer'), '前提：已知的兩個一定掃得到')
  assert.deepEqual(found, Object.keys(FIXED_LAYERS).sort(), '多了＝新的自組面板，請改用 <asn-dialog layout="stack">；少了＝白名單過期，請刪掉那一行')
  assert.ok(Object.values(FIXED_LAYERS).every(why => why.length >= 6), '每一行都要寫理由')
})

test('#5702 掃描規則自己會抓：貼底固定層與全螢幕遮罩都算、一般浮動選單不算', () => {
  assert.deepEqual(fixedLayerSelectors('.a{position:fixed;bottom:0}.b{position:fixed;inset:0}.c{position:fixed;display:flex;justify-content:flex-end}.d{position:fixed;top:4px}.e{bottom:0}'), ['.a', '.b', '.c'])
})
