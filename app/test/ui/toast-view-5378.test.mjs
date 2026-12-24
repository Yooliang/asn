import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { toastView } from '../../ui/lib/notice/toast-notify.mjs'
import { autoAvatarDataUrl, isAvatarDataUrl } from '../../ui/lib/avatar/avatar.mjs'
import { demoUploadUrl } from '../png.mjs'

const UI = path.join(path.dirname(fileURLToPath(import.meta.url)), '../..', 'ui')
const params = obj => new URLSearchParams(obj)
const view = obj => toastView(params(obj), { isAvatarDataUrl, autoAvatarDataUrl })

test('#5378 右下角小視窗畫面模型：參數原樣帶入，上傳圖通過格式檢查就用上傳圖', () => {
  const av = demoUploadUrl()
  const t = view({ cid: 'M1/p1', title: '甲', line: '在嗎', status: 'busy', hue: '10', dp: '甲', av })
  assert.deepEqual(t, { cid: 'M1/p1', title: '甲', line: '在嗎', status: 'busy', hue: 10, dp: '甲', src: av })
})

test('#5378 右下角小視窗畫面模型：圖不合格式或沒帶圖，照對話鍵畫自動頭像', () => {
  for (const av of ['data:image/png;base64,AAAA', 'https://example.com/a.png', '']) {
    const t = view({ cid: 'M1/p1', title: '甲', line: '在嗎', av })
    assert.equal(t.src, autoAvatarDataUrl('M1/p1'), av)
  }
  assert.equal(view({ cid: 'M1/p1' }).src, autoAvatarDataUrl('M1/p1'))
})

test('#5378 右下角小視窗畫面模型：沒帶參數的預設值照舊', () => {
  const t = view({})
  assert.deepEqual({ ...t, src: '' }, { cid: '', title: '', line: '', status: 'online', hue: 210, dp: '?', src: '' })
  assert.equal(view({ hue: 'abc' }).hue, 210)
  assert.equal(view({ hue: '0' }).hue, 210)
})

test('#5378 右下角小視窗：toast 頁只剩掛載殼，畫面邏輯不在頁裡', () => {
  const page = fs.readFileSync(path.join(UI, 'pages/toast/toast.js'), 'utf8')
  assert.match(page, /^const t = toastView\(new URLSearchParams\(location\.search\), \{ isAvatarDataUrl, autoAvatarDataUrl \}\)$/m)
  assert.doesNotMatch(page, /autoAvatarDataUrl\(|isAvatarDataUrl\(|q\.get\(/)
  assert.equal(page.split('autoAvatarDataUrl').length - 1, 2, '頁裡只准 import 與傳入 toastView 各一次，不准自己呼叫或轉手')
  assert.equal(page.split('isAvatarDataUrl').length - 1, 2, '頁裡只准 import 與傳入 toastView 各一次，不准自己呼叫或轉手')
  assert.match(page, /toastApi\.click\(t\.cid\)/)
  assert.match(page, /^requestAnimationFrame\(\(\) => requestAnimationFrame\(\(\) => \{ toastApi\.painted\(\)\.catch\(\(\) => console\.warn\('\[ASN\]', '提示畫好回報失敗'\)\)/m)
  assert.match(page, /^await loadAvatarStyle\(currentAvatarStyle\(\)\)$/m, '頭像風格要先 await 載入，拿掉整行、只拿掉 await、或註解掉整行都要紅')
  assert.ok(page.search(/^await loadAvatarStyle\(currentAvatarStyle\(\)\)$/m) < page.search(/^const t = toastView\(/m), '頭像風格要先載入完才組畫面模型，分檔風格才不會先用預設風格定版')
})

const decodeCssEscapes = text => text.replace(/\\([0-9a-fA-F]{1,6})(?:\r\n|[ \t\n\f\r])?|\\(.)/gs, (_, hex, ch) => {
  if (!hex) return ch
  const cp = parseInt(hex, 16)
  return String.fromCodePoint(cp === 0 || cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff) ? 0xfffd : cp)
})
const cssPreludes = text => {
  const preludes = []
  let buf = '', quote = '', comment = false, depth = 0
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (comment) {
      buf += c
      if (c === '*' && text[i + 1] === '/') { buf += text[++i]; comment = false }
    } else if (quote) {
      buf += c
      if (c === '\\') {
        let hex = 0
        while (hex < 6 && /[0-9a-fA-F]/.test(text[i + 1] ?? '')) { buf += text[++i]; hex++ }
        if (hex) { if (text[i + 1] === '\r' && text[i + 2] === '\n') { buf += text[++i]; buf += text[++i] } else if (' \t\n\f\r'.includes(text[i + 1] ?? '')) buf += text[++i] }
        else if (i + 1 < text.length) { buf += text[++i]; if (text[i] === '\r' && text[i + 1] === '\n') buf += text[++i] }
      }
      else if (c === quote || c === '\n' || c === '\r' || c === '\f') quote = ''
    } else if (c === '/' && text[i + 1] === '*') { comment = true; buf += c }
    else if (c === '"' || c === "'") { quote = c; buf += c }
    else if (c === '{') { preludes.push(buf); buf = ''; depth++ }
    else if (c === '}') { buf = ''; depth = Math.max(0, depth - 1) }
    else if (c === ';' && depth >= 1) buf = ''
    else if (c === ';' && buf.trimStart().startsWith('@')) { preludes.push(buf); buf = '' }
    else buf += c
  }
  return preludes
}
const ESCAPED = '\ue000'
const normalizePrelude = text => {
  let out = '', quote = '', stringBuf = ''
  const flushString = () => { out += '"' + stringBuf.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\a ').replace(/\r/g, '\\d ').replace(/\f/g, '\\c ') + '"'; stringBuf = '' }
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (quote) {
      if (c === '\\') {
        const rest = text.slice(i)
        const cont = /^\\(?:\r\n|[\n\f\r])/.exec(rest)
        if (cont) { i += cont[0].length - 1; continue }
        const m = /^\\([0-9a-fA-F]{1,6})(?:\r\n|[ \t\n\f\r])?|^\\(.)/s.exec(rest)
        if (m) { stringBuf += decodeCssEscapes(m[0]); i += m[0].length - 1 }
      }
      else if (c === quote || c === '\n' || c === '\r' || c === '\f') { quote = ''; flushString() }
      else stringBuf += c
    } else if (c === '"' || c === "'") quote = c
    else if (c === '/' && text[i + 1] === '*') {
      const end = text.indexOf('*/', i + 2)
      const next = end < 0 ? '' : text[end + 2] ?? ''
      if (!(out.endsWith('.') && /[-\\\w]/.test(next))) out += ' '
      i = end < 0 ? text.length : end + 1
    } else if (c === '\\') {
      const m = /^\\([0-9a-fA-F]{1,6})(?:\r\n|[ \t\n\f\r])?|^\\(.)/s.exec(text.slice(i))
      if (m) {
        const decoded = decodeCssEscapes(m[0])
        out += /[-\w]/.test(decoded) || decoded.codePointAt(0) >= 0x80 ? decoded : ESCAPED
        i += m[0].length - 1
      }
    } else out += c
  }
  if (quote) flushString()
  return out
}
const TOAST_CLASSES = ['toast', 'toast-body', 'toast-page']
const quotedRanges = text => {
  const ranges = []
  let quote = '', start = -1
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (quote) {
      if (c === '\\') {
        let hex = 0
        while (hex < 6 && /[0-9a-fA-F]/.test(text[i + 1] ?? '')) { i++; hex++ }
        if (hex) { if (text[i + 1] === '\r' && text[i + 2] === '\n') i += 2; else if (' \t\n\f\r'.includes(text[i + 1] ?? '')) i++ }
        else if (i + 1 < text.length) { i++; if (text[i] === '\r' && text[i + 1] === '\n') i++ }
      }
      else if (c === quote || c === '\n' || c === '\r' || c === '\f') { ranges.push([start, i]); quote = '' }
    } else if (c === '"' || c === "'") { quote = c; start = i }
  }
  if (quote) ranges.push([start, text.length])
  return ranges
}
const attrHitsToast = prelude => {
  const ranges = quotedRanges(prelude)
  for (const m of prelude.matchAll(/\[\s*(?:(?:\*|[-\w\\]*)?\|)?\s*([-\w\\]+)\s*([~|^$*]?=)\s*(?:'((?:\\.|[^'\\])*)'|"((?:\\.|[^"\\])*)"|([-\w\\]+))\s*([isIS])?\s*\]/g)) {
    if (ranges.some(([a, b]) => m.index > a && m.index < b)) continue
    const [, attr, op, sq, dq, bare, flag] = m
    if (decodeCssEscapes(attr).toLowerCase() !== 'class') continue
    const raw = decodeCssEscapes(sq ?? dq ?? bare ?? '')
    const value = flag && flag.toLowerCase() === 'i' ? raw.toLowerCase() : raw
    if (!value) continue
    const hit = TOAST_CLASSES.some(toastClass =>
      op === '~=' || op === '=' ? toastClass === value :
      op === '*=' ? toastClass.includes(value) :
      op === '^=' ? toastClass.startsWith(value) :
      op === '$=' ? toastClass.endsWith(value) :
      op === '|=' ? toastClass === value || toastClass.startsWith(value + '-') : false)
    if (hit) return true
  }
  return false
}
const toastStyleFiles = entries => entries
  .filter(([, text]) => cssPreludes(text).some(prelude => {
    const outside = normalizePrelude(prelude)
    return /@import\b/i.test(outside.replace(/"(?:\\.|[^"\\])*"/g, '""')) || new RegExp(`\\.toast(?:-body|-page)?(?![-\\w${ESCAPED}\u0080-\uffff])`).test(outside.replace(/"(?:\\.|[^"\\])*"/g, '""')) || attrHitsToast(outside)
  }))
  .map(([rel]) => rel)
  .sort()

test('#5378 第三片：toast 頁殼保留，頁內沒有第二份預設值或樣式，樣式只在共用檔', () => {
  const page = fs.readFileSync(path.join(UI, 'pages/toast/toast.js'), 'utf8').replace(/\r\n/g, '\n')
  const html = fs.readFileSync(path.join(UI, 'pages/toast/toast.html'), 'utf8').replace(/\r\n/g, '\n')
  assert.equal(page, "import { blockContextMenu } from '../../lib/core/nomenu.mjs'\nimport { autoAvatarDataUrl, isAvatarDataUrl } from '../../lib/avatar/avatar.mjs'\nimport { currentAvatarStyle, loadAvatarStyle } from '../../lib/avatar/avatar-style.mjs'\nimport { toastView } from '../../lib/notice/toast-notify.mjs'\nimport { toastApi } from '../../lib/core/tauri.mjs'\nimport { installUiLog } from '../../lib/core/ui-log.mjs'\nimport { followLang } from '../../lib/i18n/lang-choice.mjs'\ninstallUiLog({ source: 'toast' })\nfollowLang()\n\nconst { createApp } = Vue\nawait loadAvatarStyle(currentAvatarStyle())\nconst t = toastView(new URLSearchParams(location.search), { isAvatarDataUrl, autoAvatarDataUrl })\n\ncreateApp({\n  setup() {\n    return { t, open: () => toastApi.click(t.cid) }\n  },\n}).mount('#app')\nrequestAnimationFrame(() => requestAnimationFrame(() => { toastApi.painted().catch(() => console.warn('[ASN]', '提示畫好回報失敗')) }))\nblockContextMenu(document)\n", 'toast.js 只准這份掛載殼：要加任何一行（預設值、別名、注入樣式都算）先把邏輯放進 toastView 或共用檔，真的要改殼就在同一張 PR 更新這份釘住的內容並說明')
  assert.equal(html, "<!doctype html>\n<html lang=\"zh-Hant\" class=\"toast-page\">\n<head>\n<meta charset=\"utf-8\">\n<meta name=\"viewport\" content=\"width=device-width,initial-scale=1\">\n<title>ASN 提示</title>\n<link rel=\"stylesheet\" href=\"../../themes/base/style.css\">\n<link rel=\"stylesheet\" href=\"../../themes/base/shared-look.css\">\n<link rel=\"stylesheet\" href=\"../../themes/aero/aero.css\" id=\"skin-aero-css\">\n<link rel=\"stylesheet\" href=\"../../parts/style-shell.css\">\n<link rel=\"stylesheet\" href=\"../../parts/style-chat-media.css\">\n<link rel=\"stylesheet\" href=\"../../parts/style-settings.css\">\n<link rel=\"stylesheet\" href=\"../../themes/base/kit.css\">\n<link rel=\"stylesheet\" href=\"../../themes/shared/skin-common.css\">\n<link rel=\"stylesheet\" href=\"../../themes/modern/modern.css\">\n<link rel=\"stylesheet\" href=\"../../themes/line/line.css\">\n<script src=\"../../themes/skin-boot.js\"></script>\n<script src=\"../../themes/lang-boot.js\"></script>\n</head>\n<body>\n<div id=\"app\" v-cloak>\n  <button class=\"toast\" @click=\"open\" aria-label=\"開啟對話\">\n    <div class=\"titlebar\"><span class=\"t-icon\"></span><span class=\"t-text\"><span class=\"brand\">Agent Sync Network Messenger</span></span></div>\n    <div class=\"toast-body\">\n      <div class=\"dp sm\" :class=\"'st-' + t.status\" :style=\"{ '--h': t.hue }\"><span><img :src=\"t.src\" alt=\"\"></span></div>\n      <div class=\"tx\"><b>{{ t.title }}</b><small>{{ t.line }}</small></div>\n    </div>\n  </button>\n</div>\n<script src=\"../../vendor/vue.global.prod.js\"></script>\n<script type=\"module\" src=\"toast.js\"></script>\n</body>\n</html>\n", 'toast.html 只准這份掛載殼：要加任何一行（兜底、v-bind 樣式、自帶 style 都算）先把邏輯放進 toastView、樣式放共用檔，真的要改殼就在同一張 PR 更新這份釘住的內容並說明')
  const css = []
  const walk = dir => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, e.name)
      if (e.isDirectory()) walk(full)
      else if (e.name.endsWith('.css')) css.push([path.relative(UI, full).split(path.sep).join('/'), fs.readFileSync(full, 'utf8')])
    }
  }
  walk(UI)
  assert.deepEqual(toastStyleFiles(css), [
    'parts/style-shell.css',
    'themes/aero/aero.css',
    'themes/base/style.css',
    'themes/shared/skin-common.css',
  ], '以 toast 名稱寫的樣式只准在這四支共用檔（結構、Aero 外框、內容色、modern／LINE 覆寫），新增落點要先收斂再改這份清單；不用 toast 名稱的結構選擇器靠審查把關')
  assert.deepEqual(toastStyleFiles([['x/new.css', '.toast{color:red}']]), ['x/new.css'], '別的檔新寫 .toast 要被抓到')
  assert.deepEqual(toastStyleFiles([['x/new.css', '/* .toast{color:red} */ .a{content:".toast"}']]), [], '註解與字串裡的 .toast 不是樣式，不誤報')
  assert.deepEqual(toastStyleFiles([['x/new.css', '.toastx{color:red} .my-toast{color:red}']]), [], '名字相像的 class 不是 .toast，不誤報')
  assert.deepEqual(toastStyleFiles([['x/new.css', '[class~="toast"]{color:red}']]), ['x/new.css'], '用屬性選擇器寫 .toast 樣式也要被抓到')
  for (const cssText of ['[class~="toast" i]{color:red}', '[CLASS~="toast"]{color:red}', '[*|class~="toast"]{color:red}', '[class*="toas"]{color:red}', '[class^="to"]{color:red}', '[class$="ast"]{color:red}', '.\\74 oast{color:red}', '.t\\6f ast{color:red}', '[class~="to\\61 st"]{color:red}', '.x{content:"\\""} .toast{color:red}', '@import "x.css";'])
    assert.deepEqual(toastStyleFiles([['x/new.css', cssText]]), ['x/new.css'], `繞過寫法要被抓到：${cssText}`)
  assert.deepEqual(toastStyleFiles([['x/new.css', '.a{content:\'[class~="toast"]\'}']]), [], '字串裡的屬性選擇器不是樣式，不誤報')
  for (const cssText of ['[class~="TOAST" i]{color:red}', '[class*="TOA" i]{color:red}', '.\\74\r\noast{color:red}', '[class~="to\\61\r\nst"]{color:red}', '.a{content:"x\n} .toast{color:red}'])
    assert.deepEqual(toastStyleFiles([['x/new.css', cssText]]), ['x/new.css'], `繞過寫法要被抓到：${cssText}`)
  for (const cssText of ['[title=".toast"]{color:red}', '[title=\'[class~="toast"]\']{color:red}', '[data-x="@import"]{color:red}', '.\\ffffff{color:red}'])
    assert.deepEqual(toastStyleFiles([['x/new.css', cssText]]), [], `不是 toast 樣式，不誤報也不崩潰：${cssText}`)
  for (const cssText of ['[title="a\\\\"] .toast{color:red}', '[title="\\5c "] .toast{color:red}', '[title="a\\\\"] [class~="toast"]{color:red}', './**/toast{color:red}'])
    assert.deepEqual(toastStyleFiles([['x/new.css', cssText]]), ['x/new.css'], `繞過寫法要被抓到：${cssText}`)
  for (const cssText of ['[title="a\\".toast"]{color:red}', '[title="\\22.toast\\22"]{color:red}', '.toast\\:hover{color:red}', '.to/**/ast{color:red}'])
    assert.deepEqual(toastStyleFiles([['x/new.css', cssText]]), [], `不是 toast 樣式，不誤報：${cssText}`)
  for (const cssText of ['/* " */ [class~="toast"]{color:red}', '[/*x*/class~="toast"]{color:red}', '[class/**/~="toast"]{color:red}', '[class~=/*x*/"toast"]{color:red}', '[class~="toast"/**/i]{color:red}', '[\\63 lass~="toast"]{color:red}', '[class~=to\\61 st]{color:red}', '[class~="TOAST" \\69]{color:red}', './**/\\74oast{color:red}', '[class~="to\\\nast"]{color:red}'])
    assert.deepEqual(toastStyleFiles([['x/new.css', cssText]]), ['x/new.css'], `繞過寫法要被抓到：${cssText}`)
  for (const cssText of ['/* [class~="toast"] */ .a{color:red}', '.toasté{color:red}', '.toast\\e9 {color:red}', '.a{--x:.toast; .b{color:red}}'])
    assert.deepEqual(toastStyleFiles([['x/new.css', cssText]]), [], `不是 toast 樣式，不誤報：${cssText}`)
  for (const cssText of ['[title="a\\a b"][class~="toast"]{color:red}', '[title="a\\d b"][class~="toast"]{color:red}', '[title="a\\c b"][class~="toast"]{color:red}'])
    assert.deepEqual(toastStyleFiles([['x/new.css', cssText]]), ['x/new.css'], `繞過寫法要被抓到：${cssText}`)
})

test('#5378 第三片：畫面規範登記位置 F 保留、位置 A 只放最需處理的事', () => {
  const spec = fs.readFileSync(path.join(UI, '..', '..', 'docs/畫面規範.md'), 'utf8')
  assert.ok(spec.includes('| A 視窗頂端橫幅 | 最需處理、影響整個 ASN 的狀態：有新版、要重新登入'), '位置 A 要寫明只放更新、重新登入這一級')
  assert.ok(spec.includes('| F | 保留的原生小視窗（擁有者選 1）'), '位置 F 登記要改成保留，不再寫未搬')
  assert.ok(!spec.includes('先照現況，未搬'), '舊的未搬登記不准回來')
  assert.ok(spec.includes('手機不跳新訊息橫幅，只照設定震動（擁有者 2026-12-20 裁示，#5501）'), '手機不跳橫幅的裁示要寫進規範')
})
