import { test } from 'node:test'
import assert from 'node:assert/strict'
import { makeRedefinesToken } from '../helpers/token-radius-scan-2105.mjs'

const redefinesToken = makeRedefinesToken(text => text)

test('makeRedefinesToken 模板字串的插值記號先拿掉再比對：拼出來的 token 名也要抓到', () => {
  assert.equal(redefinesToken("el.style.setProperty(`--radius-${1}`, '9px')"), true)
  assert.equal(redefinesToken("el.style.setProperty(`--sp-${3}`, '9px')"), true)
  assert.equal(redefinesToken("el.style.setProperty(`--other-${1}`, '9px')"), false)
})

test('makeRedefinesToken 字面的跳脫字元（tab、換行、換頁、垂直 tab、歸位）當空白處理：不能黏在 token 名前面', () => {
  for (const esc of ['\\t', '\\n', '\\r', '\\f', '\\v']) {
    assert.equal(redefinesToken('.a{' + esc + '--radius-1:9px}'), true, esc)
    assert.equal(redefinesToken('.a{' + esc + '--sp-2:9px}'), true, esc)
  }
  assert.equal(redefinesToken('.a{\\x--radius-1:9px}'), false)
})
