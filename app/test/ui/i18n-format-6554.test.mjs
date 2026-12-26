import test from 'node:test'
import assert from 'node:assert/strict'
import { formatCount } from '../../ui/lib/i18n/format.mjs'
import { setLang } from '../../ui/lib/i18n/lang.mjs'
import { COUNT_CAP_TEXT, formatTokenCount } from '../../ui/lib/usage/usage-format.mjs'

test('#6554 繁中模式的數字跟既有寫法逐字相同，含上限與壞值', () => {
  setLang('zh-Hant')
  for (const n of [0, 9_876, 12_000, 1_680_000, 37_770_000, 250_000_000, 999_950_000_000]) {
    assert.equal(formatCount(n), formatTokenCount(n), String(n))
  }
  assert.equal(formatCount(12_000), '1.2 萬')
  assert.equal(formatCount(10_000_000_000_000_000), COUNT_CAP_TEXT)
  for (const bad of [-5, Number.NaN, Number.POSITIVE_INFINITY, 'x', null, undefined]) {
    assert.equal(formatCount(bad), '', String(bad))
  }
})

test('#6554 英文模式的數字有數字、沒有中文，壞值一樣回空字串', () => {
  setLang('en')
  try {
    for (const n of [0, 9_876, 12_000, 1_680_000, 250_000_000]) {
      const text = formatCount(n)
      assert.match(text, /\d/, String(n))
      assert.doesNotMatch(text, /[一-鿿]/, String(n))
    }
    assert.match(formatCount(1_680_000), /M$/)
    for (const bad of [-5, Number.NaN, 'x', null]) assert.equal(formatCount(bad), '', String(bad))
  } finally { setLang('zh-Hant') }
})
