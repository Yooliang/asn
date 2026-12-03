// scripts/file-out.mjs（寫檔先建資料夾、基準檔文字）與 scripts/cdp-lib.mjs 的 capturePng（截圖轉 PNG）。
// #2479 清債：原本在 hit-targets、settings-effects、fixed-sleeps、smoke-ui、ui-shots 各寫一份。
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { crlfJson, writeFileDeep } from '../scripts/file-out.mjs'
import { capturePng, secondsSince } from '../scripts/cdp-lib.mjs'

test('writeFileDeep：上層資料夾（多層）不存在就先建好再寫；已存在的檔案被蓋掉', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'file-out-'))
  try {
    const file = path.join(dir, 'a', 'b', 'c.txt')
    writeFileDeep(file, '第一次')
    assert.equal(fs.readFileSync(file, 'utf8'), '第一次')
    writeFileDeep(file, Buffer.from('第二次'))
    assert.equal(fs.readFileSync(file, 'utf8'), '第二次')
    writeFileDeep(path.join(dir, 'top.txt'), 'x')
    assert.equal(fs.readFileSync(path.join(dir, 'top.txt'), 'utf8'), 'x', '上層資料夾已存在也能寫')
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})

test('crlfJson：縮排 1 格、CRLF 換行、結尾一個換行（與改前 hit-targets／settings-effects 寫的基準檔逐字相同）', () => {
  assert.equal(crlfJson({ a: 1, b: [2, 3], c: { d: 'x' } }), '{\r\n "a": 1,\r\n "b": [\r\n  2,\r\n  3\r\n ],\r\n "c": {\r\n  "d": "x"\r\n }\r\n}\r\n')
  assert.equal(crlfJson([]), '[]\r\n')
})

test('capturePng：呼叫 Page.captureScreenshot（png），把 base64 轉成 Buffer', async () => {
  const calls = []
  const S = async (method, params) => { calls.push([method, params]); return { data: Buffer.from('假圖片').toString('base64') } }
  const png = await capturePng(S)
  assert.ok(Buffer.isBuffer(png))
  assert.equal(png.toString('utf8'), '假圖片')
  assert.deepEqual(calls, [['Page.captureScreenshot', { format: 'png' }]])
})

test('secondsSince：從那個時間點到現在過了幾秒，四捨五入', () => {
  const real = Date.now
  Date.now = () => 10_000_000
  try {
    assert.equal(secondsSince(10_000_000 - 1499), 1)
    assert.equal(secondsSince(10_000_000 - 1500), 2)
    assert.equal(secondsSince(10_000_000), 0)
  } finally { Date.now = real }
})
