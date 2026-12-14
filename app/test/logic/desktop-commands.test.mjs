// 電腦版的指令清單守門：介面呼叫的指令沒註冊在電腦版清單，呼叫會直接失敗（#462 的「版本紀錄」就漏過：只註冊了手機版，電腦版設定顯示「暫時讀不到版本紀錄」）。
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { srcModule } from '../helpers/rs-module.mjs'

const lib = srcModule('lib.rs')
// 兩個 invoke_handler：第一個是電腦版（#[cfg(desktop)]），第二個是手機版（#[cfg(not(desktop))]）
const at = [...lib.matchAll(/\.invoke_handler\(/g)].map(m => m.index)
assert.equal(at.length, 2, '預期有電腦版與手機版兩個指令清單')
const desktop = lib.slice(at[0], at[1])
const mobile = lib.slice(at[1], lib.indexOf('.setup(', at[1]))

test('電腦版與手機版共用的指令：兩邊的清單都要註冊（版本紀錄 site_releases）', () => {
  assert.ok(desktop.includes('generate_handler!'), '找不到電腦版的指令清單')
  assert.ok(desktop.includes('site_releases::site_releases'), 'site_releases 沒註冊在電腦版的指令清單')
  assert.ok(mobile.includes('site_releases::site_releases'), 'site_releases 沒註冊在手機版的指令清單')
})

test('遠端更新（#2984）：手機設備詳情的「更新」呼叫的兩支指令，兩邊的清單都要註冊', () => {
  for (const cmd of ['account::update_remote_request', 'account::update_remote_status']) {
    assert.ok(desktop.includes(cmd), `${cmd} 沒註冊在電腦版的指令清單`)
    assert.ok(mobile.includes(cmd), `${cmd} 沒註冊在手機版的指令清單`)
  }
})

test('帳號列表（#374）：電腦版註冊 acct_roster、手機版註冊 android::android_acct_roster', () => {
  assert.match(desktop, /[\s,]acct_roster[\s,]/, 'acct_roster 沒註冊在電腦版的指令清單')
  assert.ok(mobile.includes('android::android_acct_roster'), 'android_acct_roster 沒註冊在手機版的指令清單')
  assert.doesNotMatch(mobile, /[\s,]acct_roster[\s,]/, '電腦版的 acct_roster 不能在手機清單')
})
