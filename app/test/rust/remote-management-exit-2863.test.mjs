import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { isRustTestFile, rustProd } from '../helpers/rust-source-scan.mjs'

const SRC = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../src-tauri/src')

const MAY_MENTION = new Map([
  ['bridge/mod.rs', '設定的欄位本身、讀寫轉換與唯一出口 remote_management_on'],
  ['bridge/roster.rs', 'remote_flags 吃已讀好的設定，同時算遠端打字'],
  ['view/view_poll.rs', '同一輪還要用同一份設定的手機與打字開關'],
  ['launch/term/watch.rs', 'fetch_if_wanted 吃已讀好的設定，同時看共用終端服務開關'],
  ['shell/headless_remote.rs', '無視窗橋自己改遠端管理三個開關的指令'],
  ['shell/first_run.rs', '新裝電腦預設值寫入'],
  ['settings/docs.rs', '設定檔的欄位宣告'],
])

const CALLERS = [
  'shell/self_update.rs',
  'accounts/headless_acct.rs',
  'bridge/launcher.rs',
  'bridge/partner_ops.rs',
  'headless.rs',
  'device/headless_view_gate.rs',
  'launch/pi_login.rs',
  'lib/remote_setup.rs',
]

const walk = dir => fs.readdirSync(dir, { withFileTypes: true }).flatMap(e => {
  const p = path.join(dir, e.name)
  if (e.isDirectory()) return e.name === 'tests' ? [] : walk(p)
  return e.name.endsWith('.rs') && !isRustTestFile(e.name) && !e.name.endsWith('_it.rs') ? [p] : []
})

const prodOf = () => walk(SRC).map(f => [path.relative(SRC, f).split(path.sep).join('/'), rustProd(fs.readFileSync(f, 'utf8').replace(/\r\n/g, '\n'))])

test('遠端管理有沒有開：正式碼只准在放行名單的檔案直接讀欄位，其他一律問 remote_management_on', () => {
  const strays = prodOf().filter(([rel, text]) => /\ballow_remote_launch\b/.test(text) && !MAY_MENTION.has(rel)).map(([rel]) => rel)
  assert.deepEqual(strays, [], `這些檔案直接讀了 allow_remote_launch，改問 crate::bridge::remote_management_on：${strays.join('、')}`)
})

test('遠端管理有沒有開：「讀整份設定再取欄位」的寫法只剩唯一出口一處', () => {
  const chained = prodOf().flatMap(([rel, text]) => [...text.matchAll(/read_settings\([^)]*\)\s*\.allow_remote_launch/g)].map(() => rel))
  assert.deepEqual(chained, ['bridge/mod.rs'])
})

test('遠端管理有沒有開：每個讀者都經過唯一出口', () => {
  const prod = new Map(prodOf())
  for (const rel of CALLERS) assert.match(prod.get(rel), /\bremote_management_on\(/, rel)
})

test('放行名單裡的檔案都真的還在讀這個欄位（名單不留空位）', () => {
  const prod = new Map(prodOf())
  for (const rel of MAY_MENTION.keys()) assert.match(prod.get(rel) ?? '', /\ballow_remote_launch\b/, `${rel} 已經不讀了，從名單拿掉`)
})
