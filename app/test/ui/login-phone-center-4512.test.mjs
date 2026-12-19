import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

const read = p => fs.readFileSync(new URL(`../../ui/${p}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')

test('#4512 手機的登入與首次引導卡片左右置中，電腦版不變', () => {
  const css = read('parts/style-shell.css')
  assert.match(css, /\.login-pane\.login-phone\{align-items:center\}/, '手機版要把卡片置中')
  assert.match(css, /\.login-pane\{[^}]*align-items:flex-start/, '電腦版維持原樣')
  assert.match(read('parts/login-shell.mjs'), /class="pane login-pane" :class="\{ 'login-phone': phone \}"/, '共用外框手機時要掛 login-phone')
  for (const page of ['pages/login/login.html', 'pages/onboard/onboard.html']) {
    assert.match(read(page), /<asn-login-shell :phone="isPhone"/, `${page} 手機時要把 isPhone 交給共用外框`)
  }
})
