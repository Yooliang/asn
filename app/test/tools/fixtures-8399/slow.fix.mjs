import test from 'node:test'
import fs from 'node:fs'
import path from 'node:path'

fs.appendFileSync(path.join(process.env.ASN_FIX_DIR, 'slow.count'), 'x')

test('每次都慢到超時', () => {
  setTimeout(() => {}, 30000)
})
