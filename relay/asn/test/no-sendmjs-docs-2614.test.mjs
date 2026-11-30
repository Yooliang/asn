// #2614 第一步守門：給人看的說明不准再把 Node 版寄信指令當成寄信方式或退路，寄信一律寫 asn-cli。
// 程式裡讀舊設定的退路還在（之後的步驟才拿掉），所以只管文件；舊設定項的說明只能是「請勿使用」那種退場說明。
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
// 只准出現在「這是退場中的舊設定，請勿使用」那一行的字
const LEGACY = ['ASN_SEND_MJS', 'send_mjs_path', 'sendMjsPath', 'ASN_NODE_PATH']

test('#2614：給人看的說明不再教人用 Node 版 relay/machine/send.mjs 寄信', () => {
  for (const f of DOCS) {
    const text = read(...f)
    assert.ok(!text.includes('relay/machine/send.mjs'), `${f.join('/')} 還在教人用 relay/machine/send.mjs`)
  }
})

test('#2614：舊設定項（send_mjs_path、ASN_SEND_MJS 等）只能出現在寫明「退場」的那一行', () => {
  for (const f of DOCS.filter(f => !f.includes('plugin.json'))) {
    read(...f).split('\n').forEach((line, i) => {
      if (LEGACY.some(k => line.includes(k))) assert.ok(line.includes('退場'), `${f.join('/')}:${i + 1} 提到舊設定項卻沒寫它正在退場：${line.slice(0, 60)}`)
    })
  }
})

test('#2614：外掛設定頁的舊設定項說明要寫明正在退場、請勿使用', () => {
  const cfg = JSON.parse(read('relay', 'claude-mod', '.claude-plugin', 'plugin.json')).userConfig
  for (const k of ['send_mjs_path', 'node_path']) {
    assert.ok(cfg[k].description.includes('退場'), `${k} 的說明沒寫正在退場`)
    assert.ok(cfg[k].description.includes('asn-cli'), `${k} 的說明沒指到 asn-cli`)
  }
  assert.ok(cfg.asn_cli_path.description.includes('優先使用'), 'asn_cli_path 要維持主要設定')
})

test('#2614：寄信技能說明的 Linux 無畫面節點改指 Rust 無視窗版，不再沿用 Node 版', () => {
  const skill = read('web', 'relay', 'SKILL.md')
  assert.ok(skill.includes('asn-bridge') && skill.includes('LINUX-HEADLESS.md'), '要指到 asn-bridge 與安裝說明')
  assert.ok(skill.includes('Node 版收寄信指令正在退場'), '要寫明 Node 版正在退場')
  assert.ok(!/沿用 Node 版/.test(skill), '不可再寫沿用 Node 版')
})
