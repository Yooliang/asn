import test from 'node:test'
import fs from 'node:fs'
import path from 'node:path'

const mark = path.join(process.env.ASN_FIX_DIR, 'once.count')
const count = fs.existsSync(mark) ? Number(fs.readFileSync(mark, 'utf8')) : 0
fs.writeFileSync(mark, String(count + 1))

test('第一次慢到超時，之後正常', () => {
  if (count === 0) setTimeout(() => {}, 30000)
})
