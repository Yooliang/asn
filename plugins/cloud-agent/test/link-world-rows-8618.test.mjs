import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { tmp } from './_helpers.mjs'
import { linesOf } from './_ledger-world.mjs'
import { wholeRows } from './_link-world.mjs'

const [A, B] = [{ id: '1', body: '早安' }, { id: '2', body: '第一行\n第二行' }]
const [first, second] = [A, B].map(m => JSON.stringify(m))

test('#8618 信箱檔最後一行還在寫：只算寫完的那些，寫完再算進來', () => {
  for (let n = 0; n <= second.length; n++) assert.deepEqual(wholeRows(first + '\n' + second.slice(0, n)), [A])
  assert.deepEqual(wholeRows(first + '\n' + second + '\n'), [A, B])
  assert.deepEqual(wholeRows(''), [])
})

test('邊等邊讀的檔：還沒建、剛建好是空的、寫到一半，都只算寫完的那些', t => {
  const d = tmp()
  t.after(() => fs.rmSync(d, { recursive: true, force: true }))
  const file = path.join(d, 'inbox.jsonl')
  assert.deepEqual(linesOf(file), [])
  for (let n = 0; n <= first.length; n++) {
    fs.writeFileSync(file, first.slice(0, n))
    assert.deepEqual(linesOf(file), [])
  }
  fs.writeFileSync(file, first + '\n' + second)
  assert.deepEqual(linesOf(file), [A])
  fs.writeFileSync(file, first + '\n' + second + '\n')
  assert.deepEqual(linesOf(file), [A, B])
})
