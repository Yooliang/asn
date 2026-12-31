import test from 'node:test'
import assert from 'node:assert/strict'
import { wholeRows } from './_link-world.mjs'

test('#8618 信箱檔最後一行還在寫：只算寫完的那些，寫完再算進來', () => {
  const [a, b] = [{ id: '1', body: '早安' }, { id: '2', body: '第一行\n第二行' }]
  const line = JSON.stringify(b)
  for (let n = 0; n <= line.length; n++) assert.deepEqual(wholeRows(JSON.stringify(a) + '\n' + line.slice(0, n)), [a])
  assert.deepEqual(wholeRows(JSON.stringify(a) + '\n' + line + '\n'), [a, b])
  assert.deepEqual(wholeRows(''), [])
})
