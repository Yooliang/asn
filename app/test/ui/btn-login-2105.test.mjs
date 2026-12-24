import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ui = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../ui')
const read = f => fs.readFileSync(path.join(ui, f), 'utf8')

test('#2105 登入頁改用共用按鈕，舊 class 歸零', () => {
  const html = read('pages/login/login.html')
  assert.ok(!/\b(aero-btn|m-btn|gs-btn)\b/.test(html), 'login.html 還有舊按鈕 class')
  assert.match(html, /<asn-button v-for="p in PROVIDERS" :key="p\.key" class="login-btn" level="primary" :disabled="!canStart\(phase\)" @click="start\(p\.key\)">/)
  assert.match(html, /<asn-button class="login-cancel" level="secondary" v-if="phase === 'waiting'" @click="cancel">\{\{ t\('common\.cancel'\) \}\}<\/asn-button>/)
  assert.match(html, /themes\/base\/kit\.css/)
  const js = read('pages/login/login.js')
  assert.match(js, /import \{ AsnButton[^}]*\} from '\.\.\/\.\.\/lib\/core\/ui-kit\.mjs'/)
  assert.match(js, /app\.component\('asn-button', AsnButton\)/)
  for (const f of ['themes/shared/skin-common.css', 'themes/modern/modern.css', 'themes/line/line.css']) assert.ok(!/\.login-btn/.test(read(f)), f + ' 還幫 .login-btn 上色，會蓋掉主要級')
  assert.deepEqual(read('parts/style-shell.css').match(/\.login-btn[^{]*\{[^}]*\}/g), ['.login-btn{position:relative}'])
})
