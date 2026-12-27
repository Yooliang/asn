import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { browserPage } from '../../ui/shells/web-page.mjs'

test('瀏覽器頁面的每個動作只寫一份，重新整理照舊', () => {
  const src = fs.readFileSync(new URL('../../ui/shells/web-page.mjs', import.meta.url), 'utf8')
  const names = [...src.matchAll(/^ {4}(\w+):/gm)].map(m => m[1])
  assert.deepEqual(names, [...new Set(names)])
  let n = 0
  browserPage({ location: { reload: () => { n++ } } }).reload()
  assert.equal(n, 1)
})
