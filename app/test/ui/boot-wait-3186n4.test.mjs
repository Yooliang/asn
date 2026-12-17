import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { mountCheckSource } from '../smoke/smoke-lib.mjs'

const read = p => fs.readFileSync(new URL(p, import.meta.url), 'utf8')
const css = read('../../ui/themes/base/style.css')

test('清單頁掛上前手機有啟動畫面：放在 #app 後面的兄弟元素，不靠程式就看得到', () => {
  assert.match(read('../../ui/pages/list/list.html'), /<\/div>\r?\n<script src="\.\.\/\.\.\/vendor\/vue[^\n]*\n<script type="module" src="list\.js"><\/script>\r?\n<div id="splash" role="status"><img src="\.\.\/\.\.\/img\/logo\.svg" alt=""><p>啟動中…<\/p><\/div>/)
  assert.ok(fs.existsSync(new URL('../../ui/img/logo.svg', import.meta.url)))
})

test('啟動畫面只給觸控裝置，Vue 掛上拿掉 v-cloak 就跟著消失', () => {
  assert.match(css, /^#splash\{display:none\}/m)
  assert.match(css, /@media \(pointer:coarse\)\{\s*#app\[v-cloak\]~#splash\{display:flex;/)
  assert.doesNotMatch(css.replace(/@media \(pointer:coarse\)\{[\s\S]*?\}\}/, ''), /#splash\{display:flex/)
})

const mounted = splashShown => {
  const app = { hasAttribute: () => false, innerHTML: '<p>名單</p>' }
  const splash = { getClientRects: () => (splashShown ? [{}] : []) }
  const document = { querySelector: s => (s === '#app' ? app : s === '#splash' ? splash : {}) }
  return new Function('document', 'location', `return ${mountCheckSource('#app', '/list.html')}`)(document, { pathname: '/list.html' })
}

test('冒煙掛載檢查：啟動畫面掛上後藏著算過、還蓋著就失敗', () => {
  assert.equal(mounted(false).ok, true)
  assert.deepEqual(mounted(true), { ok: false, why: '開機畫面 #splash 還在' })
})
