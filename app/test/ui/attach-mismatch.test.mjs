import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { bytesBase64, parsePhoto } from '../../ui/lib/web/web-attach.mjs'

const { cases } = JSON.parse(readFileSync(new URL('../../../shared/test-vectors/attach-mismatch.json', import.meta.url), 'utf8'))

for (const { name, hex, text } of cases) {
  test(`內容對不上副檔名：${name}（${hex.slice(0, 8)}）寫清楚原因`, () => {
    const data = bytesBase64(Uint8Array.from(hex.match(/../g), h => parseInt(h, 16)))
    assert.throws(() => parsePhoto({ kind: 'file', name, data }), { message: text })
  })
}
