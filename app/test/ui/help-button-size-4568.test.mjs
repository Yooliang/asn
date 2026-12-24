import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

const kit = fs.readFileSync(new URL('../../ui/themes/base/kit.css', import.meta.url), 'utf8')
const rule = selector => kit.split('\n').find(line => line.startsWith(`${selector}{`)) ?? ''
const px = (css, prop) => Number(new RegExp(`(?:^|[{;])\\s*${prop}:(-?\\d+)px`).exec(css)?.[1])

test('#4568：「？」圈圈畫 18px，點得到的範圍 44px', () => {
  const button = rule('.asn-help')
  const hit = rule('.asn-help::before')
  const border = Number(/border:(\d+)px/.exec(button)?.[1])
  assert.equal(px(button, 'width'), 18)
  assert.equal(px(button, 'height'), 18)
  assert.match(button, /box-sizing:border-box/)
  assert.equal(px(button, 'width') - 2 * border - 2 * px(hit, 'inset'), 44)
})

test('#4568：外觀頁「？」讓開標籤的距離照標籤字級算，不跟鈕自己的字級走', () => {
  const css = fs.readFileSync(new URL('../../ui/parts/style-settings.css', import.meta.url), 'utf8').split('\n')
  const row = css.find(line => line.startsWith('.asn-look-opt,')) ?? ''
  const help = css.find(line => line.startsWith('.asn-look-opt .asn-help{')) ?? ''
  const labelFont = /font-size:(var\(--[\w-]+\))/.exec(row)?.[1]
  assert.ok(labelFont, '讀不到外觀頁那一列的字級')
  const cols = css.find(line => line.startsWith('.asn-look-opt{')) ?? ''
  assert.ok(cols.includes('grid-template-columns:max-content minmax(calc('), '標籤那一欄跟著標籤的字寬走')
  assert.ok(cols.includes(`var(--look-chars,4)*${labelFont}`), cols)
  assert.ok(help.includes('grid-column:2;') && !/\dem\b|font-size/.test(help), help)
})
