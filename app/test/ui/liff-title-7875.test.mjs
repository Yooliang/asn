import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

const css = fs.readFileSync(new URL('../../ui/parts/liff.css', import.meta.url), 'utf8')
const rules = css.split('\n').filter(l => l.startsWith('.liff-title{'))

test('#7875 抬頭的群組名只有一行，放不下用「…」，不折成兩行被切一半，也不超出畫面', () => {
  assert.equal(rules.length, 1)
  for (const d of ['min-width:0', 'overflow:hidden', 'text-overflow:ellipsis', 'white-space:nowrap']) assert.match(rules[0], new RegExp(`[{;]${d}[;}]`), d)
})
