import { test } from 'node:test'
import assert from 'node:assert/strict'
import { resolveLoose } from '../helpers/token-radius-scan-2105.mjs'

test('#5657 resolveLoose 共用出口：相對／根相對／上層／編碼段解析與原本地版等價', () => {
  assert.equal(resolveLoose('ui/pages/a.html', 'kit.css'), 'ui/pages/kit.css')
  assert.equal(resolveLoose('ui/pages/a.html', '../themes/kit.css'), 'ui/themes/kit.css')
  assert.equal(resolveLoose('ui/pages/a.html', '/ui/kit.css'), 'ui/kit.css')
  assert.equal(resolveLoose('ui/pages/a.html', './kit.css?v=1#x'), 'ui/pages/kit.css')
  assert.equal(resolveLoose('ui/pages/a.html', '%2e%2e/kit.css'), 'ui/kit.css')
  assert.equal(resolveLoose('ui/pages/a.html', 'themes\\kit.css'), 'ui/pages/themes/kit.css')
})

test('#5657 resolveLoose 共用出口：外部 scheme 與 protocol-relative 不冒充本地路徑', () => {
  assert.equal(resolveLoose('ui/a.html', 'https://example.com/kit.css'), '\0https://example.com/kit.css')
  assert.equal(resolveLoose('ui/a.html', '//example.com/kit.css'), '\0//example.com/kit.css')
  assert.equal(resolveLoose('ui/a.html', '  javascript:x()'), '\0javascript:x()')
})
