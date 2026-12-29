import test from 'node:test'
import fs from 'node:fs'
import path from 'node:path'

const mark = path.join(process.env.ASN_FIX_DIR, 'once.count')
const before = fs.existsSync(mark) ? fs.readFileSync(mark, 'utf8').length : 0
fs.appendFileSync(mark, 'x')

test('第一次慢到超時，之後正常', () => {
  if (before === 0) setTimeout(() => {}, 45000)
})
