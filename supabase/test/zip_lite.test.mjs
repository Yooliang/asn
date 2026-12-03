// tools/release/zip_lite.mjs 的 zip 讀寫（node --test supabase/test/zip_lite.test.mjs）。
import test from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { buildZip, listZip } from '../../tools/release/zip_lite.mjs'

test('zip_lite：中文檔名、空檔、壓不下去的檔案都能來回，CRC 驗證通過', () => {
  const rnd = crypto.randomBytes(500)
  const zip = buildZip([
    { name: '安裝.cmd', data: Buffer.from('@echo off\r\n') },
    { name: 'app/空.txt', data: Buffer.alloc(0) },
    { name: 'app/rnd.bin', data: rnd },
    { name: 'app/長.txt', data: Buffer.from('abc'.repeat(1000)) },
  ])
  const back = Object.fromEntries(listZip(zip).map(e => [e.name, e.data]))
  assert.deepEqual(Object.keys(back).sort(), ['app/rnd.bin', 'app/空.txt', 'app/長.txt', '安裝.cmd'].sort())
  assert.equal(back['安裝.cmd'].toString(), '@echo off\r\n')
  assert.ok(back['app/rnd.bin'].equals(rnd))
  assert.equal(back['app/長.txt'].length, 3000)
  assert.throws(() => buildZip([{ name: '../evil', data: Buffer.from('x') }]))
  assert.throws(() => buildZip([{ name: 'a\\b', data: Buffer.from('x') }]))
})
