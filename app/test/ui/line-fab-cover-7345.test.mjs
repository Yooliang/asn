import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

const css = fs.readFileSync(new URL('../../ui/themes/line/line.css', import.meta.url), 'utf8')
const html = fs.readFileSync(new URL('../../ui/pages/list/list.html', import.meta.url), 'utf8')
const px = (selector, prop) => {
  const body = css.split('\n').find(l => l.startsWith(`:root[data-skin="line"] ${selector}{`))?.split('{')[1] ?? ''
  return Number(new RegExp(`(?:^|;)${prop}:(\\d+)px`).exec(body)?.[1])
}

test('#7345 清新外觀：名單捲到底時，最後一列停在「＋」上面，不會被蓋住', () => {
  const top = px('.search-plus', 'bottom') + px('.search-plus', 'height')
  assert.equal(top, 68)
  assert.ok(px('.content:has(.search-plus) .list::after', 'height') >= top + 8, '名單底下要留出「＋」的高度再多一點')
})

test('#7345 清新外觀：夥伴與對話兩份名單都在「＋」所在的那一塊裡', () => {
  const from = html.indexOf('class="content nsw-pager"')
  assert.ok(from > 0)
  const part = html.slice(from)
  assert.equal(part.split('class="search-plus"').length - 1, 2)
  for (const list of ['<div class="list" :ref=', '<div class="list chat-list"']) assert.ok(part.includes(list), list)
})
