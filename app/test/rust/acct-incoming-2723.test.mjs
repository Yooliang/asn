// 別台送來的切換帳號指令要由 Rust 背景取（asn#2723）：以前只有畫面在取，畫面那個程序當掉後手機按切換就整個沒反應。
// 迴圈本身不結束、要視窗程式才起得來，所以讀原始碼守接線；取到之後怎麼處理由 acct_remote/incoming_tests.rs 守。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { jsSource } from '../helpers/js-module.mjs'

const SRC = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../src-tauri/src')
const code = rel => fs.readFileSync(path.join(SRC, rel), 'utf8').split(/\r?\n/).filter(l => !l.trim().startsWith('//')).join('\n')
const rustFiles = dir => fs.readdirSync(path.join(SRC, dir), { withFileTypes: true }).flatMap(e => {
  const rel = path.posix.join(dir, e.name)
  return e.isDirectory() ? rustFiles(rel) : rel.endsWith('.rs') ? [rel] : []
})
const fnBody = (text, head) => {
  const i = text.indexOf(head)
  assert.ok(i >= 0, `找得到 ${head}`)
  return text.slice(i, text.indexOf('\n}', i))
}

test('視窗程式啟動時就開背景迴圈（截圖模式除外），門鈴響立刻叫醒', () => {
  const setup = code('lib/setup.rs')
  assert.match(setup, /if handle\.state::<App>\(\)\.shot\.is_none\(\) \{\s*start_acct_incoming\(/)
  assert.match(setup, /BellAction::WakeAcctSwitch => \{\s*acct_remote::INCOMING_WAKE\.notify_one\(\);/, '切換帳號只被沒帶種類與未知的門鈴叫醒，mail／roster 不叫（#4927）')
})

test('迴圈：取指令、通知畫面、沒人讀就放棄；60 秒一次、等畫面 30 秒', () => {
  // 電腦版只接畫面與 ui.log；迴圈本體（取、記失敗、通知、放棄）在不掛 tauri 的 incoming.rs，之後無視窗版共用（#3166）
  const body = fnBody(code('lib/quota_cmds.rs'), 'fn start_acct_incoming(')
  for (const must of ['acct_remote::run_incoming(', 'emit("acct-incoming"']) assert.ok(body.includes(must), `少了 ${must}`)
  assert.doesNotMatch(body, /take_incoming\(|give_up_unread\(|report_loop_with\(/, '電腦版不再自己寫一份迴圈')
  const incoming = code('accounts/acct_remote/incoming.rs')
  for (const must of ['report_loop_paced(&INCOMING_WAKE', 'INCOMING_EVERY', 'take_incoming(', 'tokio::time::sleep(ask.wait)', 'give_up_unread(', 'notify()']) assert.ok(incoming.includes(must), `incoming.rs 少了 ${must}`)
  assert.match(incoming, /INCOMING_EVERY: Duration = Duration::from_secs\(60\);/, '後台 3 分鐘沒人取就作廢，60 秒保底有 3 倍餘裕')
  assert.match(incoming, /ASK_WAIT: Duration = Duration::from_secs\(30\);/)
})

test('畫面來讀只讀背景手上的，不自己去後台取', () => {
  const body = fnBody(code('lib/quota_cmds.rs'), 'fn acct_remote_pending(')
  assert.ok(body.includes('acct_remote::inbox()'))
  assert.doesNotMatch(body, /relay_of|\bpending\(/)
})

test('取指令只有一份迴圈（run_incoming）：電腦版與無視窗版各從一個地方呼叫，沒有畫面時用「不等確認」的收法（#3166）', () => {
  const callers = rustFiles('.').filter(f => !/tests?\.rs$|\/incoming\.rs$/.test(f) && /\btake_incoming\(|\bstart_acct_incoming\(|\brun_incoming\(|\brun_incoming_gated\(/.test(code(f))).sort()
  assert.deepEqual(callers, ['accounts/headless_acct.rs', 'lib/quota_cmds.rs', 'lib/setup.rs'])
  assert.match(code('lib/quota_cmds.rs'), /run_incoming\([^\n]*ASK_ON_SCREEN/, '電腦版：掛著等畫面來讀')
  const headless = code('accounts/headless_acct.rs')
  assert.match(headless, /run_incoming_gated\([^\n]*ASK_NO_SCREEN/, '無視窗版：沒有畫面，要確認的當場回報，不自動放行')
  assert.match(headless, /run_incoming_gated\([^\n]*gate_of\(/, '無視窗版每一輪取之前要問 gate_of（每輪重讀遠端管理總開關）')
  // 閘只能在 gate_of 裡讀開關：外面先讀一次再包成 closure（啟動時快取），或寫死恆為真，都不行
  const gateOf = fnBody(headless, 'pub fn gate_of(')
  assert.match(gateOf, /gate_with_lines\(/, 'gate_of 只是 gate_with_lines 的一種說法')
  const gateBody = fnBody(headless, 'pub fn gate_with_lines(')
  assert.match(gateBody, /move \|\| \{\s*let on = crate::bridge::remote_management_on\(/, 'gate_with_lines 的 closure 裡每次呼叫都讀 remote_management_on')
  assert.doesNotMatch(headless.replace(gateOf, '').replace(gateBody, ''), /let\s+[^=;]*=\s*(crate::)?(bridge::)?remote_management_on\(/, 'gate_of 以外不准先讀開關存起來')
  assert.match(code('bridge/mod.rs'), /pub fn remote_management_on\([^)]*\) -> bool \{\s*read_settings\([^)]*\)\.allow_remote_launch/, '總開關讀 bridge 設定的 allow_remote_launch（預設關）')
  assert.match(code('accounts/acct_remote/machine.rs'), /headless_acct::gather\([^\n]*claude_accounts::local_list\)/, '帳號回報要放帳號庫的清單，不是只放登入中的')
  assert.doesNotMatch(code('accounts/headless_acct.rs'), /\btake_incoming\(|\bapply_with\(|\bgive_up_unread/, '無視窗版不自己另寫取指令或放行')
  // 反向：呼叫端不准用 incoming_round 加自己的 sleep 另寫一圈迴圈（同時留著 run_incoming 也不行）
  for (const f of ['lib/quota_cmds.rs', 'accounts/headless_acct.rs']) assert.doesNotMatch(code(f), /\bincoming_round\(|tokio::time::sleep/, `${f} 不自己寫迴圈`)
})

test('畫面不再定時去取：開起來讀一次（截圖模式除外），其餘靠事件', () => {
  const list = jsSource('ui/pages/list/list.js')
  assert.ok(list.includes('if (!info.shot) void core.hub.ready().then(() => accounts.readIncoming())'))
  assert.doesNotMatch(list, /pollIncoming|setInterval\([^\n]*readIncoming/)
})
