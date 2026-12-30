import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import vm from 'node:vm'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { loadRules, planPlatforms } from '../../../release/platform_plan.mjs'
import { buildPreview } from '../../../site_demo/build.mjs'
import { ADS_FILE, clearAds, clearAdsIn } from '../../../build/lib/clear-ads.mjs'
import { isVendorPath, listFiles, renameTree, scanTree } from '../../../build/lib/scan-files.mjs'
import { loadNameRules } from '../../../site_demo/lib/local-names.mjs'
import { GENERIC_FORBIDDEN, findForbidden, renameText } from '../../../build/lib/scan-names.mjs'
import { avatarStyleOf } from '../../ui/lib/avatar/avatar-styles.mjs'
import { LINKS_JS, pageShimSource } from '../../../site_demo/lib/page-shim.mjs'
import { previewPage } from '../../../site_demo/lib/pages.mjs'

const webDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'site_demo')
const quiet = () => {}
const tmp = t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'asn-web-names-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return dir
}
const put = (file, text) => {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, text)
  return file
}

// 通用規則會擋的樣本（每一類至少一個）
const GENERIC_HITS = [
  ['本機路徑', String.raw`C:\Users\someone\x`], ['本機路徑', 'D:/projects/x'], ['本機路徑', '/home/someone/work'], ['本機路徑', '/Users/Someone/x'],
  ['信箱', 'a@b.example'], ['信箱', 'a@mail.test.org'],
  ['內網位址', '192.168.9.9'], ['內網位址', '10.1.2.3'], ['內網位址', '172.20.0.5'], ['內網位址', '127.1.2.3'],
  ['站外網址', 'https://other.example.org/x'], ['站外網址', 'http://cdn.test.net/a.js'], ['站外網址', 'https://example.com.test.org/x'], ['站外網址', 'https://claude.com/preview-login'],
]
// 不算違規
const GENERIC_FINE = [
  'https://example.com', 'https://example.com/a?b=1', 'https://www.example.com/x', 'http://localhost:5050/', 'http://127.0.0.1:5050/x', 'http://www.w3.org/2000/svg',
  'me@example.com', 'me@example.org', 'D:/work', String.raw`D:\work\demo`, '/home/user/x', '/Users/demo/x', 'x@1.2.3', '10.0.22631',
  '//example.com/x', 'a:/b', "'https:' + '//' + host",
]

test('通用檢查：每一類都抓得到；預留網域與示範路徑不擋', () => {
  for (const [label, s] of GENERIC_HITS) assert.ok(findForbidden(s).some(h => h.label === label), `應該擋（${label}）：${s}`)
  for (const s of GENERIC_FINE) assert.deepEqual(findForbidden(s), [], `不該擋：${s}`)
  for (const { label, re } of GENERIC_FORBIDDEN) assert.ok(GENERIC_HITS.some(([l, s]) => l === label && re.test(s)), `${label} 的規則沒有樣本打得到：${re}`)
})

test('#7064 換掉站外網址不吃後面的全形標點：頭像署名的「），授權」與結尾「）」都還在', () => {
  assert.equal(renameText(avatarStyleOf('big-ears-neutral').credit), '改作自 The Visual Team 的「Face Generator」（https://example.com），授權 CC BY 4.0（https://example.com）')
  for (const mark of '（），。、；：！？「」『』【】《》〈〉') assert.equal(renameText(`https://cdn.test.net/a${mark}https://other.example.org/b`), `https://example.com${mark}https://example.com`, mark)
  assert.ok(findForbidden('（https://cdn.test.net/a）').some(h => h.label === '站外網址'))
})

test('站外網址換成 https://example.com，語法不動；換完不再被擋；預留網域不動', () => {
  assert.equal(renameText(`url: 'https://other.example.org/x?a=1#b'`), `url: 'https://example.com'`)
  assert.equal(renameText('<a href="http://cdn.test.net/a.js">x</a>'), '<a href="https://example.com">x</a>')
  assert.equal(renameText('`https://cdn.test.net/${repo}/a`'), '`https://example.com${repo}/a`', '遇到 ${ 就停：不吃進程式碼的結構')
  assert.equal(renameText('see (https://cdn.test.net/x).'), 'see (https://example.com).')
  for (const s of GENERIC_FINE.filter(x => /^https?:/.test(x))) assert.equal(renameText(s), s, `不該動：${s}`)
  for (const [label, s] of GENERIC_HITS.filter(([l]) => l === '站外網址')) assert.deepEqual(findForbidden(renameText(s)), [], `換完還有殘留（${label}）：${s}`)
  // 只換網址，不換路徑、信箱、內網位址：那些要人來看
  for (const [, s] of GENERIC_HITS.filter(([l]) => l !== '站外網址')) assert.notEqual(findForbidden(renameText(s)).length, 0, `應該仍然擋：${s}`)
})

test('本機換名表：沒有就只做通用檢查並印一行；有就換名、額外擋', async t => {
  const dir = tmp(t)
  const lines = []
  const none = await loadNameRules({ file: path.join(dir, 'names.local.mjs'), log: m => lines.push(m) })
  assert.deepEqual(lines, ['沒有本機換名表，只做通用檢查'])
  assert.deepEqual([none.local, none.renames, none.forbidden], [false, [], GENERIC_FORBIDDEN])

  const file = put(path.join(dir, 'with.local.mjs'), [
    'export const RENAMES = [[/qwx-sample/, \'demo-sample\']]',   // 故意不寫 g：載入時要補上
    'export const EXTRA_FORBIDDEN = [{ label: \'樣本名\', re: /qwx-sample/g }]',   // 故意寫 g：載入時要拿掉，不然逐行比對會漏
  ].join('\n'))
  const local = await loadNameRules({ file, log: m => lines.push(m) })
  assert.equal(local.local, true)
  assert.match(lines.at(-1), /有本機換名表：換名 1 條、額外檢查 1 條/)
  assert.equal(renameText('qwx-sample qwx-sample', local.renames), 'demo-sample demo-sample', '每一處都要換')
  const hits = findForbidden('qwx-sample\nqwx-sample', local.forbidden)
  assert.deepEqual(hits.map(h => [h.label, h.line]), [['樣本名', 1], ['樣本名', 2]], '每一行都要擋得到（規則不記得上一行的位置）')
  assert.deepEqual(findForbidden('qwx-sample'), [], '沒有本機換名表時這個名稱不擋')
  assert.deepEqual(findForbidden(renameText('qwx-sample', local.renames), local.forbidden), [])
})

test('本機換名表格式不對：丟錯，不默默略過', async t => {
  const dir = tmp(t)
  const bad = {
    '沒有匯出任何一張': 'export const OTHER = 1',
    '換名不是陣列': 'export const RENAMES = 1',
    '換名項目形狀不對': "export const RENAMES = [['x', 'y']]",
    '額外檢查缺類別': 'export const EXTRA_FORBIDDEN = [{ re: /x/ }]',
    '額外檢查缺規則': "export const EXTRA_FORBIDDEN = [{ label: 'x', re: 'x' }]",
  }
  for (const [name, source] of Object.entries(bad)) {
    const file = put(path.join(dir, `${Object.keys(bad).indexOf(name)}.local.mjs`), source)
    await assert.rejects(loadNameRules({ file, log: quiet }), /本機換名表格式不對/, name)
  }
})

test('vendor（第三方程式）不處理也不掃；其他檔照樣換、照樣掃', t => {
  const dir = tmp(t)
  const third = 'const u = "https://cdn.test.net/a"; // a@b.example 192.168.9.9 C:\\Users\\someone\\x\n'
  const vendor = put(path.join(dir, 'app', 'vendor', 'lib.js'), third)
  const own = put(path.join(dir, 'app', 'lib', 'own.js'), 'const u = "https://cdn.test.net/a"\n')
  renameTree(dir, [])
  assert.equal(fs.readFileSync(vendor, 'utf8'), third, 'vendor 不處理')
  assert.equal(fs.readFileSync(own, 'utf8'), 'const u = "https://example.com"\n')
  assert.deepEqual(scanTree(dir), [], 'vendor 裡的東西不掃；換過的檔乾淨')
  const bad = path.join(dir, 'app', 'lib', 'bad.js')
  put(bad, '// 192.168.9.9\n')
  assert.deepEqual(scanTree(dir).map(s => s.replace(/「.*」/, '「…」')), [path.join('app', 'lib', 'bad.js') + ':1 內網位址「…」'])
  assert.equal(isVendorPath(path.join('app', 'vendor', 'x.js')), true)
  assert.equal(isVendorPath('app/vendors/x.js'), false, '只認資料夾名稱剛好是 vendor')
  assert.equal(isVendorPath('app/lib/vendor.js'), false)
})

// 廣告資料（標題、副標、網址）不能原樣進預覽站：建置一律把 ADS 陣列清成空陣列，找不到陣列就建置失敗
const FAKE_TABS = [
  '// 前面的行不動：AD_CONTACT_URL、pickAds、nextAd 都不碰',
  "export const AD_CONTACT_URL = ''",
  'export const ADS = [',
  "  { key: 'sample-a', badge: 'TIP', title: '樣本標題甲', sub: '樣本副標甲', url: 'https://ads.example.org/a' },",
  "  { key: 'sample-b', badge: '', title: '樣本標題乙', sub: '樣本副標乙', url: '' },",
  ']',
  'export const pickAds = (remote, fallback = ADS) => (Array.isArray(remote) && remote.length ? remote : fallback)',
  'export const nextAd = (i, n = ADS.length) => (n > 0 ? (i + 1) % n : 0)',
  '',
]

test('廣告資料：ADS 陣列整段換成空陣列，其他行原樣', () => {
  const cleared = clearAds(FAKE_TABS.join('\n'))
  assert.equal(cleared, [FAKE_TABS[0], FAKE_TABS[1], 'export const ADS = []', FAKE_TABS[6], FAKE_TABS[7], ''].join('\n'))
  assert.doesNotMatch(cleared, /樣本標題|ads\.example\.org|sample-a/)
  // Windows 換行、結尾有分號都照樣抓得到整個陣列，行尾字元與分號原樣留著
  const crlf = clearAds(FAKE_TABS.join('\r\n'))
  assert.equal(crlf, [FAKE_TABS[0], FAKE_TABS[1], 'export const ADS = []', FAKE_TABS[6], FAKE_TABS[7], ''].join('\r\n'))
  assert.equal(clearAds(FAKE_TABS.join('\n').replace('\n]\n', '\n];\n')).split('\n')[2], 'export const ADS = [];')
  // 已經是空的就不動
  const empty = 'export const ADS = []\nexport const x = 1\n'
  assert.equal(clearAds(empty), empty)
  assert.equal(clearAds(clearAds(FAKE_TABS.join('\n'))), clearAds(FAKE_TABS.join('\n')), '清兩次結果一樣')
})

test('廣告資料：找不到 ADS 陣列、或檔案不在，就建置失敗並說清楚原因（app 改了寫法才會被發現）', t => {
  for (const source of ['export const OTHER = [\n  1,\n]\n', '// export const ADS = [\n//   { key: 1 },\n// ]\n', "export const ADS = [{ key: 'one-line' }]\n", 'export const ADS = [\n  { key: 1 },\n']) {
    assert.throws(() => clearAds(source), /找不到廣告資料.*ADS/, source)
  }
  const dir = tmp(t)
  assert.throws(() => clearAdsIn(dir), /找不到廣告資料所在的檔/)
  const file = put(path.join(dir, ADS_FILE), FAKE_TABS.join('\n'))
  clearAdsIn(dir)
  assert.match(fs.readFileSync(file, 'utf8'), /^export const ADS = \[\]$/m)
  put(file, 'export const OTHER = 1\n')
  assert.throws(() => clearAdsIn(dir), /找不到廣告資料/)
})

test('預覽頁：假後台排最前面、廣告框拿掉、還有外框就建不出來', () => {
  const html = '<html><head>\n<meta charset="utf-8"></head><body><div class="ad-wrap"><div>廣告</div></div><div class="hero" role="region"><iframe></iframe></div><p>留著</p></body></html>'
  const page = previewPage(html, '../../fake/a.js')
  assert.match(page, /<head>\n<script src="\.\.\/\.\.\/fake\/a\.js"><\/script>\n<meta name="robots" content="noindex, nofollow">/)
  assert.doesNotMatch(page, /廣告|iframe|hero/)
  assert.match(page, /<p>留著<\/p>/)
  assert.throws(() => previewPage('<head></head><iframe src="https://example.com"></iframe>', 'a.js'), /iframe/)
})

// 把擋連結那段拿到只有最少東西的假瀏覽器裡跑：站外連結（含 target=_blank、中鍵）要被攔下，站內連結不動，window.open 不做事
test('預覽頁擋站外連結：站外 <a> 攔下、站內照舊、window.open 空操作', () => {
  const handlers = {}
  class Element {
    constructor(href) { this.href = href }
    closest(sel) { return sel.startsWith('a[href]') && this.href ? this : null }
  }
  const location = { href: 'http://127.0.0.1:5050/app/pages/m/p-x.html?skin=aero', origin: 'http://127.0.0.1:5050' }
  const win = { open: () => 'opened', location }
  const doc = { addEventListener: (type, fn, capture) => { handlers[type] = { fn, capture } } }
  vm.runInNewContext(LINKS_JS, { window: win, document: doc, Element, URL, location })
  assert.equal(win.open('https://other.example.org/x'), null, 'window.open 不做事')
  assert.deepEqual(Object.keys(handlers).sort(), ['auxclick', 'click'])
  assert.ok(Object.values(handlers).every(h => h.capture === true), '要在捕獲階段攔，畫面自己的處理停止傳遞也擋得住')
  const press = href => {
    const e = { target: new Element(href), prevented: false, stopped: false, preventDefault() { this.prevented = true }, stopImmediatePropagation() { this.stopped = true } }
    for (const type of ['click', 'auxclick']) handlers[type].fn(e)
    return e
  }
  for (const href of ['https://other.example.org/x', 'http://127.0.0.1:9/x', 'mailto:a@b.example', '//other.example.org/x']) {
    const e = press(href)
    assert.deepEqual([href, e.prevented, e.stopped], [href, true, true], `應該攔下：${href}`)
  }
  for (const href of ['#top', '/app/pages/m/other.html', 'http://127.0.0.1:5050/x']) {
    const e = press(href)
    assert.deepEqual([href, e.prevented, e.stopped], [href, false, false], `站內不該動：${href}`)
  }
  const none = { target: {}, preventDefault() { throw new Error('不是連結') }, stopImmediatePropagation() {} }
  handlers.click.fn(none)
  // 這一段真的有放進每個預覽頁的腳本，而且排在畫面程式之前
  const shim = pageShimSource({ backend: '/* backend */', steps: [], skins: [] })
  assert.ok(shim.includes(LINKS_JS) && shim.indexOf(LINKS_JS) < shim.indexOf('/* backend */'))
})

test('發版平台規則：site_demo/ 的檔都不發版，沒列的路徑仍判斷不出來', () => {
  const rules = loadRules()
  const files = listFiles(webDir).map(f => `site_demo/${path.relative(webDir, f).split(path.sep).join('/')}`)
    .filter(f => !f.startsWith('site_demo/dist/') && f !== 'site_demo/lib/names.local.mjs')
  assert.ok(files.length > 8, '要真的掃到 site_demo/ 的檔')
  const r = planPlatforms({ changes: files.map(file => ({ file })), rules })
  assert.deepEqual(r.unknown, [], 'site_demo/ 底下的檔都要在 release/platform-rules.json 列規則')
  assert.deepEqual(Object.values(r.platforms).filter(p => p.tag), [], '預覽站只部署網頁，不進任何安裝檔')
  const other = planPlatforms({ changes: [{ file: 'site_demo/relay/x.html' }], rules })
  assert.deepEqual(other.unknown, ['site_demo/relay/x.html'])
})

test('實建一次：沒有本機換名表也建得成、輸出是乾淨的；額外擋的字換不掉就建置失敗、不留 dist；換掉就過', async t => {
  const out = tmp(t)
  const dist = path.join(out, 'dist')
  const none = await loadNameRules({ file: path.join(out, 'none.local.mjs'), log: quiet })
  const { screens } = await buildPreview({ out: dist, prep: false, names: none, log: quiet })
  assert.ok(screens.length > 0 && screens.every(s => s.states.length > 0))
  assert.deepEqual(scanTree(dist), [])
  assert.equal(listFiles(dist).some(f => /names\.local/.test(f)), false, '本機換名表不能進輸出')
  // 廣告資料：輸出裡的 ADS 是空陣列，其他匯出（聯絡網址、挑廣告、換下一則）還在、照常運作
  const tabs = await import(pathToFileURL(path.join(dist, 'app', ADS_FILE)).href)
  assert.deepEqual(tabs.ADS, [])
  assert.equal(typeof tabs.pickAds, 'function')
  assert.deepEqual([tabs.AD_CONTACT_URL, tabs.nextAd(0), tabs.nextAd(1, 3)], ['', 0, 2])

  // 輸出裡一定有的一句產品說明，當作「本機才知道的名稱」的替身
  const stand = put(path.join(out, 'stand.local.mjs'), 'export const EXTRA_FORBIDDEN = [{ label: \'樣本名\', re: /Agent Sync Network/ }]')
  const blocked = await loadNameRules({ file: stand, log: quiet })
  await assert.rejects(buildPreview({ out: dist, prep: false, names: blocked, log: quiet }), /不該出現的字/)
  assert.equal(fs.existsSync(dist), false, '建置失敗不能留下 dist')

  const fixed = put(path.join(out, 'fixed.local.mjs'), `${fs.readFileSync(stand, 'utf8')}\nexport const RENAMES = [[/Agent Sync Network/g, 'Sample Network']]`)
  await buildPreview({ out: dist, prep: false, names: await loadNameRules({ file: fixed, log: quiet }), log: quiet })
  assert.deepEqual(scanTree(dist, (await loadNameRules({ file: fixed, log: quiet })).forbidden), [])
})
