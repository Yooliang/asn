import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { Window } from 'happy-dom'
import { styleCss } from '../helpers/ui-css.mjs'

const read = rel => fs.readFileSync(new URL(rel, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const pageCss = () => styleCss() + [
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
  style.textContent = pageCss()
  doc.head.appendChild(style)
  const row = '<div class="msgs"><div class="msg al-right mine"><div class="m-main"><div class="m-body tone-me">好</div></div></div></div>'
  doc.body.innerHTML = mobile ? `<div class="m-chat">${row}</div>` : row
  return {
    msg: win.getComputedStyle(doc.querySelector('.msg')),
    msgs: win.getComputedStyle(doc.querySelector('.msgs')),
  }
}

test('#4587 訊息列左右各留 8px padding 並以負 margin 補償：三種外觀、電腦與手機都一樣，尖角落在 padding box 內', () => {
  for (const skin of ['aero', 'modern', 'line']) {
    for (const mobile of [false, true]) {
      const { msg, msgs } = view(skin, mobile)
      const where = `${skin} ${mobile ? '手機' : '電腦'}`
      assert.equal(msg.getPropertyValue('padding-inline'), '8px', `${where} 左右 padding`)
      assert.ok(['-8px', 'calc(8px * -1)'].includes(msg.getPropertyValue('margin-inline')), `${where} 左右 margin 補償 ${msg.getPropertyValue('margin-inline')}`)
      assert.ok(parseFloat(msgs.paddingLeft) >= 8, `${where} 列表左 padding ${msgs.paddingLeft} 要容得下負 margin，不溢出`)
      assert.ok(parseFloat(msgs.paddingRight) >= 8, `${where} 列表右 padding ${msgs.paddingRight} 要容得下負 margin，不溢出`)
    }
  }
})

test('#4587 外觀預覽的訊息列同樣補償，預覽框的 padding 容得下負 margin', () => {
  const win = new Window({ url: 'http://localhost/' })
  const doc = win.document
  const style = doc.createElement('style')
  style.textContent = pageCss()
  doc.head.appendChild(style)
  doc.body.innerHTML = '<div class="look-chat"><div class="look-chat-log"><div class="msg al-right"><div class="m-body tone-me">好</div></div></div></div>'
  const msg = win.getComputedStyle(doc.querySelector('.msg'))
  const log = win.getComputedStyle(doc.querySelector('.look-chat-log'))
  assert.equal(msg.getPropertyValue('padding-inline'), '8px')
  assert.ok(['-8px', 'calc(8px * -1)'].includes(msg.getPropertyValue('margin-inline')), `左右 margin 補償 ${msg.getPropertyValue('margin-inline')}`)
  assert.ok(parseFloat(log.paddingLeft) >= 8, `預覽框左 padding ${log.paddingLeft}`)
  assert.ok(parseFloat(log.paddingRight) >= 8, `預覽框右 padding ${log.paddingRight}`)
})

test('#4587 LINE 尖角仍在泡泡外 8px，補償量與尖角伸出量相同', () => {
  const line = read('../../ui/themes/line/line.css')
  assert.match(line, /\.msg \.m-body\.tone-me::before[^{]*\{right:-8px/)
  assert.match(line, /\.msg \.m-body\.tone-them::before\{left:-8px/)
})
