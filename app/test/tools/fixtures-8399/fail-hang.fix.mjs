import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'

fs.appendFileSync(path.join(process.env.ASN_FIX_DIR, 'fail-hang.count'), 'x')

test('失敗之後收不掉', () => {
  setTimeout(() => {}, 30000)
  assert.fail('壞掉的測試')
})
