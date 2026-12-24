import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

const read = p => fs.readFileSync(new URL(p, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const css = read('../../ui/parts/style-chat-media.css')
const rule = sel => {
  const line = css.split('\n').find(l => l.startsWith(`${sel}{`))
  assert.ok(line, `找不到 ${sel}`)
  return Object.fromEntries(line.slice(sel.length + 1, line.lastIndexOf('}')).split(';').map(d => d.split(':').map(x => x.trim())))
}

test('#7532 要密碼的小視窗：說明再長，只有說明那一區會捲，其餘留在視窗裡', () => {
  assert.equal(rule('.ap-win').height, '100%')
  assert.equal(rule('.ap-win')['box-sizing'], 'border-box')
  assert.equal(rule('.ap-form')['max-height'], '100%')
  assert.equal(rule('.ap-form>*').flex, 'none')
  const info = rule('.ap-form>.ap-info')
  assert.deepEqual([info.flex, info['min-height'], info['overflow-y']], ['0 1 auto', '0', 'auto'])
})

test('#7532 說明那一區是表單的直接子層，視窗大小照舊', () => {
  assert.match(read('../../ui/pages/askpass/askpass.html'), /<form [^>]*class="ap-form"[^>]*>\s*<h1 class="ap-h">[^\n]*\n\s*<dl class="ap-info">/)
  assert.match(read('../../src-tauri/src/askpass/dialog.rs'), /\.inner_size\(460\.0, 400\.0\)\s*\.resizable\(false\)/)
})
