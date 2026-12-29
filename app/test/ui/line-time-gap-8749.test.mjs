import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '../..')
const read = rel => fs.readFileSync(path.join(root, rel), 'utf8')
const decl = (css, prop) => {
  const m = css.match(new RegExp(`:has\\(> \\.l-time\\)[^}]*\\{${prop}:([^}]+)\\}`))
  assert.ok(m, `line.css 應有時間留白的 ${prop} 宣告`)
  return m[1].trim()
}
const token = (css, name, nth) => {
  const vals = [...css.matchAll(new RegExp(`${name}:(\\d+)px`, 'g'))].map(m => Number(m[1]))
  assert.ok(vals.length > nth, `kit.css 應定義 ${name}`)
  return vals[nth]
}
test('#8749 清新外觀名單時間留白跟字級一起縮放，系統字體調大時長名字不碰時間', () => {
  const line = read('ui/themes/line/line.css')
  const kit = read('ui/themes/base/kit.css')
  const pad = decl(line, 'padding-right')
  const mar = decl(line, 'margin-right')
  assert.equal(pad, mar, '名字留白與等待手留白應同值')
  const m = pad.match(/^([\d.]+)em$/)
  assert.ok(m, `留白應以 em 計、跟著字級縮放，實際是 ${pad}`)
  const em = Number(m[1])
  for (const nth of [0, 1]) {
    const fs2 = token(kit, '--fs-2', nth)
    const fs3 = token(kit, '--fs-3', nth)
    for (const scale of [1, 1.3, 2]) {
      const reserve = em * fs3 * scale
      const timeWidth = 4.75 * fs2 * scale + 2
      assert.ok(reserve >= timeWidth, `字級 ${scale} 倍時留白 ${reserve.toFixed(1)}px 應蓋住時間寬 ${timeWidth.toFixed(1)}px`)
    }
  }
})
