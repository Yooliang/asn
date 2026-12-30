import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

test('測試要先載入一個檔時，路徑一律換成 file:// 網址：直接給 C:\\ 開頭的路徑，Windows 上整支起不來', () => {
  const dir = new URL('./', import.meta.url)
  const uses = fs.readdirSync(dir).filter(n => n.endsWith('.mjs'))
    .flatMap(n => [...fs.readFileSync(new URL(n, dir), 'utf8').matchAll(/['`]--import(?:', *| )(.{0,30})/g)].map(m => [n, m[1]]))
  assert.ok(uses.length >= 6, `只找到 ${uses.length} 處`)
  assert.deepEqual(uses.filter(([, next]) => !/^(\$\{)?pathToFileURL\(/.test(next)), [])
})
