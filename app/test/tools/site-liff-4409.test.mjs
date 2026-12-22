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
import { buildLiff, LIFF_ENTRIES, moduleGraph } from '../../../site_liff/build.mjs'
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

test('#4409 LINE 入口輸出：只有入口模組找得到的檔、LINE SDK 與設定檔；沒有頁面、測試、冒煙與假主機', async () => {
  const out = path.join(tmp(), 'dist')
  await buildLiff({ out, prep: false, log: () => {} })
  const files = listFiles(out).map(f => path.relative(out, f).split(path.sep).join('/')).sort()
  const modules = moduleGraph(path.join(repoRoot, 'app', 'ui'))
  for (const entry of LIFF_ENTRIES) assert.ok(modules.includes(entry), entry)
  assert.deepEqual(files, [...modules, `vendor/${LIFF_VENDOR_FILE}`, 'vendor/web-config.mjs'].sort())
  assert.ok(!files.some(f => f.endsWith('.html')), '這一片還沒有入口頁')
  assert.ok(!files.some(f => /(^|\/)(test|catalog|pages)\/|smoke|fake|page-shim/i.test(f)))
  for (const f of modules) assert.equal(fs.readFileSync(path.join(out, f), 'utf8'), read(`app/ui/${f}`), `${f} 原樣複製`)
  assert.match(fs.readFileSync(path.join(out, 'vendor', 'web-config.mjs'), 'utf8'), new RegExp(`RELAY_URL = "${RELAY_URL.replace(/[.]/g, '\\.')}"`))
})

test('#4409 LINE SDK 打包：只引入初始化、是否在 LINE 裡、登入、登入狀態、取 ID token 幾個模組，版號寫死，第三方清單有列', () => {
  assert.ok(VENDOR_FILES.includes(LIFF_VENDOR_FILE))
  const entry = read('build/liff-entry.mjs')
  assert.deepEqual([...entry.matchAll(/from '([^']+)'/g)].map(m => m[1]), ['@line/liff/core', '@line/liff/is-in-client', '@line/liff/is-logged-in', '@line/liff/login', '@line/liff/get-id-token', '@line/liff/get-decoded-id-token'])
  assert.equal(JSON.parse(read('app/package.json')).dependencies['@line/liff'], '2.32.0')
  assert.match(read('release/prep.mjs'), /bundle\(path\.join\(root, '\.\.\/build', 'liff-entry\.mjs'\), LIFF_VENDOR_FILE\)/)
  assert.match(read('THIRD_PARTY_NOTICES.md'), /@line\/liff` 2\.32\.0/)
})

test('#4409 site_liff/ 不觸發畫面比對與後端測試', () => {
  assert.deepEqual(scopeOf(['site_liff/build.mjs', 'site_liff/firebase.json']).hits, [])
  assert.equal(edgeScopeOf(['site_liff/README.md']).edge, false)
})
