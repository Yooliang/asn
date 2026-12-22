import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.join(here, '..', '..', '..')
const SCAN = ['app/test', 'site_demo', 'ci', 'build']
const BAD = [
  /import\(\s*`\$\{(?!\s*pathToFileURL\()/,
  /import\(\s*path\./,
  /import\(\s*(?:file|filePath|abs|absPath|dest|out)\s*[),]/,
]

const walk = dir => fs.readdirSync(dir, { withFileTypes: true }).flatMap(e => {
  const p = path.join(dir, e.name)
  if (e.isDirectory()) return e.name === 'node_modules' || e.name === 'dist' || e.name === '.git' ? [] : walk(p)
  return /\.(mjs|js)$/.test(e.name) ? [p] : []
})

test('#5853 動態 import 絕對路徑要先轉成 file 網址：Windows 的 C:\\ 路徑直接 import 會丟 ERR_UNSUPPORTED_ESM_URL_SCHEME', () => {
  const hits = []
  for (const dir of SCAN) {
    for (const f of walk(path.join(root, dir))) {
      if (f === fileURLToPath(import.meta.url)) continue
      fs.readFileSync(f, 'utf8').split('\n').forEach((line, i) => {
        if (BAD.some(re => re.test(line))) hits.push(`${path.relative(root, f)}:${i + 1}  ${line.trim().slice(0, 100)}`)
      })
    }
  }
  assert.deepEqual(hits, [], '改成 import(pathToFileURL(絕對路徑).href)；要加查詢字串就接在 .href 後面')
})

test('#5853 守門測試真的抓得到：舊寫法的樣子會被認出，改過的寫法不會', () => {
  const old = "await import(`${path.join(dist, 'screens.js')}?t=${Date.now()}`)"
  const fixed = "await import(`${pathToFileURL(path.join(dist, 'screens.js')).href}?t=${Date.now()}`)"
  assert.ok(BAD.some(re => re.test(old)))
  assert.ok(!BAD.some(re => re.test(fixed)))
  assert.ok(BAD.some(re => re.test('await import(path.join(a, b))')))
  assert.ok(!BAD.some(re => re.test("await import('./x.mjs')")))
})
