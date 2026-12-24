import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { rustProd } from '../helpers/rust-source-scan.mjs'

const read = p => fs.readFileSync(new URL(p, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const bodies = (file, names) => {
  const rs = read(file)
  return Object.fromEntries(names.map(n => {
    const at = rs.indexOf(`fn ${n}(`)
    assert.ok(at >= 0, `${file} 找不到 ${n}`)
    return [n, rs.slice(at).split('\n}\n')[0]]
  }))
}
const ANDROID = '../../src-tauri/src/android/android.rs'
const ASK = '../../src-tauri/src/device/known_ask.rs'
const DESK = '../../src-tauri/src/lib/view_backend.rs'

test('守門：四選一的答案、選項不進日誌、事件；畫面層不讀沒確認電腦的指紋', () => {
  const kp = rustProd(read('../../src-tauri/src/device/known_pick.rs'))
  assert.doesNotMatch(kp, /elog!|println!|emit|ui_log|tracing::|log::/)
  const phone = bodies(ANDROID, ['android_known_challenge', 'android_known_answer', 'android_known_confirm'])
  for (const [n, body] of Object.entries({ ...phone, ...bodies(DESK, ['device_known_challenge', 'device_known_answer']) })) assert.doesNotMatch(body, /emit|ui_log|elog!|println!|dbg!|tracing::|log::/, n)
  const shared = bodies(ASK, ['challenge', 'answer', 'confirm_passed'])
  for (const [n, body] of Object.entries(shared)) assert.doesNotMatch(body, /emit|ui_log|println!|dbg!|tracing::|log::/, n)
  assert.doesNotMatch(shared.challenge, /elog!/)
  assert.doesNotMatch(shared.confirm_passed, /elog!/)
  assert.equal((shared.answer.match(/elog!/g) ?? []).length, 1)
  assert.match(shared.answer, /elog!\("本人表示指紋選項都和那台不一樣，沒有記住"\)/)
  assert.doesNotMatch(phone.android_known_confirm, /fp:/, '確認不收指紋')
  for (const f of ['../../ui/pages/list/list.js', '../../ui/lib/account/relogin-drawer.mjs', '../../ui/lib/mobile/mobile-known-peers.mjs']) assert.doesNotMatch(read(f), /console\.\w+\([^)]*(options|\.ch\b|pick|answer)/, `${f} 不把選項、答案寫進 console`)
  const ui = ['../../ui/pages/list/list.js', '../../ui/pages/list/list.html', '../../ui/lib/account/relogin-drawer.mjs', '../../ui/parts/relogin-drawer.mjs', '../../ui/lib/settings/settings-panel.mjs', '../../ui/lib/mobile/mobile-known-peers.mjs'].map(read).join('\n')
  assert.doesNotMatch(ui, /\.fp8\b|started\??\.fp\b/, '畫面層不讀沒確認電腦的指紋')
})

test('憑證：Rust 命令先核對憑證才動手，視窗要是主畫面（list）', () => {
  const rs = read(ANDROID)
  const fnBody = n => rs.slice(Math.max(rs.indexOf(`pub fn ${n}(`), rs.indexOf(`pub async fn ${n}(`))).split('\n}\n')[0]
  const conf = fnBody('android_known_confirm')
  assert.ok(conf.includes('known_ask::confirm_passed(') && conf.includes('consent::redeem(') && !conf.includes('live::confirm('))
  assert.match(conf, /challenge: String/)
  const passed = bodies(ASK, ['confirm_passed']).confirm_passed
  const [take, verify, save] = ['take_passed(', 'verified(&node)', 'live::confirm('].map(s => passed.indexOf(s))
  assert.ok(take >= 0 && take < verify && verify < save, '先取走過關的題目、再過本人確認、最後才記住')
  const forget = fnBody('android_known_forget')
  assert.ok(forget.indexOf('consent::redeem(') < forget.indexOf('live::forget('))
  for (const n of ['android_known_token', 'android_known_confirm', 'android_known_forget', 'android_known_rename']) assert.match(fnBody(n), /consent::label_ok\(window\.label\(\)\)/, n)
  assert.match(read('../../src-tauri/tauri.android.conf.json'), /"label": "list"/)
})
