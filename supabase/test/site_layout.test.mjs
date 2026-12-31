import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { NAV, BRAND, PAGES, applyLayout, renderHeader, renderHead, markers } from '../../site_official/make-layout.mjs'
import { UPDATE_BASE, INSTALLER_HREF_RE, installerUrl, patchDownloadLink } from '../../release/release-lib.mjs'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '../..')
const pub = p => path.join(root, 'site_official/public', p)
const read = p => fs.readFileSync(path.join(root, p), 'utf8').replace(/\r\n/g, '\n')
const section = (html, name) => {
  const { start, end } = markers(name)
  const a = html.indexOf(start), b = html.indexOf(end)
  assert.ok(a >= 0 && b > a, `找不到 layout:${name} 區段`)
  return html.slice(a + start.length, b)
}
const files = Object.keys(PAGES)
const pageHtml = f => read(`site_official/public/${f}`)

const externalRefs = html => [...html.matchAll(/<([a-z][a-z0-9]*)\b[^>]*?\s(src|href)="(https?:\/\/[^"]*)"/gi)]
  .map(m => ({ tag: m[1].toLowerCase(), attr: m[2].toLowerCase(), url: m[3] }))
const isInstallerLink = r => r.tag === 'a' && r.attr === 'href' && r.url.startsWith(UPDATE_BASE)
  && new RegExp(INSTALLER_HREF_RE.source).test(`href="${r.url}"`)
const isLinuxLink = r => r.tag === 'a' && r.attr === 'href' && r.url.startsWith(UPDATE_BASE) && /\/ASN_\d+\.\d+\.\d+_amd64\.(?:AppImage|deb)$/.test(r.url)
const PLAY_URL = 'https://play.google.com/store/apps/details?id=tw.yooliang.asn'
const PLAY_ONLINE_URL = 'https://demo.myasn.app/'
const WEB_URL = 'https://web.myasn.app/'
const isPlayLink = r => r.tag === 'a' && r.attr === 'href' && (r.url === PLAY_URL || r.url === PLAY_ONLINE_URL || r.url === WEB_URL)
const disallowedExternal = html => externalRefs(html).filter(r => !isInstallerLink(r) && !isLinuxLink(r) && !isPlayLink(r))

test('各頁的共用區段與 make-layout.mjs 產生的一致（改了選單要重跑 node site_official/make-layout.mjs）', () => {
  for (const f of files) {
    const html = pageHtml(f)
    assert.equal(applyLayout(html, PAGES[f]), html, `${f} 與共用版面不一致`)
  }
})

test('選單固定順序、每頁一樣：只差目前頁的 aria-current', () => {
  assert.deepEqual(NAV.map(n => n.label), ['首頁', '功能', '畫面', '下載', '藍圖', '版本更新', '隱私權政策', '服務條款'])
  const strip = h => h.replace(/ aria-current="page"/g, '')
  const headers = files.filter(f => PAGES[f].parts.includes('header')).map(f => strip(section(pageHtml(f), 'header')))
  assert.ok(headers.length >= 4)
  for (const h of headers) assert.equal(h, headers[0])
  assert.equal(strip(renderHeader(null)), strip(renderHeader('home')))
})

test('站內錨點用完整連結（/#features），任何頁都不用只有 # 的選單連結', () => {
  for (const f of files.filter(f => PAGES[f].parts.includes('header'))) {
    const nav = /<nav[\s\S]*?<\/nav>/.exec(section(pageHtml(f), 'header'))[0]
    for (const m of nav.matchAll(/href="([^"]*)"/g)) assert.ok(m[1].startsWith('/'), `${f} 選單連結 ${m[1]} 不是完整站內連結`)
  }
  // 首頁錨點對應的 id 真的存在
  const home = pageHtml('index.html')
  for (const n of NAV.filter(n => n.href.startsWith('/#'))) assert.ok(home.includes(`id="${n.href.slice(2)}"`), `首頁缺 #${n.href.slice(2)}`)
})

test('目前頁高亮：恰好一個 aria-current="page"，且指到自己（沒有對應項目的頁面不高亮）', () => {
  const expectHref = { home: '/', roadmap: '/roadmap', log: '/log', privacy: '/privacy', terms: '/terms' }
  for (const f of files.filter(f => PAGES[f].parts.includes('header'))) {
    const nav = /<nav[\s\S]*?<\/nav>/.exec(section(pageHtml(f), 'header'))[0]
    const cur = [...nav.matchAll(/<a href="([^"]*)" aria-current="page">/g)].map(m => m[1])
    const c = PAGES[f].current
    if (c) assert.deepEqual(cur, [expectHref[c]], f)
    else assert.deepEqual(cur, [], f)
  }
  assert.ok(files.includes('index.html') && files.includes('privacy.html') && files.includes('terms.html') && files.includes('roadmap.html') && files.includes('log.html'))
})

test('Logo 是圖檔（有 alt），來源是 App 的 ui/img/logo.svg，圖檔都在', () => {
  assert.match(renderHeader('home'), new RegExp(`<img class="brand-logo" src="${BRAND.logo}" alt="[^"]+"`))
  assert.ok(BRAND.alt.length > 0)
  for (const f of ['img/logo.svg', 'img/favicon-32.png', 'img/apple-touch-icon.png', 'favicon.ico']) assert.ok(fs.existsSync(pub(f)), `缺 ${f}`)
  assert.equal(fs.readFileSync(pub('img/logo.svg'), 'utf8').replace(/width="\d+" height="\d+"/, 'width="100%" height="100%"').replace(/\r\n/g, '\n'),
    read('app/ui/img/logo.svg'), 'logo.svg 要和 App 的 app/ui/img/logo.svg 一樣（除了預設尺寸）')
  const png = f => fs.readFileSync(pub(f))
  assert.equal(png('img/apple-touch-icon.png').readUInt32BE(16), 180)
  assert.equal(png('img/favicon-32.png').readUInt32BE(16), 32)
  assert.ok(!/brand-mark/.test(read('site_official/public/style.css')), '舊的 CSS 方塊 Logo 要拿掉')
})

test('每頁都有 favicon 與 apple-touch-icon 連結，連結指到存在的檔案', () => {
  assert.match(renderHead(), /rel="apple-touch-icon" href="\/img\/apple-touch-icon\.png"/)
  for (const f of files) {
    const head = section(pageHtml(f), 'head')
    assert.ok(head.includes('rel="icon"') && head.includes('rel="apple-touch-icon"'), f)
    for (const m of head.matchAll(/href="(\/[^"]+)"/g)) assert.ok(fs.existsSync(pub(m[1].slice(1))), `${f}: ${m[1]} 不存在`)
  }
})

test('符合網站的內容安全政策：套用共用版面的頁面沒有行內樣式、行內腳本、外部資源（/i/、藍圖與開發日誌有自己的外部腳本檔）', () => {
  for (const f of files) {
    const html = pageHtml(f)
    assert.ok(!/<style/i.test(html), `${f} 有行內 <style>`)
    assert.ok(!/\sstyle=/i.test(html), `${f} 有 style=`)
    assert.ok(!/\son[a-z]+=/i.test(html), `${f} 有行內事件`)
    assert.ok(!/<script(?![^>]*\ssrc=)/i.test(html), `${f} 有行內腳本`)
    assert.deepEqual(disallowedExternal(html), [], `${f} 有外部資源`)
  }
  for (const f of ['index.html', 'privacy.html', 'terms.html', 'skill/index.html']) assert.ok(!/<script/i.test(pageHtml(f)), `${f} 不該有腳本`)
})

test('外部資源檢查：發版腳本改寫後的首頁仍符合；外部腳本、樣式表、圖片與其他外部連結照樣擋', () => {
  const index = pageHtml('index.html')
  assert.ok((index.match(INSTALLER_HREF_RE) ?? []).length >= 1, '首頁要有下載按鈕的安裝檔連結（發版腳本靠它改版本）')
  const released = patchDownloadLink(index, installerUrl('9.9.9'))
  assert.notEqual(released, index)
  assert.ok(released.includes(installerUrl('9.9.9')))
  assert.deepEqual(disallowedExternal(released), [])
  for (const bad of [
    '<script src="https://cdn.example.com/a.js"></script>',
    '<link rel="stylesheet" href="https://fonts.example.com/a.css">',
    '<img src="https://img.example.com/a.png" alt="">',
    '<a href="https://other.example.com/update/ASN_0.1.1_x64-setup.exe">x</a>',
    `<a href="${UPDATE_BASE}other.zip">x</a>`,
  ]) assert.equal(disallowedExternal(bad).length, 1, bad)
})

test('頁尾連結各頁一致，用語不出現舊名詞', () => {
  const foot = files.filter(f => PAGES[f].parts.includes('footer')).map(f => section(pageHtml(f), 'footer'))
  assert.equal(foot.length, 3)
  for (const h of foot) assert.equal(h, foot[0])
  for (const f of files) assert.ok(!pageHtml(f).includes('收發室'), f)
  assert.ok(!read('site_official/make-layout.mjs').split('\n').some(l => l.includes('收發室') && !l.startsWith('//')))
})

test('首頁自帶頁首頁尾：用 home.css、不外連、站內連結與資源的目標都存在', () => {
  const html = pageHtml('index.html')
  const css = read('site_official/public/home.css')
  assert.match(html, /<link rel="stylesheet" href="\/home\.css">/)
  assert.doesNotMatch(html, /href="\/style\.css"/)
  assert.equal((html.match(/<header[\s>]/g) ?? []).length, 1, '首頁恰好一個 header')
  assert.equal((html.match(/<footer[\s>]/g) ?? []).length, 1, '首頁恰好一個 footer')
  const header = /<header[\s\S]*?<\/header>/.exec(html)?.[0] ?? ''
  const footer = /<footer[\s\S]*?<\/footer>/.exec(html)?.[0] ?? ''
  for (const [name, part] of [['頁首', header], ['頁尾', footer]]) {
    for (const p of ['/roadmap', '/log']) assert.ok(part.includes(`href="${p}"`), `首頁${name}缺 ${p}`)
  }
  for (const p of ['/privacy', '/terms']) assert.ok(footer.includes(`href="${p}"`), `首頁頁尾缺 ${p}`)
  assert.deepEqual(disallowedExternal(html), [])
  const cssRefs = [...css.matchAll(/url\(\s*(['"]?)([^)'"]*)\1\s*\)|@import\s+(?:url\(\s*)?(['"])([^'"]*)\3/g)].map(m => (m[2] ?? m[4]).trim())
  assert.ok(cssRefs.length >= 1)
  for (const r of cssRefs) assert.ok(/^\/(?!\/)/.test(r), `home.css 的 ${r} 不是站內路徑`)
  const ids = new Set([...html.matchAll(/\sid="([^"]+)"/g)].map(m => m[1]))
  const pageExists = p => p === '/' || fs.existsSync(pub(`${p.slice(1)}.html`)) || fs.existsSync(pub(`${p.slice(1)}/index.html`))
  const hrefs = [...html.matchAll(/<a\b[^>]*\shref="([^"]*)"/g)].map(m => m[1]).filter(h => h.startsWith('/') || h.startsWith('#'))
  assert.ok(hrefs.length >= 10)
  for (const h of hrefs) {
    const [p, frag] = h.split('#')
    if (p) assert.ok(pageExists(p), `首頁連結 ${h} 的頁面不存在`)
    if (frag && (!p || p === '/')) assert.ok(ids.has(frag), `首頁連結 ${h} 的錨點不存在`)
  }
  const files = [...html.matchAll(/\s(?:src|href)="(\/[^"#]+\.(?:webp|png|svg|ico|css|woff))"/g)].map(m => m[1])
    .concat([...css.matchAll(/url\(([^)]+)\)/g)].map(m => m[1]))
  assert.ok(files.length >= 10)
  for (const f of files) assert.ok(fs.existsSync(pub(f.slice(1))), `首頁用到的 ${f} 不存在`)
  assert.ok(html.includes(`href="${PLAY_ONLINE_URL}"`) && html.includes(`href="${PLAY_URL}"`))
})

test('藍圖與版本更新頁用首頁的新版面：自帶頁首頁尾、home.css 加 sub.css，選單名稱與首頁一致、只高亮自己', () => {
  const home = pageHtml('index.html')
  const navOf = html => /<nav aria-label="主選單">[\s\S]*?<\/nav>/.exec(html)[0]
  const labels = html => [...navOf(html).matchAll(/<a [^>]*href="([^"]*)"[^>]*>([^<]*)<\/a>/g)].map(m => m[2])
  for (const [f, current] of [['roadmap.html', '/roadmap'], ['log.html', '/log']]) {
    const html = pageHtml(f)
    assert.match(html, /<link rel="stylesheet" href="\/home\.css">\s*<link rel="stylesheet" href="\/sub\.css">/)
    assert.doesNotMatch(html, /href="\/style\.css"/)
    assert.equal((html.match(/<header[\s>]/g) ?? []).length, 1, f)
    assert.equal((html.match(/<footer[\s>]/g) ?? []).length, 1, f)
    assert.deepEqual(labels(html).map(l => l.trim()), ['功能', '藍圖', '版本更新', '線上試玩', '下載'], f)
    assert.deepEqual([...navOf(html).matchAll(/<a href="([^"]*)" aria-current="page">/g)].map(m => m[1]), [current], f)
    assert.ok(navOf(html).includes(`href="${PLAY_ONLINE_URL}"`), f)
    assert.ok(!pageHtml(f).includes('開發日誌'), f)
    const fnav = /<nav class="fnav">[\s\S]*?<\/nav>/.exec(html)[0]
    assert.equal(fnav.replace(/\s+/g, ''), /<nav class="fnav">[\s\S]*?<\/nav>/.exec(home)[0].replace(/\s+/g, '').replace('href="#features"', 'href="/#features"').replace('href="#download"', 'href="/#download"'), `${f} 頁尾選單要和首頁一樣`)
    for (const m of html.matchAll(/\s(?:src|href)="(\/[^"#]+\.(?:webp|png|svg|ico|css|mjs))"/g)) assert.ok(fs.existsSync(pub(m[1].slice(1))), `${f}: ${m[1]} 不存在`)
  }
  assert.ok(home.includes('<a href="/log">版本更新</a>') && !home.includes('開發日誌'))
  assert.ok(!home.includes('asnmessenger-app.web.app'), '首頁的線上試玩都指向 demo.myasn.app')
  assert.equal((home.match(/href="https:\/\/demo\.myasn\.app\/"/g) ?? []).length, 3)
})

test('套用函式：缺標記區段就報錯，不悄悄略過', () => {
  assert.throws(() => applyLayout('<html></html>', PAGES['index.html']))
})

test('所有子頁盤點：有自己 <header> 的頁面都在共用清單裡', () => {
  const walk = d => fs.readdirSync(d, { withFileTypes: true }).flatMap(e => e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)])
  for (const abs of walk(pub('')).filter(p => p.endsWith('.html'))) {
    const rel = path.relative(pub(''), abs).split(path.sep).join('/')
    if (['roadmap.html', 'log.html'].includes(rel)) {
      assert.deepEqual(PAGES[rel].parts, ['head'], `${rel} 只套共用的網站圖示`)
      continue
    }
    if (rel === 'index.html') {
      const html = fs.readFileSync(abs, 'utf8')
      assert.deepEqual(PAGES[rel].parts, ['head'], '首頁只套共用的網站圖示')
      assert.ok(/<header[\s>]/.test(html) && /<footer[\s>]/.test(html), '首頁要自帶頁首與頁尾')
      continue
    }
    if (/<header[\s>]/.test(fs.readFileSync(abs, 'utf8'))) assert.ok(PAGES[rel]?.parts.includes('header'), `${rel} 有自己的 <header>，請改用共用版面`)
  }
})

test('網址打錯時看到自己的中文頁：有回首頁和下載，不讓搜尋引擎收錄', () => {
  const html = pageHtml('404.html')
  const main = /<main[\s\S]*?<\/main>/.exec(html)[0]
  assert.match(main, /找不到這一頁/)
  for (const href of ['/', '/#download']) assert.ok(main.includes(`href="${href}"`), `要能走到 ${href}`)
  assert.match(html, /<meta name="robots" content="noindex">/)
  for (const m of html.matchAll(/(?:src|href)="([^"]*)"/g)) assert.ok(/^(?:\/|mailto:)/.test(m[1]), `${m[1]}：任何深度的網址都會看到這頁，不能用相對路徑`)
})

test('#4161 官網沒有 8 碼核准頁：/link/ 底下只剩公開設定，沒有別的規則把它接住，官網任何一頁都不叫核准', () => {
  assert.deepEqual(fs.readdirSync(pub('link')), ['config.mjs'])
  const { hosting } = JSON.parse(read('site_official/firebase.json'))
  const rules = [...(hosting.redirects ?? []), ...(hosting.rewrites ?? [])]
  for (const { source, regex } of rules) {
    if (regex) for (const at of ['/link', '/link/', '/link/index.html', '/link/config.mjs']) assert.doesNotMatch(at, new RegExp(regex.replaceAll('(?P<', '(?<')), `${regex} 會接住 ${at}`)
    else assert.match(source, /^\/(?!link(?![\w-]))[\w.-]+(?=\/|$)/, `${source} 會接住 /link/`)
  }
  const link = hosting.headers.filter(h => h.source.startsWith('/link'))
  assert.deepEqual(link.map(h => h.source), ['/link/config.mjs'])
  assert.equal(link[0].headers.find(x => x.key === 'Cache-Control').value, 'no-store', '已部署的雲端代理要讀到最新的公開設定')
  const pages = fs.readdirSync(pub(''), { recursive: true }).map(String).filter(f => /\.(html|mjs|js)$/.test(f))
  assert.ok(pages.length >= 8, `只掃到 ${pages.length} 個檔`)
  for (const f of pages) assert.doesNotMatch(fs.readFileSync(pub(f), 'utf8'), /device_code_(approve|peek)/, f)
})
