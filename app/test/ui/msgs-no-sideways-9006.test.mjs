import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { Window } from 'happy-dom'
import { styleCss } from '../helpers/ui-css.mjs'

const read = rel => fs.readFileSync(new URL(rel, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const css = styleCss() + [
  '../../ui/themes/base/kit.css',
  '../../ui/themes/base/mobile.css',
  '../../ui/themes/base/group.css',
  '../../ui/themes/shared/skin-common.css',
  '../../ui/themes/modern/modern.css',
  '../../ui/themes/line/line.css',
].map(read).join('\n')

const view = (skin, mobile) => {
  const win = new Window({ url: 'http://localhost/' })
  const doc = win.document
  doc.documentElement.dataset.skin = skin
  const style = doc.createElement('style')
  style.textContent = css
  doc.head.appendChild(style)
  const list = '<div class="msgs"><div class="msg al-left"><div class="m-main"><div class="m-body tone-them md-on"><pre class="md-code">x</pre><div class="md-tablewrap"></div></div></div></div></div>'
  doc.body.innerHTML = mobile ? `<div id="app" class="win"><div class="m-chat">${list}</div></div>` : `<div id="app" class="win">${list}</div>`
  return sel => win.getComputedStyle(doc.querySelector(sel))
}

test('#9006 訊息區只能上下捲，太寬的程式碼與表格在自己的框裡左右捲：三種外觀、電腦與手機都一樣', () => {
  for (const skin of ['aero', 'modern', 'line']) {
    for (const mobile of [false, true]) {
      const style = view(skin, mobile)
      const where = `${skin} ${mobile ? '手機' : '電腦'}`
      assert.equal(style('.msgs').overflowX, 'hidden', `${where} 訊息區左右不能捲`)
      assert.equal(style('.msgs').overflowY, 'auto', `${where} 訊息區上下照捲`)
      assert.equal(style('.md-code').overflowX, 'auto', `${where} 程式碼自己左右捲`)
      assert.equal(style('.md-tablewrap').overflowX, 'auto', `${where} 表格自己左右捲`)
    }
  }
})
