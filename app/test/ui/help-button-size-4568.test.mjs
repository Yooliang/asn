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
