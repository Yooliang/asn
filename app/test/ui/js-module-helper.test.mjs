// 測試輔助 jsSource／jsParts（test/helpers/js-module.mjs）：拆檔後讀得到「本檔＋同名資料夾」的原文。
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { jsSource, jsParts } from '../helpers/js-module.mjs'

const NL = String.fromCharCode(10)
const CR = String.fromCharCode(13)

test('沒有同名資料夾：原樣讀本檔（換行統一成 LF），零件清單是空的', () => {
  const text = jsSource('ui/lib/avatar/avatar-badge.mjs')
  assert.ok(text.length > 100)
  assert.ok(!text.includes(CR))
  assert.deepEqual(jsParts('ui/lib/avatar/avatar-badge.mjs'), [])
})

test('有同名資料夾：子檔在前、本檔在最後；子資料夾也讀；只認 .js／.mjs', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'jsmod-'))
  try {
    fs.mkdirSync(path.join(root, 'foo', 'deep'), { recursive: true })
    fs.writeFileSync(path.join(root, 'foo.mjs'), '// main' + CR + NL)
    fs.writeFileSync(path.join(root, 'foo', 'b.mjs'), '// b' + NL)
    fs.writeFileSync(path.join(root, 'foo', 'a.js'), '// a' + NL)
    fs.writeFileSync(path.join(root, 'foo', 'deep', 'c.mjs'), '// c' + NL)
    fs.writeFileSync(path.join(root, 'foo', 'note.md'), '# 不讀' + NL)
    assert.equal(jsSource('foo.mjs', root), ['// a', '', '// b', '', '// c', '', '// main', ''].join(NL))
    assert.deepEqual(jsParts('foo.mjs', root), ['foo/a.js', 'foo/b.mjs', 'foo/deep/c.mjs'])
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})
