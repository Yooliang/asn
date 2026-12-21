import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { toastView } from '../../ui/lib/notice/toast-notify.mjs'
import { autoAvatarDataUrl, isAvatarDataUrl } from '../../ui/lib/avatar/avatar.mjs'
import { demoUploadUrl } from '../png.mjs'
import { stripCssComments, stripHtmlComments, stripSlashComments } from '../helpers/name-key-strip.mjs'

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

const toastStyleFiles = entries => entries
  .filter(([, text]) => /\.toast(?:-body|-page)?(?![\w-])/.test(stripCssComments(text).replace(/"[^"]*"|'[^']*'/g, "''")))
  .map(([rel]) => rel)
  .sort()

test('#5378 第三片：toast 頁殼保留，頁內沒有第二份預設值或樣式，樣式只在共用檔', () => {
  const page = stripSlashComments(fs.readFileSync(path.join(UI, 'pages/toast/toast.js'), 'utf8'))
  const html = stripHtmlComments(fs.readFileSync(path.join(UI, 'pages/toast/toast.html'), 'utf8'))
  assert.doesNotMatch(page, /['"`]online['"`]|\b210\b|['"`]\?['"`]|status\s*[:=]|hue\s*[:=]|dp\s*[:=]/, '狀態、色相、縮寫的預設值只准在 toastView，頁裡不准再寫一份')
  assert.doesNotMatch(page, /\bt\.(?:status|hue|dp|src)\b|\bt\s*\[\s*['"`](?:status|hue|dp|src)['"`]\s*\]|\{[^}]*\b(?:status|hue|dp|src)\b[^}]*\}\s*=\s*t\b|\b(?:const|let|var)\s+\w+\s*=\s*t\s*[;\n]/, '掛載殼不准再碰狀態、色相、縮寫、頭像（點、括號、解構、別名都算），畫面模型組好就整包交給畫面')
  assert.doesNotMatch(page, /\.style\b|insertRule|cssText|styleSheet|adoptedStyleSheets/, '掛載殼不准注入或改樣式，樣式只准在共用樣式檔')
  assert.doesNotMatch(html, /['"`]online['"`]|\b210\b|['"`]\?['"`]|\|\||\?\?/, 'toast 頁的畫面也不准寫預設值或兜底，預設值只准在 toastView')
  assert.doesNotMatch(html, /<style[\s>]|\sstyle\s*=/i, 'toast 頁不准自帶樣式區塊或靜態 style，樣式只准在共用樣式檔')
  assert.deepEqual(html.match(/:style\s*=/g) ?? [], [':style='], 'toast 頁只准一處動態 style 綁定（色相變數），其餘樣式走共用樣式檔')
  assert.ok(html.includes(`:style="{ '--h': t.hue }"`), '唯一一處 :style 只能把 toastView 的色相交給樣式變數')
  const css = []
  const walk = dir => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, e.name)
      if (e.isDirectory()) walk(full)
      else if (e.name.endsWith('.css')) css.push([path.relative(UI, full), fs.readFileSync(full, 'utf8')])
    }
  }
  walk(UI)
  assert.deepEqual(toastStyleFiles(css), [
    'parts/style-shell.css',
    'themes/aero/aero.css',
    'themes/base/style.css',
    'themes/shared/skin-common.css',
  ], '.toast 樣式只准在這四支共用檔（結構、Aero 外框、內容色、modern／LINE 覆寫），新增落點要先收斂再改這份清單')
  assert.deepEqual(toastStyleFiles([['x/new.css', '.toast{color:red}']]), ['x/new.css'], '別的檔新寫 .toast 要被抓到')
  assert.deepEqual(toastStyleFiles([['x/new.css', '/* .toast{color:red} */ .a{content:".toast"}']]), [], '註解與字串裡的 .toast 不是樣式，不誤報')
  assert.deepEqual(toastStyleFiles([['x/new.css', '.toastx{color:red} .my-toast{color:red}']]), [], '名字相像的 class 不是 .toast，不誤報')
})

test('#5378 第三片：畫面規範登記位置 F 保留、位置 A 只放最需處理的事', () => {
  const spec = fs.readFileSync(path.join(UI, '..', '..', 'docs/畫面規範.md'), 'utf8')
  assert.ok(spec.includes('| A 視窗頂端橫幅 | 最需處理、影響整個 ASN 的狀態：有新版、要重新登入'), '位置 A 要寫明只放更新、重新登入這一級')
  assert.ok(spec.includes('| F | 保留的原生小視窗（擁有者選 1）'), '位置 F 登記要改成保留，不再寫未搬')
  assert.ok(!spec.includes('先照現況，未搬'), '舊的未搬登記不准回來')
  assert.ok(spec.includes('手機不跳新訊息橫幅，只照設定震動（擁有者 2026-12-20 裁示，#5501）'), '手機不跳橫幅的裁示要寫進規範')
})
