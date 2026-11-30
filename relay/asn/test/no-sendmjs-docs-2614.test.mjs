// #2614 守門：Node 版收寄信指令已刪除，說明與外掛／擴充的程式都不准再把它當成寄信方式或退路，寄信一律寫 asn-cli。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..')
const read = (...p) => fs.readFileSync(path.join(root, ...p), 'utf8').replace(/\r\n/g, '\n')

const DOCS = [
  ['web', 'relay', 'SKILL.md'],
  ['relay', 'claude-mod', 'README.md'],
  ['relay', 'claude-mod', 'skills', 'asn', 'SKILL.md'],
  ['relay', 'claude-mod', '.claude-plugin', 'plugin.json'],
  ['relay', 'pi-extension', 'README.md'],
  ['relay', 'asn', 'ui', 'lib', 'guides.mjs'],
]
// 讀舊設定的退路程式
const CODE = [
  ['relay', 'claude-mod', 'hooks', 'lib.ts'],
  ['relay', 'claude-mod', 'hooks', 'register.ts'],
  ['relay', 'pi-extension', 'lib.mjs'],
  ['relay', 'pi-extension', 'index.ts'],
]
// 已經拿掉的舊設定項
const LEGACY = ['ASN_SEND_MJS', 'send_mjs_path', 'sendMjsPath', 'ASN_NODE_PATH', 'node_path', 'nodePath']

test('#2614：給人看的說明不再教人用已刪除的 Node 版收寄信指令', () => {
  for (const f of DOCS) {
    const text = read(...f)
    for (const gone of ['relay/machine', 'relay/cloud-agent']) assert.ok(!text.includes(gone), `${f.join('/')} 還指向已刪除的 ${gone}`)
  }
})

test('#2614：舊設定項（send_mjs_path、ASN_SEND_MJS 等）在說明與程式裡都沒有了', () => {
  for (const f of [...DOCS, ...CODE]) {
    const text = read(...f)
    for (const k of LEGACY) assert.ok(!text.includes(k), `${f.join('/')} 還有舊設定項 ${k}`)
  }
})

test('#2614：外掛設定頁只剩 asn-cli 路徑', () => {
  const cfg = JSON.parse(read('relay', 'claude-mod', '.claude-plugin', 'plugin.json')).userConfig
  assert.deepEqual(Object.keys(cfg), ['asn_cli_path'])
  assert.ok(cfg.asn_cli_path.description.includes('優先使用'), 'asn_cli_path 要維持主要設定')
})

test('#2614：寄信技能說明的 Linux 無畫面節點指向 Rust 無視窗版', () => {
  const skill = read('web', 'relay', 'SKILL.md')
  assert.ok(skill.includes('asn-bridge') && skill.includes('LINUX-HEADLESS.md'), '要指到 asn-bridge 與安裝說明')
  assert.ok(!/Node 版收寄信指令正在退場|沿用 Node 版/.test(skill), 'Node 版已刪除，不可再寫正在退場或沿用')
})
