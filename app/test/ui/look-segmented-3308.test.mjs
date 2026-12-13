import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { segView } from '../../ui/lib/core/ui-kit.mjs'

test('分段鈕：只有現值那段勾著，壞選項濾掉（#3308）', () => {
  assert.deepEqual(segView([{ value: 'custom', label: '自訂' }, { value: 'native', label: '原生' }], 'native'),
    [{ value: 'custom', label: '自訂', checked: false }, { value: 'native', label: '原生', checked: true }])
  assert.deepEqual(segView(null, 'x'), [])
  assert.deepEqual(segView([{ value: 1 }, null, { value: 'a' }], 'a'), [{ value: 'a', label: 'a', checked: true }])
})

test('外觀頁不再有整頁寬下拉，分區與主題打勾在（#3308）', () => {
  const src = fs.readFileSync(new URL('../../ui/parts/look-panel.mjs', import.meta.url), 'utf8')
  assert.doesNotMatch(src, /<select/)
  assert.match(src, /asn-segmented/)
  for (const t of ['視窗', '頭像、工具列與文字', '名單']) assert.ok(src.includes(t), t)
  assert.match(src, /asn-look-check/)
})

test('分區順序照 #1547 定案：視窗外框、視窗模式、頭像模式、工具列位置、文字底色、分頁依、分組依（#3308）', () => {
  const src = fs.readFileSync(new URL('../../ui/parts/look-panel.mjs', import.meta.url), 'utf8')
  const sec = src.match(/const SECTIONS = \[(.*)\]/)[1]
  assert.deepEqual([...sec.matchAll(/'(frame|mode|dpMode|toolbar|bubble|tabDim|groupDim)'/g)].map(m => m[1]), ['frame', 'mode', 'dpMode', 'toolbar', 'bubble', 'tabDim', 'groupDim'])
})
