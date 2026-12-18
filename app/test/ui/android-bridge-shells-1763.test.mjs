import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { stripSlashComments as stripComments } from '../helpers/name-key-strip.mjs'

const UI = fileURLToPath(new URL('../../ui', import.meta.url))
const uiFiles = () => {
  const out = []
  const walk = d => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name)
      if (e.isDirectory()) { if (e.name !== 'vendor' && e.name !== 'node_modules') walk(p) }
      else if (/\.(mjs|js|html)$/.test(e.name)) out.push({ path: path.relative(UI, p).split(path.sep).join('/'), src: stripComments(fs.readFileSync(p, 'utf8')) })
    }
  }
  walk(UI)
  return out.sort((a, b) => a.path.localeCompare(b.path))
}
const BRIDGE = 'shells/android-bridge.mjs'
const DEFINES = /\bexport\s+(?:(?:async\s+)?function\s*\*?\s*|(?:const|let|var)\s+)(androidBridge|shellShareText)\b|\bas\s+(androidBridge|shellShareText)\b/
const READS_SHELL = /\bAsnAndroid\b/
const NOT_YET_MOVED = ['lib/mobile/mobile-confirm.mjs']

test('#1763 R12：安卓外殼橋只定義在 shells/android-bridge.mjs，別處要用就從那裡匯入', () => {
  const files = uiFiles()
  assert.ok(files.some(f => f.path === 'lib/mobile/mobile.mjs'), '有掃到 lib')
  assert.deepEqual(files.filter(f => DEFINES.test(f.src)).map(f => f.path), [BRIDGE])
  const users = files.filter(f => f.path !== BRIDGE && /\b(androidBridge|shellShareText)\s*\(/.test(f.src))
  assert.ok(users.length >= 3, '有掃到使用的頁')
  for (const f of users) assert.match(f.src, /from\s+['"](?:\.\/|[^'"]*\/shells\/)android-bridge\.mjs['"]/, `${f.path} 要從 ${BRIDGE} 匯入`)
})

test('#1763 R12：碰安卓外殼（AsnAndroid）只在 shells/；還沒搬的列在這裡，只准少', () => {
  const outside = uiFiles().filter(f => !f.path.startsWith('shells/') && READS_SHELL.test(f.src)).map(f => f.path)
  assert.deepEqual(outside, NOT_YET_MOVED)
})

test('#1763 R12：偵測規則抓得到「在 lib 再寫一份外殼橋」', () => {
  for (const code of ['export function androidBridge(win) {}', 'export const shellShareText = win => null', 'export { make as androidBridge }']) assert.ok(DEFINES.test(stripComments(code)), code)
  assert.equal(DEFINES.test(stripComments('// function androidBridge(win)')), false)
  assert.equal(DEFINES.test('const bridge = androidBridge(window)'), false)
  assert.equal(DEFINES.test('const androidBridge = phoneShell'), false, '頁面裡的區域變數不算再寫一份')
})
