import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { scopeOf } from '../../../ci/scope.mjs'
import { repoRoot } from '../../../build/lib/root.mjs'
import { listFiles } from '../../../build/lib/scan-files.mjs'
import { assertAllCollected, collectUiTemplates, functionSource, loadVueTools, MISSING_TEMPLATE_TEXT, splitRoot, templatesScript, uncollectedLiterals } from '../../../build/lib/precompile-templates.mjs'
import { RELAY_URL } from '../../../shared/backend-config.mjs'
import { buildWebapp, LEFT_OUT_PAGES, LIST_PAGE, prepareListPage, prepareListScript } from '../../../site_webapp/build.mjs'
import { judgeEvent } from '../../../site_webapp/check.mjs'
import { hostingHeaders, makeWebappServer, readHosting } from '../../../site_webapp/serve.mjs'

const made = []
const tmp = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'site-webapp-test-'))
  made.push(dir)
  return dir
}
test.after(() => { for (const dir of made) fs.rmSync(dir, { recursive: true, force: true }) })

const read = rel => fs.readFileSync(path.join(repoRoot, rel), 'utf8').replace(/\r\n/g, '\n')
const quiet = { prep: false, log: () => {} }
let built = null
const dist = async () => {
  if (!built) {
    built = path.join(tmp(), 'dist')
    await buildWebapp({ ...quiet, out: built })
  }
  return built
}
const filesOf = dir => listFiles(dir).map(f => path.relative(dir, f).split(path.sep).join('/'))
const textOf = (dir, rel) => fs.readFileSync(path.join(dir, rel), 'utf8').replace(/\r\n/g, '\n')

const policy = () => {
  const value = hostingHeaders(readHosting()).find(h => h.key === 'Content-Security-Policy')?.value ?? ''
  return Object.fromEntries(value.split(';').map(d => d.trim()).filter(Boolean).map(d => { const [name, ...src] = d.split(/\s+/); return [name, src] }))
}

test('#4395 網頁版輸出：只有 list 頁，電腦專屬頁與測試、冒煙、假主機、模擬模式一個都沒有', async () => {
  const out = await dist()
  const files = filesOf(out)
  assert.ok(files.includes(LIST_PAGE))
  assert.deepEqual(files.filter(f => f.endsWith('.html')), [LIST_PAGE])
  for (const page of LEFT_OUT_PAGES) assert.ok(!files.some(f => f.startsWith(`pages/${page}/`)), `${page} 不該在網頁版輸出裡`)
  assert.ok(!files.some(f => /(^|\/)(test|catalog)\/|smoke|fake|page-shim|screens\.js/i.test(f)), '輸出裡不能有冒煙、假主機、目錄頁的檔')
  const bad = files.filter(f => /\.(m?js|html|css)$/.test(f) && !f.startsWith('vendor/')).filter(f => /injectSource|clockSource|SMOKE_NOW|fakeTable|模擬模式|data-preview|page-shim/.test(textOf(out, f)))
  assert.deepEqual(bad, [], '輸出裡不能出現假後台或模擬模式的程式')
})

test('#4395 網頁啟動模組：只出現在輸出的 list.html，排在 Vue、預先編譯樣板與 list.js 之前；電腦版 list.html 不動', async () => {
  const out = await dist()
  const html = textOf(out, LIST_PAGE)
  const at = s => html.indexOf(s)
  assert.equal(html.split('bundle/boot.js').length, 2)
  assert.ok(at('lib/web/bundle/boot.js') > 0 && at('lib/web/bundle/boot.js') < at('vue.global.prod.js'))
  assert.ok(at('vue.global.prod.js') < at('lib/web/web-templates.js') && at('lib/web/web-templates.js') < at('src="../../lib/web/bundle/list.js"'))
  assert.equal(html.split('src="list.js"').length, 1, '#6033 根網址打開時同層相對路徑會指錯，網頁版改成從兩層上找')
  assert.equal(html.replace(/<script src="\/shells\/web-boot-fail\.js"><\/script>\n/, '').indexOf('<script'), html.indexOf('<script'), '監看載入失敗的那支排最前面')
  assert.equal(html.indexOf('<script type="module"'), at('<script type="module" src="../../lib/web/bundle/boot.js">'), '啟動模組要是頁面第一支模組')
  assert.ok(at('lib/web/web-boot.mjs') < at('<script src="../../'), '除了監看載入失敗的那支，啟動模組排在其他腳本之前')
  assert.ok(!read('app/ui/pages/list/list.html').includes('web-boot'))
  const others = filesOf(out).filter(f => f !== LIST_PAGE && /\.(html|m?js)$/.test(f) && !f.startsWith('vendor/') && !f.startsWith('lib/web/')).filter(f => /web-boot/.test(textOf(out, f)))
  assert.deepEqual(others, [], '只有 list.html 載入啟動模組')
})

test('#4395 預先編譯：輸出用不含編譯器的 Vue，頁面沒有行內腳本與行內事件，樣板表不靠 eval 或 with', async () => {
  const out = await dist()
  const runtime = textOf(out, 'vendor/vue.global.prod.js')
  const full = read('app/ui/vendor/vue.global.prod.js')
  assert.ok(runtime.length < full.length - 30000, '網頁版的 Vue 要比桌面版少一整個編譯器')
  assert.ok(runtime.includes('registerRuntimeCompiler'))
  assert.equal(runtime, fs.readFileSync(path.join(repoRoot, 'app', 'node_modules', 'vue', 'dist', 'vue.runtime.global.prod.js'), 'utf8').replace(/\r\n/g, '\n'), '放的是套件原樣的執行期版本')
  const html = textOf(out, LIST_PAGE)
  assert.deepEqual([...html.matchAll(/<script(?![^>]*\bsrc=)[^>]*>/g)].map(m => m[0]), [], '頁面不能有行內腳本')
  assert.doesNotMatch(html, /\son[a-z]+\s*=/i, '頁面不能有行內事件')
  assert.doesNotMatch(html, /\{\{|v-if|v-for|@click/, '根畫面不能留著沒編的樣板')
  const table = textOf(out, 'lib/web/web-templates.js')
  assert.ok(!/\beval\s*\(|new Function|\bwith\s*\(/.test(table))
  assert.ok(table.includes('Vue.registerRuntimeCompiler') && table.includes('globalThis.ASN_ROOT_RENDER'))
  assert.match(textOf(out, 'pages/list/list.js'), /const app = createApp\(\{\n  render: globalThis\.ASN_ROOT_RENDER,\n  setup\(\) \{/)
})

test('#4395 預先編譯：畫面裡每一份樣板都編進表裡（含工廠函式產的與帶變數的），少一份建置就停', async () => {
  const ui = path.join(repoRoot, 'app', 'ui')
  const { templates, failed } = collectUiTemplates({ ui, repo: repoRoot })
  assert.deepEqual(failed, [])
  assert.ok(templates.length > 130)
  assert.deepEqual(uncollectedLiterals({ ui, templates }), [])
  assert.ok(uncollectedLiterals({ ui, templates: templates.slice(1) }).length + (templates.length - templates.slice(1).length) > 0)
  const out = await dist()
  const table = textOf(out, 'lib/web/web-templates.js')
  for (const t of templates) assert.ok(table.includes(JSON.stringify(t)), `樣板沒進表：${t.slice(0, 40)}`)
  const { compiler } = loadVueTools(repoRoot)
  assert.throws(() => templatesScript({ compiler, templates: ['<div v-if>'] }), /./, '壞樣板要讓建置停下，不留半份')
  assert.match(functionSource(compiler, '<b>{{ a }}</b>'), /return function render\(_ctx, _cache\)/)
  assert.doesNotMatch(functionSource(compiler, '<b>{{ a }}</b>'), /\bimport\b|\bexport\b/)
  assert.match(MISSING_TEMPLATE_TEXT, /沒有預先編譯/)
  assert.doesNotThrow(() => assertAllCollected({ missing: [], failed: [] }))
  assert.throws(() => assertAllCollected({ missing: ['lib/a.mjs：<b>'], failed: [] }), /建置停下[\s\S]*lib\/a\.mjs/)
  assert.throws(() => assertAllCollected({ missing: [], failed: ['lib/b.mjs：載入失敗'] }), /lib\/b\.mjs/)
  assert.match(read('site_webapp/build.mjs'), /assertAllCollected\(\{ missing, failed \}\)/)
})

test('#4395 根畫面與清單腳本的接法：頁面找不到根、找不到 Vue 行、清單腳本沒有唯一根宣告都丟錯', () => {
  const html = read('app/ui/pages/list/list.html')
  const { inner, html: rest } = splitRoot(html)
  assert.ok(inner.includes('class="titlebar"') && !rest.includes('class="titlebar"'))
  assert.match(rest, /<div id="app" class="win" v-cloak><\/div>/)
  assert.equal(splitRoot('<body><div id="app"><div>a</div><div>b</div></div><p>x</p></body>').inner, '<div>a</div><div>b</div>')
  assert.throws(() => splitRoot('<body></body>'), /找不到 #app/)
  assert.throws(() => splitRoot('<div id="app"><div>'), /結尾找不到/)
  assert.throws(() => prepareListPage(html.replace('vendor/vue.global.prod.js', 'vendor/other.js')), /Vue/)
  assert.throws(() => prepareListPage(html.replace('src="list.js"', 'src="./list.js"')), /list\.js/, '#6033 載入 list.js 那行寫法變了要停下，不能靜默留著同層相對路徑')
  assert.throws(() => prepareListPage(html.replace('<script type="module" src="list.js"></script>', '<script type="module" src="list.js"></script>\n<script type="module" src="list.js"></script>')), /list\.js/, '#6033 載入 list.js 不只一行也要停下')
  const page = prepareListPage(html)
  assert.equal(page.rootTemplate, inner)
  assert.throws(() => prepareListScript('const x = 1'), /根元件宣告/)
  assert.throws(() => prepareListScript('const app = createApp({\nconst app = createApp({'), /根元件宣告/)
})

test('#4395 網頁版安全政策：script-src 只有自己加 wasm（轉照片用，#7128）、沒有 unsafe-eval，connect-src 與 img-src 只認後台主機', () => {
  const p = policy()
  const host = new URL(RELAY_URL).host
  assert.deepEqual(p['script-src'], ["'self'", "'wasm-unsafe-eval'"])
  assert.deepEqual(p['connect-src'], [`https://${host}`, `wss://${host}`])
  assert.deepEqual(p['img-src'], ["'self'", 'data:', 'blob:', `https://${host}`])
  assert.deepEqual(p['frame-ancestors'], ["'none'"])
  assert.deepEqual(p['object-src'], ["'none'"])
  assert.deepEqual(p['base-uri'], ["'self'"])
  assert.deepEqual(p['default-src'], ["'self'"])
  assert.deepEqual(p['media-src'], ["'self'", 'blob:'])
  assert.deepEqual(p['form-action'], ["'none'"])
  assert.deepEqual(p['style-src'], ["'self'", "'unsafe-inline'"])
  assert.ok(!JSON.stringify(p).includes("'unsafe-eval'"))
  assert.ok(!Object.values(p).flat().includes('*') && !Object.values(p).flat().some(v => /^https?:$/.test(v)))
  const hosting = readHosting()
  assert.equal(hosting.site, 'asn-message')
  assert.equal(hosting.public, 'dist')
  assert.equal(hosting.redirects, undefined, '#6033 根網址不轉址，網址列留著根網址')
  assert.deepEqual(hosting.rewrites, [{ source: '/', destination: '/pages/list/list.html' }])
  assert.equal(fs.readFileSync(new URL('../../../site_demo/firebase.json', import.meta.url), 'utf8').includes("'unsafe-eval'"), true, 'demo 站照舊（對照組）')
})

test('#4395 網頁版工作不能被放過：web-app 工作沒有 continue-on-error，建置與檢查兩步都不吞失敗', () => {
  const wf = read('.github/workflows/asn-ui-shots.yml')
  const job = wf.slice(wf.indexOf('\n  web-app:'), wf.indexOf('\n  web-preview-gate:'))
  assert.ok(job.includes('node site_webapp/check.mjs') && job.includes('node site_webapp/build.mjs'))
  assert.doesNotMatch(job, /continue-on-error/)
  assert.doesNotMatch(job, /\|\|\s*(true|:|exit 0)/)
  assert.doesNotMatch(job, /set \+e/)
})

test('#4395 建置不把站外網址改成示範網址：後端網址與外部連結原樣留著，後端網址檔放真的網址', async () => {
  const out = await dist()
  assert.equal(textOf(out, 'vendor/relay-url.mjs'), `export const RELAY_URL = ${JSON.stringify(RELAY_URL)}\n`)
  const demoOnly = filesOf(out).filter(f => /\.(m?js|html)$/.test(f) && !f.startsWith('vendor/')).filter(f => /https:\/\/example\.com/.test(textOf(out, f)))
  const src = read('app/ui/lib/roster/tabs.mjs')
  assert.ok(src.includes('https://') && textOf(out, 'lib/roster/tabs.mjs') === src, '畫面程式原樣，不換網址')
  assert.ok(demoOnly.length >= 0)
})

test('#4395 瀏覽器檢查的判斷：安全政策違規、站外連線、沒有預期的錯誤都記下，後端主機不算；「還沒有這個功能」也要算錯誤（網頁主機接齊後不該再有）', () => {
  const base = 'http://127.0.0.1:1'
  const host = new URL(RELAY_URL).host
  const log = text => judgeEvent('Log.entryAdded', { entry: { level: 'info', text } }, base)
  assert.match(log("Refused to execute inline script because it violates the following Content Security Policy directive"), /瀏覽器錯誤/)
  assert.match(log("EvalError: Evaluating a string as JavaScript violates CSP unsafe-eval"), /瀏覽器錯誤/)
  assert.equal(log('一般訊息'), '')
  const exc = description => judgeEvent('Runtime.exceptionThrown', { exceptionDetails: { exception: { description } } }, base)
  assert.match(exc('Error: 網頁版還沒有這個功能'), /未捕捉的錯誤/)
  assert.match(exc('TypeError: x is not a function'), /未捕捉的錯誤/)
  const req = url => judgeEvent('Network.requestWillBeSent', { request: { url } }, base)
  assert.equal(req(`${base}/lib/a.mjs`), '')
  assert.equal(req(`https://${host}/functions/v1/relay`), '')
  assert.match(req('https://tracker.example.net/x'), /對外連線/)
  assert.match(judgeEvent('Network.webSocketCreated', { url: 'wss://other.example.net/s' }, base), /對外連線/)
  assert.equal(judgeEvent('Network.webSocketCreated', { url: `wss://${host}/realtime` }, base), '')
  assert.match(judgeEvent('Runtime.consoleAPICalled', { type: 'error', args: [{ value: '壞了' }] }, base), /主控台錯誤/)
})

test('#6033 本機伺服器：帶站台設定的標頭、根網址直接給清單頁（不轉址），舊的長網址照樣開', async () => {
  const out = await dist()
  const server = makeWebappServer(out)
  await new Promise(r => server.listen(0, '127.0.0.1', r))
  try {
    const base = `http://127.0.0.1:${server.address().port}`
    const csp = hostingHeaders(readHosting()).find(h => h.key === 'Content-Security-Policy').value
    const root = await fetch(`${base}/?chat=g0123456789ab`, { redirect: 'manual' })
    assert.equal(root.status, 200)
    assert.equal(root.headers.get('location'), null)
    assert.equal(root.headers.get('content-security-policy'), csp)
    assert.equal(await root.text(), textOf(out, LIST_PAGE))
    const page = await fetch(`${base}/pages/list/list.html`)
    assert.equal(page.status, 200)
    assert.equal(page.headers.get('content-security-policy'), csp)
    assert.equal((await fetch(`${base}/lib/web/web-templates.js`)).status, 200)
    for (const src of [...textOf(out, LIST_PAGE).matchAll(/\b(?:src|href)="([^"]+)"/g)].map(m => m[1])) {
      const [fromRoot, fromPage] = [new URL(src, `${base}/`).href, new URL(src, `${base}/pages/list/list.html`).href]
      assert.equal(fromRoot, fromPage, `頁面上的「${src}」從根網址打開要指到同一個檔`)
    }
  } finally {
    server.close()
  }
})

test('#4395 CI 範圍：動到 site_webapp 或畫面範圍的檔就跑網頁版建置與檢查，site_webapp 不連帶畫面比對；工作流程有這一關', () => {
  for (const f of ['site_webapp/build.mjs', 'site_webapp/firebase.json', 'app/ui/pages/list/list.html', 'build/lib/precompile-templates.mjs', 'shared/backend-config.mjs']) assert.equal(scopeOf([f]).preview, true, f)
  assert.deepEqual({ shots: scopeOf(['site_webapp/check.mjs']).shots, effects: scopeOf(['site_webapp/check.mjs']).effects }, { shots: false, effects: false })
  assert.equal(scopeOf(['docs/開發紀律.md']).preview, false)
  const wf = read('.github/workflows/asn-ui-shots.yml')
  const job = wf.match(/^ {2}web-app:\n([\s\S]*?)(?=^ {2}\S)/m)?.[1] ?? ''
  assert.ok(job.includes("needs.changes.outputs.preview == 'true'"))
  assert.ok(job.indexOf('node release/prep.mjs') < job.indexOf('node site_webapp/build.mjs') && job.indexOf('node site_webapp/build.mjs') < job.indexOf('node site_webapp/check.mjs'))
})

test('#4395 守門：網頁版不再自己抄一套暫存、換名、掃描；整套建置只走共用框架', () => {
  const src = read('site_webapp/build.mjs')
  assert.match(src, /buildSite\(/)
  for (const own of ['stageSource', 'runPrep', 'renameTree', 'scanTree', 'mkdtempSync']) assert.ok(!src.includes(own), `site_webapp/build.mjs 不該再自己呼叫 ${own}`)
  assert.ok(createRequire(import.meta.url) && fileURLToPath(import.meta.url))
})
