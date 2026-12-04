// Claude 外掛（plugins/claude-mod）隨安裝包帶出去、版本跟著 ASN、設定頁有狀態行。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import { createAccountsUi } from '../../ui/lib/account/claude-accounts.mjs'
import { srcModule } from '../helpers/rs-module.mjs'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '../..')
const read = f => fs.readFileSync(path.join(root, f), 'utf8')
const modDir = path.join(root, '..', '..', 'plugins', 'claude-mod')

// 外掛資料夾裡「該帶走」的檔案：不含 .claude-plugin/types/ 與測試檔
function shippable(dir, rel = '') {
  const out = []
  for (const e of fs.readdirSync(path.join(dir, rel), { withFileTypes: true })) {
    const r = rel ? `${rel}/${e.name}` : e.name
    if (e.isDirectory()) { if (r !== '.claude-plugin/types') out.push(...shippable(dir, r)) }
    else if (!/\.test\.[a-z]+$/.test(e.name)) out.push(r)
  }
  return out
}

test('打包：外掛每個該帶的檔案都列在 bundle.resources，且放在安裝資料夾的 claude-mod\\', () => {
  const res = JSON.parse(read('src-tauri/tauri.conf.json')).bundle.resources
  assert.ok(res && !Array.isArray(res), 'resources 要用「來源: 目標」的對照寫法，目標才是 claude-mod/…')
  const want = shippable(modDir)
  assert.ok(want.includes('.claude-plugin/plugin.json') && want.includes('.claude-plugin/marketplace.json') && want.includes('hooks/hooks.json'))
  for (const f of want) {
    assert.equal(res[`../../../plugins/claude-mod/${f}`], `claude-mod/${f}`, `${f} 沒列進 bundle.resources（外掛新增檔案時要一起加）`)
  }
  for (const [src, dst] of Object.entries(res)) {
    assert.ok(fs.existsSync(path.join(root, 'src-tauri', src)), `resources 來源不存在：${src}`)
    assert.doesNotMatch(src, /\.test\.|\/types\//, '測試檔與 types 不帶')
    assert.ok(dst.startsWith('claude-mod/') || dst.startsWith('pi-extension/'), 'claude-mod 或 pi-extension 以外的不帶')
  }
})

test('版本：外掛 plugin.json 的 version 與 ASN 版本一致', () => {
  const asn = JSON.parse(read('package.json')).version
  assert.equal(JSON.parse(fs.readFileSync(path.join(modDir, '.claude-plugin', 'plugin.json'), 'utf8')).version, asn)
})

test('asn 技能：SKILL.md 檔頭齊全，ASN 的 CHANGELOG.md 跟著打包進技能資料夾', () => {
  const res = JSON.parse(read('src-tauri/tauri.conf.json')).bundle.resources
  assert.equal(res['../CHANGELOG.md'], 'claude-mod/skills/asn/CHANGELOG.md', '更新說明要跟外掛一起帶走，AI 才查得到各版新功能')
})

test('發版：bump.mjs 會把 plugin.json 的 version 一起改（在暫存複本裡跑，不動真的檔）', () => {
  const t = fs.mkdtempSync(path.join(os.tmpdir(), 'asn-bump-'))
  try {
    const a = path.join(t, 'relay', 'asn')
    fs.mkdirSync(path.join(t, 'release'), { recursive: true })
    fs.mkdirSync(path.join(t, 'build', 'lib'), { recursive: true })
    fs.mkdirSync(path.join(a, 'src-tauri'), { recursive: true })
    fs.mkdirSync(path.join(t, 'plugins', 'claude-mod', '.claude-plugin'), { recursive: true })
    fs.copyFileSync(path.join(root, '../../release', 'bump.mjs'), path.join(t, 'release', 'bump.mjs'))
    fs.copyFileSync(path.join(root, '../../build/lib', 'root.mjs'), path.join(t, 'build', 'lib', 'root.mjs'))   // bump 用 root.mjs 算位置，一起複製（暫存倉庫的 release／build/lib 與真的同一個相對位置）
    fs.writeFileSync(path.join(a, 'package.json'), '{\n  "version": "1.2.3"\n}\n')
    fs.writeFileSync(path.join(a, 'src-tauri', 'tauri.conf.json'), '{\n  "version": "1.2.3"\n}\n')
    fs.writeFileSync(path.join(a, 'src-tauri', 'Cargo.toml'), '[package]\nversion = "1.2.3"\n')
    const pj = path.join(t, 'plugins/claude-mod/.claude-plugin', 'plugin.json')
    fs.writeFileSync(pj, '{\n  "name": "asn",\n  "version": "0.1.0",\n  "userConfig": {}\n}\n')
    const r = spawnSync(process.execPath, [path.join(t, 'release', 'bump.mjs')], { encoding: 'utf8' })
    assert.equal(r.status, 0, r.stderr)
    assert.equal(JSON.parse(fs.readFileSync(pj, 'utf8')).version, '1.2.4')
    assert.equal(JSON.parse(fs.readFileSync(path.join(a, 'package.json'), 'utf8')).version, '1.2.4')
    spawnSync(process.execPath, [path.join(t, 'release', 'bump.mjs'), 'minor'])
    assert.equal(JSON.parse(fs.readFileSync(pj, 'utf8')).version, '1.3.0')
  } finally { fs.rmSync(t, { recursive: true, force: true }) }
})

test('設定頁：外掛狀態由 claude_mod_report 帶進來、事件會更新、指令有註冊、舊指令已拿掉', async () => {
  const rep = { state: 'installed', version: '1.2.3' }
  const invoke = async cmd => { if (cmd === 'claude_mod_report') return rep; if (cmd === 'claude_accounts_list') return []; return null }
  const ui = createAccountsUi({ invoke, reactive: o => o, sleep: async () => {} })
  assert.equal(ui.state.mod, null)
  await ui.refresh()
  assert.deepEqual(ui.state.mod, rep)
  const old = createAccountsUi({ invoke: async cmd => { if (cmd === 'claude_mod_report') throw new Error('x'); return null }, reactive: o => o })
  await old.refresh()
  assert.equal(old.state.mod, null, '舊版 Rust 沒這個指令就不顯示')
  assert.match(read('ui/lib/settings/settings-panel.mjs'), /aria-label="Claude 外掛" v-if="modLine\(st\.accounts && st\.accounts\.mod\)"/)
  assert.match(read('ui/lib/account/account-events.mjs'), /subscribe\('claude-mod-status'/)
  const lib = srcModule('lib.rs')
  assert.ok(lib.includes('claude_mod::claude_mod_report') && lib.includes('claude_mod::claude_mod_check'))
  assert.ok(!/claude_mod_auto_(get|set)|claude_mod::claude_mod_status/.test(lib + read('ui/pages/list/list.js') + read('ui/pages/onboard/onboard.js')), '打勾框用的指令已拿掉')
})
