import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const REPO = fileURLToPath(new URL('../../../', import.meta.url))
const DIRS = ['app/test', 'ci', 'release', 'supabase/test', 'site_demo/test', 'site_webapp/test', 'site_liff/test']
const walk = dir => (fs.existsSync(dir) ? fs.readdirSync(dir, { withFileTypes: true }).flatMap(e => (e.name === 'node_modules' ? [] : e.isDirectory() ? walk(path.join(dir, e.name)) : e.name.endsWith('.mjs') ? [path.join(dir, e.name)] : [])) : [])
const RAW = /import\.meta\.url\)\.pathname(?!\.replace\()/
const bad = src => src.split('\n').some(l => RAW.test(l))

test('從檔案網址取路徑要用 fileURLToPath：直接拿 pathname 在 Windows 會多一個斜線，發版才紅', () => {
  const hits = DIRS.flatMap(d => walk(path.join(REPO, d))).filter(f => bad(fs.readFileSync(f, 'utf8'))).map(f => path.relative(REPO, f).replaceAll('\\', '/'))
  assert.deepEqual(hits, [], '改成 fileURLToPath(new URL(…, import.meta.url))')
})

test('守門抓得到壞寫法，放過已經去掉斜線的舊寫法', () => {
  const end = 'import.meta' + '.url).pathname'
  assert.equal(bad(`const A = new URL('../x/', ${end}`), true)
  assert.equal(bad(`const A = new URL('../x/', ${end}.replace(/^\\/([A-Za-z]:)/, '$1')`), false)
  assert.equal(bad("const A = fileURLToPath(new URL('../x/', import.meta.url))"), false)
})
