import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import { repoRoot } from '../../../build/lib/root.mjs'
import { insertWebBootFail, WEB_BOOT_FAIL_FILES, WEB_BOOT_FAIL_TEXT } from '../../ui/lib/web/web-boot-fail-tag.mjs'
import { LIFF_PAGE, preparePage } from '../../../site_liff/build.mjs'
import { LIST_PAGE, prepareListPage } from '../../../site_webapp/build.mjs'

const [SCRIPT, STYLE] = WEB_BOOT_FAIL_FILES
const ui = path.join(repoRoot, 'app', 'ui')
const read = rel => fs.readFileSync(path.join(ui, rel), 'utf8').replace(/\r\n/g, '\n')
const ORIGIN = 'https://web.example'

const run = () => {
  const on = {}, caught = {}
  const attrs = new Set()
  const app = { cloaked: true, hasAttribute: n => n === 'v-cloak' && app.cloaked }
  const page = { app, reloads: 0 }
  const listen = (type, fn, capture) => { on[type] = fn; caught[type] = capture === true }
  const document = {
    documentElement: { setAttribute: n => attrs.add(n) }, getElementById: id => (id === 'app' ? page.app : null), addEventListener: listen,
    location: { origin: ORIGIN, reload: () => { page.reloads++ } },
  }
  vm.runInNewContext(read(SCRIPT), { document, window: { addEventListener: listen } })
  return { page, app, on, caught, failed: () => attrs.has('data-boot-failed') }
}
const script = src => ({ target: { tagName: 'SCRIPT', src } })

for (const [name, html] of [['網頁版', () => prepareListPage(read(LIST_PAGE)).html], ['LINE 入口', () => preparePage(read(LIFF_PAGE))]]) {
  test(`#7565 ${name}：載不完時有說明和「重新整理」，不叫人重開 ASN；監看的程式排在其他程式之前`, () => {
    const out = html()
    assert.equal(out.split('class="web-boot-note"').length, 2, '說明只有一份')
    assert.ok(!out.includes('class="boot-fail'), '電腦版那一份拿掉')
    assert.ok(out.includes(WEB_BOOT_FAIL_TEXT))
    assert.match(out, /<button type="button" id="boot-retry"[^>]*>重新整理<\/button>/)
    assert.ok(!out.includes('請重開 ASN'))
    assert.ok(out.indexOf('class="web-boot-note"') > out.indexOf('<div id="app"'))
    assert.equal(out.indexOf('<script'), out.indexOf(`<script src="/${SCRIPT}">`), '晚掛上就聽不到前面的檔載入失敗')
  })
}

test('#7565 自己的程式檔載入失敗：馬上標記；畫面已經出來、別的網站的檔、圖片都不算', () => {
  const a = run()
  assert.equal(a.caught.error, true, '檔案載入失敗不會往上冒，要在捕捉階段聽')
  a.on.error(script(`${ORIGIN}/lib/liff/liff.js`))
  assert.equal(a.failed(), true)

  const early = run()
  early.page.app = null
  early.on.error(script(`${ORIGIN}/lib/web/web-boot.mjs`))
  assert.equal(early.failed(), true, '#app 還沒讀到時也算')

  const b = run()
  b.on.error(script('https://static.line-scdn.net/x.js'))
  b.on.error({ target: { tagName: 'IMG', src: `${ORIGIN}/img/logo.svg` } })
  b.on.error({ target: { document: {} }, message: '程式執行時的錯誤' })
  b.app.cloaked = false
  b.on.error(script(`${ORIGIN}/late.js`))
  assert.equal(b.failed(), false)
})

test('#7565 按「重新整理」重新載入；按別處不動', () => {
  const a = run()
  a.on.click({ target: { id: 'other' } })
  assert.equal(a.page.reloads, 0)
  a.on.click({ target: { id: 'boot-retry' } })
  assert.equal(a.page.reloads, 1)
})

test('#7565 標記後說明馬上出現，不等 15 秒；蓋在最上面、不佔版面，樣式排在共用樣式之後', () => {
  const css = read(STYLE)
  assert.match(css, /^\.web-boot-note\{display:none;position:fixed;inset:0;/, '佔版面會把登入頁、取名頁擠到視窗外')
  assert.match(css, /#app\[v-cloak\]~\.web-boot-note,:root\[data-boot-failed\] \.web-boot-note\{display:flex\}/)
  assert.match(css, /#app\[v-cloak\]~\.web-boot-note\{animation:boot-fail-show 0s linear 15s both\}/)
  assert.match(css, /:root\[data-boot-failed\] #app~\.web-boot-note\{animation:none\}/)
  const out = preparePage(read(LIFF_PAGE))
  assert.ok(out.indexOf(`href="/${STYLE}"`) > out.lastIndexOf('href="../../'))
})

test('#7565 頁面少了 head 或 body 就停，不會悄悄沒插到', () => {
  for (const html of ['<body></body>', '<head></head>', '<head><body></body>']) assert.throws(() => insertWebBootFail(html), /插不進/)
})
