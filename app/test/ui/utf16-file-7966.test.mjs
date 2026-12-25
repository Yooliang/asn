import { test } from 'node:test'
import assert from 'node:assert/strict'
import { bytesBase64, contentOk, parsePhoto } from '../../ui/lib/web/web-attach.mjs'

const file = (text, big) => {
  const b = Buffer.from(`\ufeff${text}`, 'utf16le')
  return new Uint8Array(big ? Buffer.from(b).swap16() : b)
}

test('#7966 網頁版：存成 UTF-16 的文字檔傳得出去，內容原封不動', () => {
  for (const name of ['清單.txt', '數量.csv', '設定.json', '說明.md']) for (const big of [false, true]) {
    const bytes = file('name,數量\r\n\u001b[31m甲😀Ø,3\r\n', big)
    assert.deepEqual(parsePhoto({ kind: 'file', name, data: bytesBase64(bytes) }).bytes, bytes)
  }
})

test('#7966 偽裝的執行檔、切掉半個字的照舊擋；別種檔不放寬', () => {
  const exe = Uint8Array.from([0xff, 0xfe, 0x4d, 0x5a, 0x90, 0, 3, 0, 0, 0, 4, 0, 0, 0])
  for (const bytes of [exe, exe.subarray(2), file('abc').subarray(0, 7), new Uint8Array(4)]) assert.equal(contentOk('text/plain', bytes), false)
  assert.equal(contentOk('application/pdf', file('%PDF-')), false)
})
