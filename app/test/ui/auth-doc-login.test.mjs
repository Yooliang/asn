import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = fileURLToPath(new URL('../../../', import.meta.url))
const read = f => fs.readFileSync(path.join(ROOT, f), 'utf8')
const doc = read('docs/AUTH.md').replace(/\r\n/g, '\n')
const section = title => {
  const from = doc.indexOf(`\n## ${title}`)
  assert.ok(from >= 0, `docs/AUTH.md 少了「${title}」這一節`)
  const to = doc.indexOf('\n## ', from + 1)
  return doc.slice(from, to < 0 ? undefined : to)
}
const SECTIONS = ['手機版登入現況', '用 LINE 登入怎麼接到 LIFF 的帳號']
const citesOf = text => [...text.matchAll(/`([\w./-]+\.\w+):(\d+)`（`([^`]+)`）/g)].map(m => ({ file: m[1], line: Number(m[2]), name: m[3] }))

for (const title of SECTIONS) {
  test(`docs/AUTH.md「${title}」引用的檔案都在，括號裡的名字在那個檔找得到`, () => {
    const text = section(title)
    const cites = citesOf(text)
    assert.ok(cites.length >= 20, `只認得 ${cites.length} 個引用`)
    assert.equal(cites.length, [...text.matchAll(/`[\w./-]+\.\w+:\d+`/g)].length, '每個「檔:行」後面都要接（`名字`）')
    const bad = cites.filter(c => !fs.existsSync(path.join(ROOT, c.file)) || !read(c.file).includes(c.name))
    assert.deepEqual(bad, [])
  })
}

const SCAN = ['app/ui', 'app/src-tauri/src', 'site_official/public', 'site_webapp', 'site_liff', 'supabase/functions']
const SKIP = new Set(['node_modules', 'vendor', 'dist'])
const walk = dir => fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true }).flatMap(e => {
  const f = `${dir}/${e.name}`
  if (e.isDirectory()) return SKIP.has(e.name) ? [] : walk(f)
  return /\.(mjs|js|ts|rs|html)$/.test(e.name) && !/tests?\.(rs|ts)$/.test(e.name) ? [f] : []
})

test('把 Google 與 GitHub 兩種登入寫死的檔案，都列在「手機版登入現況」', () => {
  const hard = SCAN.flatMap(walk).filter(f => { const s = read(f); return /['"]google['"]/.test(s) && /['"]github['"]/.test(s) })
  assert.ok(hard.length >= 5, `只掃到 ${hard.length} 個檔`)
  const listed = new Set(citesOf(section('手機版登入現況')).map(c => c.file))
  assert.deepEqual(hard.filter(f => !listed.has(f)), [])
})
