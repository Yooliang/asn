import { test } from 'node:test'
import assert from 'node:assert/strict'
import { blocks } from './_helpers.mjs'

test('#7966 attach.mjs：存成 UTF-16 的文字檔收得下來，偽裝的執行檔照舊擋', () => {
  const src = blocks()['attach.mjs']
  const magicOk = new Function(`${src.slice(src.indexOf('const textOk'), src.indexOf('async function main'))}\nreturn magicOk`)()
  const le = Buffer.from('\ufeffname,數量\r\n甲Ø,3\r\n', 'utf16le')
  const be = Buffer.from(le).swap16()
  for (const b of [le, be, Buffer.from('數量\n')]) assert.equal(magicOk('text/csv', b), true)
  const exe = Buffer.from([0xff, 0xfe, 0x4d, 0x5a, 0x90, 0, 3, 0, 0, 0, 4, 0, 0, 0])
  for (const b of [le.subarray(1), be.subarray(0, 7), exe, exe.subarray(2)]) assert.equal(magicOk('text/csv', b), false)
  assert.equal(magicOk('application/pdf', le), false)
})
