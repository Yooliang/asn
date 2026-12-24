import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { AsnRoomAvatar } from '../../ui/lib/avatar/room-avatar.mjs'

const ui = path.join(path.dirname(fileURLToPath(import.meta.url)), '../..', 'ui')
const read = (...p) => fs.readFileSync(path.join(ui, ...p), 'utf8').replace(/\r\n/g, '\n')
const rule = (css, selector) => {
  const at = css.indexOf('\n' + selector + '{')
  assert.notEqual(at, -1, `找不到規則 ${selector}`)
  return css.slice(at + selector.length + 2, css.indexOf('}', at))
}
const px = (body, prop, kit) => {
  const m = body.match(new RegExp(prop + ':(?:calc\\()?var\\((--sp-\\d)\\)(?: - (\\d+)px\\))?'))
  assert.ok(m, `${prop} 要用間距變數：${body}`)
  return Number(kit.match(new RegExp(m[1] + ':(\\d+)px'))[1]) - Number(m[2] ?? 0)
}

test('#5970 寬版「對話」夥伴列與群組列頭像左邊界相同，「夥伴」分頁縮排不動', () => {
  const shell = read('parts', 'style-shell.css')
  const group = read('themes', 'base', 'group.css')
  const base = read('themes', 'base', 'style.css')
  const kit = read('themes', 'base', 'kit.css')
  const sp3 = Number(kit.match(/--sp-3:(\d+)px/)[1])
  const buddyBorder = Number(rule(base, '.buddy').match(/border:(\d+)px/)[1])
  const chatBuddy = px(rule(shell, ':root[data-skin] .chat-list .buddy'), 'padding-left', kit) + buddyBorder
  const roomBtn = rule(group, '.room-btn')
  assert.match(roomBtn, /border:0;/, '群組列沒有邊框')
  assert.match(roomBtn, /padding:5px var\(--sp-2\) 5px var\(--sp-3\)/, '群組列左內距是 --sp-3')
  assert.equal(chatBuddy, sp3, '夥伴列邊框加左內距等於群組列左內距，頭像左邊界相同')
  assert.equal(px(rule(shell, '.buddy'), 'padding-left', kit), 24, '「夥伴」分頁分組底下的縮排是 --sp-5')
  const line = read('themes', 'line', 'line.css')
  assert.match(line, /:root\[data-skin="line"\] \.buddy,:root\[data-skin="line"\] \.room-btn\{gap:var\(--sp-3\);padding:var\(--sp-2\) var\(--sp-3\)\}/, '清新兩種列原本同左內距，差在夥伴列邊框')
})

test('#5970 群組頭像有同色深一階的疊放層，圖釘在最上層，現代與清新是圓的', () => {
  assert.match(AsnRoomAvatar.template, /class="room-av-wrap" :style="\{ '--h': hue \}"><span class="dp xs room-av st-online"/, '顏色變數設在外層，疊放層讀得到')
  const settings = read('parts', 'style-settings.css')
  const stack = rule(settings, '.room-av-wrap::after')
  assert.match(stack, /transform:translate\(4px,-4px\)/, '疊放層往右上露出 4px')
  assert.match(stack, /border-radius:5px/, '復古疊放層跟頭像同一個圓角方形')
  assert.match(rule(read('themes', 'base', 'shared-look.css'), '.room-av-wrap::after'), /background:hsl\(var\(--h,210\) 55% 34%\)/, '疊放層用群組自己的顏色、深一階')
  assert.doesNotMatch(stack, /--online|--busy|--away|--offline|--frame/, '疊放層不用狀態色')
  assert.match(rule(settings, '.room-av-wrap .room-av'), /z-index:1/, '頭像本體蓋住疊放層')
  assert.match(rule(settings, '.room-av-wrap .pin-dot'), /z-index:2/, '圖釘在最上層')
  const common = read('themes', 'shared', 'skin-common.css')
  const round = rule(common, ':root[data-skin="modern"] .room-av-wrap::after,:root[data-skin="line"] .room-av-wrap::after')
  assert.match(round, /border-radius:50%/, '現代與清新疊放層露出圓弧')
  assert.match(round, /background:hsl\(var\(--h,210\) 32% 36%\)/, '現代與清新同色深一階')
  assert.match(rule(read('themes', 'line', 'line.css'), ':root[data-skin="line"] .room-av-wrap::after'), /transform:translate\(5px,-5px\)/, '清新頭像 48px，露出 5px')
  assert.match(common, /\.room-av::before[^{]*\{display:none\}/, '忙閒圓點照舊不出現')
})
