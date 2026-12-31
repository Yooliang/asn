import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { wholeRows } from './_helpers.mjs'

test('#8618 信箱檔最後一行還在寫：只算寫完的那些，寫完再算進來', () => {
  const [a, b] = [{ id: '1', body: '早安' }, { id: '2', body: '第一行\n第二行' }]
  const line = JSON.stringify(b)
  for (let n = 0; n <= line.length; n++) assert.deepEqual(wholeRows(JSON.stringify(a) + '\n' + line.slice(0, n)), [a])
  assert.deepEqual(wholeRows(JSON.stringify(a) + '\n' + line + '\n'), [a, b])
  assert.deepEqual(wholeRows(''), [])
})

test('#8618 邊等邊讀的測試：不自己拆信箱檔，讀到寫一半的那一行會誤紅', () => {
  const here = new URL('./', import.meta.url)
  const waits = fs.readdirSync(here).filter(f => f.endsWith('.mjs')).map(f => [f, fs.readFileSync(new URL(f, here), 'utf8')]).filter(([, src]) => /\b(until|waitFor)\(/.test(src))
  assert.ok(waits.some(([f]) => f === 'partner-ops-1917.test.mjs'))
  const own = /readFileSync\(.*\.split\(['"]\\n['"]\).*JSON\.parse/
  assert.deepEqual(waits.flatMap(([f, src]) => src.split('\n').filter(l => own.test(l)).map(l => `${f}: ${l.trim()}`)), [])
})
