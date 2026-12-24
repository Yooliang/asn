import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { scopeOf, edgeScopeOf } from '../../../ci/scope.mjs'
import { repoRoot } from '../../../build/lib/root.mjs'
import { listFiles } from '../../../build/lib/scan-files.mjs'
import { LIFF_VENDOR_FILE, VENDOR_FILES } from '../../../build/lib/vendor-files.mjs'
import { RELAY_URL } from '../../../shared/backend-config.mjs'
import { buildLiff, LIFF_BASE_TAG, LIFF_ENTRIES, LIFF_ID_RE, LIFF_PAGE, liffConfigSource, moduleGraph, pageAssets, preparePage } from '../../../site_liff/build.mjs'
import { hostingHeaders, readHosting } from '../../../site_webapp/serve.mjs'

const made = []
const tmp = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'site-liff-test-'))
  made.push(dir)
  return dir
}
test.after(() => { for (const dir of made) fs.rmSync(dir, { recursive: true, force: true }) })

const read = rel => fs.readFileSync(path.join(repoRoot, rel), 'utf8').replace(/\r\n/g, '\n')
const hosting = () => readHosting(path.join(repoRoot, 'site_liff', 'firebase.json'))
const policy = () => {
  const value = hostingHeaders(hosting()).find(h => h.key === 'Content-Security-Policy')?.value ?? ''
  return Object.fromEntries(value.split(';').map(d => d.trim()).filter(Boolean).map(d => { const [name, ...src] = d.split(/\s+/); return [name, src] }))
}
const write = (dir, rel, text) => {
  fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true })
  fs.writeFileSync(path.join(dir, rel), text)
}

test('#4409 LINE 入口安全政策：script-src 只有自己，connect-src 只有後台主機加 LINE 的 API 與 SDK 的多語系字', () => {
  const p = policy()
  const host = new URL(RELAY_URL).host
  assert.deepEqual(p['default-src'], ["'self'"])
  assert.deepEqual(p['script-src'], ["'self'"])
  assert.deepEqual(p['connect-src'], [`https://${host}`, `wss://${host}`, 'https://api.line.me', 'https://liffsdk.line-scdn.net'])
  assert.deepEqual(p['img-src'], ["'self'", 'data:', 'blob:', `https://${host}`])
  assert.deepEqual(p['style-src'], ["'self'", "'unsafe-inline'"])
  assert.deepEqual(p['media-src'], ["'self'", 'blob:'])
  assert.deepEqual(p['frame-ancestors'], ["'none'"])
  assert.deepEqual(p['object-src'], ["'none'"])
  assert.deepEqual(p['base-uri'], ["'self'"])
  assert.deepEqual(p['form-action'], ["'none'"])
  assert.ok(!JSON.stringify(p).includes('unsafe-eval'))
  assert.ok(!Object.values(p).flat().some(v => v === '*' || /^https?:$/.test(v) || v.includes('*')))
  assert.equal(hosting().site, 'asn-liff')
  assert.equal(hosting().public, 'dist')
  assert.equal(read('site_liff/.gitignore').trim(), 'dist/')
})

test('#4409 入口模組收集：沿著相對路徑引入（含多行、只執行的引入、轉出），找不到就停', () => {
  const ui = tmp()
  write(ui, 'lib/a/entry.mjs', "import {\n  x,\n  y\n} from './b.mjs'\nimport '../side.mjs'\nexport { z } from '../c/z.mjs'\nimport vue from 'vue'\nconst s = './not-an-import.mjs'\n")
  write(ui, 'lib/a/b.mjs', "import { z } from '../c/z.mjs'\nexport const x = 1\n")
  write(ui, 'lib/side.mjs', '')
  write(ui, 'lib/c/z.mjs', 'export const z = 1\n')
  write(ui, 'lib/c/unused.mjs', '')
  assert.deepEqual(moduleGraph(ui, ['lib/a/entry.mjs']), ['lib/a/b.mjs', 'lib/a/entry.mjs', 'lib/c/z.mjs', 'lib/side.mjs'])
  write(ui, 'lib/a/b.mjs', "import { gone } from './gone.mjs'\n")
  assert.throws(() => moduleGraph(ui, ['lib/a/entry.mjs']), /lib\/a\/gone\.mjs/)
})

test('#4409 LINE 入口輸出：入口頁、入口找得到的模組、頁面用到的樣式與圖、預先編譯的樣板、不含編譯器的 Vue、LINE SDK 與設定檔；沒有測試、冒煙與假主機', async () => {
  const out = path.join(tmp(), 'dist')
  await buildLiff({ out, prep: false, liffId: '1234567890-AbCdEfGh', log: () => {} })
  const files = listFiles(out).map(f => path.relative(out, f).split(path.sep).join('/')).sort()
  const ui = path.join(repoRoot, 'app', 'ui')
  const modules = moduleGraph(ui)
  for (const entry of LIFF_ENTRIES) assert.ok(modules.includes(entry), entry)
  for (const m of ['lib/liff/liff-entry.mjs', 'lib/liff/liff-host.mjs', 'lib/liff/liff-login.mjs', 'lib/liff/liff-app.mjs', 'lib/liff/liff-route.mjs']) assert.ok(modules.includes(m), m)
  assert.deepEqual(files, [...modules, ...pageAssets(ui), LIFF_PAGE, 'lib/web/bundle/liff.js', 'lib/web/web-templates.js', 'vendor/vue.global.prod.js', `vendor/${LIFF_VENDOR_FILE}`, 'vendor/web-config.mjs', 'vendor/liff-config.mjs'].sort())
  assert.deepEqual(files.filter(f => f.endsWith('.html')), [LIFF_PAGE])
  assert.ok(!files.some(f => /(^|\/)(test|catalog)\/|smoke|fake|page-shim/i.test(f)))
  assert.ok(!files.some(f => f.startsWith('pages/') && !f.startsWith('pages/liff/')))
  for (const f of modules) assert.equal(fs.readFileSync(path.join(out, f), 'utf8'), read(`app/ui/${f}`), `${f} 原樣複製`)
  assert.match(fs.readFileSync(path.join(out, 'vendor', 'web-config.mjs'), 'utf8'), new RegExp(`RELAY_URL = "${RELAY_URL.replace(/[.]/g, '\\.')}"`))
  assert.equal(fs.readFileSync(path.join(out, 'vendor', 'liff-config.mjs'), 'utf8'), 'export const LIFF_ID = "1234567890-AbCdEfGh"\n')
  const vue = fs.readFileSync(path.join(out, 'vendor', 'vue.global.prod.js'), 'utf8')
  assert.ok(!/compileToFunction|new Function\(/.test(vue), 'Vue 不含樣板編譯器')
  const page = fs.readFileSync(path.join(out, LIFF_PAGE), 'utf8')
  assert.match(page, /<head>\n<base href="\/pages\/liff\/">/)
  assert.match(page, /vue\.global\.prod\.js"><\/script>\n<script src="\.\.\/\.\.\/lib\/web\/web-templates\.js"><\/script>/)
  assert.ok(page.includes('<script type="module" src="../../lib/web/bundle/liff.js"></script>') && !page.includes('src="liff.js"'), '頁面載合起來的那一檔（#7569）')
  const bundled = fs.readFileSync(path.join(out, 'lib/web/bundle/liff.js'), 'utf8')
  assert.deepEqual([...bundled.matchAll(/\bfrom"(\.{1,2}\/[^"]+)"/g)].map(m => m[1]).filter(f => !f.startsWith('../../../vendor/')), [], '除了第三方檔和設定檔，打開時不再另外載程式檔（#7569）')
  const templates = fs.readFileSync(path.join(out, 'lib/web/web-templates.js'), 'utf8')
  for (const name of ['liff-app.mjs', 'invite-preview.mjs']) {
    const tpl = /template: `([\s\S]*?)`,\n}/.exec(read(`app/ui/lib/${name === 'liff-app.mjs' ? 'liff' : 'rooms'}/${name}`))[1]
    assert.ok(templates.includes(JSON.stringify(tpl)), `${name} 的樣板有預先編譯`)
  }
})

test('#4409 LINE 入口設定：LIFF ID 格式不對就寫空的（頁面會顯示無法使用），格式和邀請連結用的同一個', async () => {
  assert.equal(liffConfigSource(''), 'export const LIFF_ID = ""\n')
  assert.equal(liffConfigSource('x"; alert(1); "'), 'export const LIFF_ID = ""\n')
  const { LIFF_ID_RE: ui } = await import('../../ui/lib/rooms/groups.mjs')
  assert.equal(String(LIFF_ID_RE), String(ui))
})

test('#4409 LINE 入口頁：/i/…、/c/… 與根網址都改寫到入口頁，頁內的相對網址用 base 固定在入口頁資料夾', () => {
  assert.deepEqual(hosting().rewrites, [{ source: '**', destination: '/pages/liff/liff.html' }])
  assert.equal(LIFF_BASE_TAG, '<base href="/pages/liff/">')
  assert.throws(() => preparePage('<html><head></head><body></body></html>'), /Vue/)
})

test('#4409 頁面用到的樣式與圖：沿著 link、img 與樣式裡的 url() 收，找不到就停', () => {
  const ui = tmp()
  write(ui, 'pages/x/x.html', '<head><link rel="stylesheet" href="../../a/a.css"><img src="../../img/l.svg" alt=""></head>')
  write(ui, 'a/a.css', '.x{background:url("../img/b.png?v=1")}.y{background:url(data:image/png;base64,AA)}')
  write(ui, 'img/l.svg', '')
  write(ui, 'img/b.png', '')
  assert.deepEqual(pageAssets(ui, 'pages/x/x.html'), ['a/a.css', 'img/b.png', 'img/l.svg'])
  write(ui, 'a/a.css', '.x{background:url(../img/gone.png)}')
  assert.throws(() => pageAssets(ui, 'pages/x/x.html'), /img\/gone\.png/)
})

test('#4409 LINE SDK 打包：只引入初始化、是否在 LINE 裡、登入、登入狀態、取 ID token 幾個模組，版號寫死，第三方清單有列', () => {
  assert.ok(VENDOR_FILES.includes(LIFF_VENDOR_FILE))
  const entry = read('build/liff-entry.mjs')
  assert.deepEqual([...entry.matchAll(/from '([^']+)'/g)].map(m => m[1]), ['@line/liff/core', '@line/liff/is-in-client', '@line/liff/is-logged-in', '@line/liff/login', '@line/liff/get-id-token', '@line/liff/get-decoded-id-token'])
  assert.equal(JSON.parse(read('app/package.json')).dependencies['@line/liff'], '2.32.0')
  assert.match(read('release/prep.mjs'), /bundle\(path\.join\(root, '\.\.\/build', 'liff-entry\.mjs'\), LIFF_VENDOR_FILE\)/)
  assert.match(read('THIRD_PARTY_NOTICES.md'), /@line\/liff` 2\.32\.0/)
})

test('#6882 LINE SDK 打包：除了核心，每個引入的零件都要掛上，也只掛引入的', () => {
  const entry = read('build/liff-entry.mjs')
  const parts = [...entry.matchAll(/^import (\w+) from '@line\/liff\/(?!core')[^']+'$/gm)].map(m => m[1])
  assert.ok(parts.length > 0, '讀不到引入的零件')
  assert.deepEqual([...entry.matchAll(/^liff\.use\(new (\w+)\(\)\)$/gm)].map(m => m[1]).sort(), parts.sort())
})

test('#4409 site_liff/ 不觸發畫面比對與後端測試', () => {
  assert.deepEqual(scopeOf(['site_liff/build.mjs', 'site_liff/firebase.json']).hits, [])
  assert.equal(edgeScopeOf(['site_liff/README.md']).edge, false)
})
