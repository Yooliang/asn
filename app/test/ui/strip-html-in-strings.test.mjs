import { test } from 'node:test'
import assert from 'node:assert/strict'
import { stripSlashComments } from '../helpers/name-key-strip.mjs'

test('#3512 去註解 htmlInStrings：字串同一段裡自己收尾的 <!-- --> 才清；跨字串、跨到程式本身的 <!-- 與沒開選項都不動，長度不變', () => {
  const on = text => stripSlashComments(text, { htmlInStrings: true })
  const apart = "const a = '<!--'; f(x.name); const b = '-->'"
  assert.equal(on(apart), apart)
  const tpl = 'const t = `<!-- x.name -->${y.name}`'
  assert.ok(!on(tpl).includes('x.name') && on(tpl).includes('y.name'))
  assert.equal(on(tpl).length, tpl.length)
  const quoted = "const s = '<!-- x.name -->'; z.name"
  assert.ok(!on(quoted).includes('x.name') && on(quoted).includes('z.name'))
  assert.ok(stripSlashComments(tpl).includes('x.name') && stripSlashComments(quoted).includes('x.name'), '沒開選項：name-key 守門與註釋棘輪的行為不變')
})
