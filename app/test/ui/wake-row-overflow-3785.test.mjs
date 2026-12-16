import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { roomLog } from '../../ui/lib/mobile/mobile-rooms.mjs'
import { LONG_WORD_MSGS } from '../smoke/probes/longWord.mjs'

const THEMES = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'ui', 'themes')
const read = f => fs.readFileSync(path.join(THEMES, f), 'utf8').replace(/\r\n/g, '\n').replace(/\/\*[\s\S]*?\*\//g, '')
const groupCss = read('base/group.css')

const ruleOf = (css, selector) => {
  const hit = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].find(m => m[1].split(',').map(s => s.trim()).includes(selector))
  assert.ok(hit, `group.css 找不到 ${selector} 的規則`)
  return hit[2]
}

test('#3785 叫醒順序所在的操作列不超出訊息欄寬（nowrap 的最小內容寬會把 .msgs 撐出橫捲）', () => {
  const body = ruleOf(groupCss, '.m-act')
  assert.match(body, /max-width:calc\(100% - 12px\)/, '.m-act 要限制在訊息欄寬內（扣掉自己的 12px 左邊距）')
  assert.match(body, /margin:0 0 0 var\(--sp-3\)/)
  assert.match(body, /overflow:hidden/)
})

test('#3785 叫醒順序列太長時在列內自己左右捲，內容不被裁掉', () => {
  const body = ruleOf(groupCss, '.m-act .wake-tags')
  assert.match(body, /min-width:0/)
  assert.match(body, /overflow-x:auto/)
  assert.doesNotMatch(body, /overflow:hidden/)
  assert.match(groupCss, /\.m-act \.wake-tags::-webkit-scrollbar\{display:none\}/)
})

test('#3785 探測用的長叫醒順序資料真的會產生很多標籤，且一個都沒少', () => {
  const log = roomLog(LONG_WORD_MSGS, ['me'], [])
  const withWake = log.filter(m => m.wake && m.wake.length)
  assert.equal(withWake.length, 1)
  assert.equal(withWake[0].wake.length, 9)
  assert.ok(withWake[0].wake.every(w => w.label.length >= 8))
})
