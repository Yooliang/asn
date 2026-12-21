// 允許這支手機替這台登入（#933）：只有這台的設定頁能改；記住公鑰不等於允許
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { normalizeView, TEXT as KNOWN } from '../../ui/lib/device/known-peers.mjs'
import { SETTING_OPS } from '../../ui/lib/settings/settings-panel.mjs'
import { srcModule } from '../helpers/rs-module.mjs'; import { jsSource } from '../helpers/js-module.mjs'

const walk = d => fs.readdirSync(d, { withFileTypes: true }).flatMap(e => (e.isDirectory() ? walk(d + '/' + e.name) : [d + '/' + e.name]))
const uiFiles = () => walk(new URL('../../ui', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')).filter(f => /\.(m?js|html)$/.test(f) && !f.includes('vendor'))

test('守門：「允許替這台登入」只有設定頁那條路能改', () => {
  const hits = uiFiles().filter(f => fs.readFileSync(f, 'utf8').includes('device_known_login_ok'))
  assert.deepEqual(hits.map(f => f.split(/[\/]/).pop()).sort(), ['tauri.mjs', 'web-commands.mjs'], '指令名只寫在出口與網頁指令名單')
  assert.ok(jsSource('ui/pages/list/list.js').includes('knownDeviceApi.setLoginOk('), '設定頁那條路走出口')
  assert.ok(SETTING_OPS.includes('known-login-ok'))
  const lib = srcModule('lib.rs')
  assert.equal(lib.split('device_id::live::set_login_ok(').length - 1, 2, 'Rust 只有一個命令能改（打開、關掉各一處）')
})

test('列表：只有明確的 true 才算允許；沒帶（舊版）就是不允許', () => {
  const v = normalizeView({ peers: [{ node: 'a', name: 'A', login_ok: true }, { node: 'b', name: 'B', login_ok: 'yes' }, { node: 'c', name: 'C' }] })
  assert.deepEqual(v.peers.map(p => p.loginOk), [true, false, false])
  assert.match(KNOWN.loginOk, /允許/)
  assert.match(KNOWN.loginOkWarn, /開了之後.*只開給你自己的手機/)
  assert.doesNotMatch(KNOWN.loginOkWarn, /勾/, '開關下方說明不再叫使用者勾')
})

