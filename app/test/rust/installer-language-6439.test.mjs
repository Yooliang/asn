import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const tauriDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../src-tauri')
const readConf = name => JSON.parse(fs.readFileSync(path.join(tauriDir, name), 'utf8'))

test('#6439 Windows 安裝檔含繁中與英文、跟系統語言走：都對不上時用排第一的繁中，不跳語言選擇框', () => {
  const nsis = readConf('tauri.conf.json').bundle.windows.nsis
  assert.deepEqual(nsis.languages, ['TradChinese', 'English'])
  assert.notEqual(nsis.displayLanguageSelector, true)
})

test('#6439 其他打包設定檔不另寫安裝檔語言，語言只在 tauri.conf.json 一處', () => {
  const others = fs.readdirSync(tauriDir).filter(f => /^tauri\..+\.conf\.json$/.test(f))
  assert.ok(others.includes('tauri.windows.conf.json'))
  for (const f of others) assert.equal(readConf(f).bundle?.windows?.nsis, undefined, f)
})

test('#6439 安裝掛鉤執行的指令不含中文：英文安裝畫面不會冒出中文', () => {
  const lines = fs.readFileSync(path.join(tauriDir, 'installer-hooks.nsh'), 'utf8').split(/\r?\n/)
  const code = lines.filter(l => !/^\s*[;#]/.test(l))
  assert.ok(code.some(l => l.includes('NSIS_HOOK_PREINSTALL')))
  assert.deepEqual(code.filter(l => /\p{Script=Han}/u.test(l)), [])
})
