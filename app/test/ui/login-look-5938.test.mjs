import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

const read = p => fs.readFileSync(new URL(`../../ui/${p}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const ruleBody = (css, selector) => {
  const start = css.indexOf(`\n${selector}{`)
  assert.ok(start >= 0, `找不到規則 ${selector}`)
  return css.slice(start, css.indexOf('}', start))
}

test('#5938 登入外框自己指定橫向排列：被「.pane」的直向排列帶歪時，卡片會貼左邊', () => {
  assert.match(read('themes/base/style.css'), /\n\.pane\{[^}]*flex-direction:column/, '「.pane」是直向排列')
  assert.match(ruleBody(read('parts/style-shell.css'), '.login-pane'), /flex-direction:row/, '登入外框要明說橫向，卡片才左右置中')
})

test('#5938 電腦版登入背景的選擇器要比「.pane」的半透明白底重，否則背景圖被蓋掉', () => {
  const look = read('themes/base/shared-look.css')
  assert.match(look, /\n\.pane\{background:rgba\(255,255,255,\.6\)\}/, '「.pane」的半透明白底還在')
  assert.match(ruleBody(look, '.pane.login-pane'), /url\(\.\.\/\.\.\/img\/login-bg-desktop\.webp\)/)
  assert.equal(/\n\.login-pane\{background:/.test(look), false, '不能再退回比「.pane」輕的選擇器')
})

test('#5938 網頁版登入頁與電腦版、手機版用同一個外框', () => {
  const gate = read('parts/web-login-gate.mjs')
  assert.match(gate, /AsnLoginShell/)
  assert.match(read('parts/login-shell.mjs'), /class="pane login-pane"/)
})
