import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'

fs.appendFileSync(path.join(process.env.ASN_FIX_DIR, 'fail.count'), 'x')

test('直接失敗', () => {
  assert.fail('壞掉的測試')
})
