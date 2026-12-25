import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { buildWebapp, LIST_PAGE, splashFirst } from '../../../site_webapp/build.mjs'
import { useBundled } from '../../../build/lib/bundle-scripts.mjs'

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'asn-fast-open-'))
test.after(() => fs.rmSync(dir, { recursive: true, force: true }))
let made = null
const dist = () => (made ??= (async () => {
  const out = path.join(dir, 'dist')
  await buildWebapp({ prep: false, log: () => {}, out })
  return out
})())
const IMPORT_RE = /(?:\bimport|\bfrom)\s*["'](\.{1,2}\/[^"']+)["']/g
const loadedOnOpen = (root, html) => {
  const seen = new Set()
  const walk = rel => {
    if (seen.has(rel)) return
    seen.add(rel)
    for (const m of fs.readFileSync(path.join(root, rel), 'utf8').matchAll(IMPORT_RE)) walk(path.posix.normalize(path.posix.join(path.posix.dirname(rel), m[1])))
  }
  for (const m of html.matchAll(/<script type="module" src="([^"]+)"/g)) walk(path.posix.normalize(path.posix.join(path.posix.dirname(LIST_PAGE), m[1])))
  return [...seen]
}

test('#7569 打開網頁版只載幾個程式檔，不再一個一個追五百多個', async () => {
  const out = await dist()
  const files = loadedOnOpen(out, fs.readFileSync(path.join(out, LIST_PAGE), 'utf8'))
  assert.ok(files.includes('lib/web/bundle/boot.js') && files.includes('lib/web/bundle/list.js'))
  assert.ok(files.length <= 10, `一打開要載 ${files.length} 個程式檔：${files.slice(0, 12).join('、')}`)
  assert.deepEqual(files.filter(f => !/^(lib\/web\/bundle|vendor)\//.test(f)), [], '畫面的程式都要在合起來的檔裡，不能同一個模組載兩份')
})

test('#7569 要用才載的大頭貼風格照樣找得到檔', async () => {
  const out = await dist()
  const list = fs.readFileSync(path.join(out, 'lib/web/bundle/list.js'), 'utf8')
  const later = [...list.matchAll(/\bimport\("(\.{1,2}\/[^"]+)"\)/g)].map(m => path.posix.normalize(path.posix.join('lib/web/bundle', m[1])))
  assert.ok(later.length >= 7, '七種大頭貼風格都是要用才載')
  for (const f of later) assert.ok(fs.existsSync(path.join(out, f)), `${f} 不在站台裡`)
})

test('#7569 「啟動中」排在所有大檔前面，電腦寬度也看得到', async () => {
  const html = fs.readFileSync(path.join(await dist(), LIST_PAGE), 'utf8')
  assert.equal(html.split('id="splash"').length, 2)
  assert.ok(html.indexOf('id="splash"') < html.indexOf('vue.global.prod.js'), '排在 Vue 和畫面樣板前面，不用等它們載完')
  const style = /<style>(.*?)<\/style>/.exec(html)?.[1] ?? ''
  assert.match(style, /^#app\[v-cloak\]~#splash\{display:flex;/)
  assert.doesNotMatch(style, /@media|pointer/)
})

test('#7569 頁面改了樣子、接不上時建置要停，不能默默交出空白頁', () => {
  assert.throws(() => useBundled('<script src="a.js"></script>', [['b.js', 'c.js']]), /b\.js/)
  assert.throws(() => useBundled('<script src="a.js"></script><script src="a.js"></script>', [['a.js', 'c.js']]), /唯一/)
  assert.throws(() => splashFirst('<head></head><div id="app" class="win" v-cloak></div>'), /啟動中/)
})
