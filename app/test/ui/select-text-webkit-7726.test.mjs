import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ui = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../ui')
const files = fs.readdirSync(ui, { recursive: true }).map(String).filter(f => f.endsWith('.css') && !f.split(path.sep).includes('vendor'))
const value = (body, prop) => body.split(';').map(d => d.trim()).filter(d => d.startsWith(`${prop}:`)).at(-1)?.slice(prop.length + 1).trim()

test('#7726 能不能選字：寫了 user-select 就要一起寫 -webkit-user-select，值一樣（Safari 與 Linux 電腦版只認後面那個）', () => {
  assert.ok(files.length > 10, '讀得到樣式檔')
  const miss = []
  let seen = 0
  for (const f of files) {
    const css = fs.readFileSync(path.join(ui, f), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
    for (const [, sel, body] of css.matchAll(/([^{}]*)\{([^{}]*)\}/g)) {
      const plain = value(body, 'user-select')
      if (plain === undefined) continue
      seen++
      if (value(body, '-webkit-user-select') !== plain) miss.push(`${f} ${sel.trim()}`)
    }
  }
  assert.ok(seen > 20, '真的有掃到')
  assert.deepEqual(miss, [])
})
