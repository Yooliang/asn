import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '../..')

test('開新夥伴畫面：只選廠牌，沒有「運行」（電腦版對話框與手機第 2 頁，#2354；原本的運行四選一 D1 #421 拿掉了）', () => {
  const list = fs.readFileSync(path.join(root, 'ui', 'pages/list/list.html'), 'utf8').replace(/\r\n/g, '\n')
  const d = list.slice(list.indexOf('class="partner-dlg" title="開新夥伴"'), list.indexOf('<!-- 終端：等你回答的提示框'))
  assert.ok(d.length > 500, '截到對話框範圍')
  for (const gone of ['<legend>運行</legend>', 'partner-run', 'partnerRun', 'partnerRunChoice', 'partnerRunModel', 'name="partner-run"', '運行']) assert.ok(!d.includes(gone), `電腦版對話框不該再有 ${gone}`)
  assert.ok(d.includes('<asn-choice-group label="模型">') && d.includes('v-for="m in dlgVendors"') && d.includes('m.badge.text') && d.includes(':disabled="m.disabled"'), '電腦版：廠牌卡、右邊的短標示、反灰不能選')
  assert.ok(d.includes(`m.badge.kind === 'loggedOut'`), '尚未登入的字樣有自己的樣式（跟反灰的尚未安裝分開）')
})

test('守門：分頁名統一叫「設定」（0.2.18）——畫面、提示字與 Rust 的提示都不再寫「設置」', () => {
  const root = new URL('../../', import.meta.url)
  const walk = dir => fs.readdirSync(dir, { withFileTypes: true }).flatMap(e => (e.isDirectory() ? (e.name === 'vendor' ? [] : walk(new URL(e.name + '/', dir))) : [new URL(e.name, dir)]))
  const files = [...walk(new URL('ui/', root)), ...walk(new URL('src-tauri/src/', root))].filter(u => /\.(m?js|html|css|rs)$/.test(u.pathname))
  assert.ok(files.length > 50)
  const bad = files.filter(u => fs.readFileSync(u, 'utf8').includes('設置')).map(u => u.pathname.split('/app/')[1])
  assert.deepEqual(bad, [])
})
