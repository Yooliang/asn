import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import vm from 'node:vm'
import { resolveLang } from '../../ui/lib/i18n/resolve-lang.mjs'

const at = p => new URL(`../../../${p}`, import.meta.url)
const read = p => fs.readFileSync(at(p), 'utf8')
const BOOT = read('app/ui/themes/lang-boot.js')
const VECTORS = JSON.parse(read('shared/test-vectors/system-lang.json')).cases
const TEXT = { 'zh-Hant': read('app/ui/pages/list/list.html').match(/<div class="boot-fail" role="alert">([^<]+)</)[1], en: BOOT.match(/LOAD_FAILED_EN = "([^"]+)"/)[1] }

function open({ local = {}, system = 'en-US', broken = false } = {}) {
  const root = { lang: 'zh-Hant' }, box = { textContent: TEXT['zh-Hant'] }, on = {}
  const page = { parsed: false }
  const storage = {
    get length() { return Object.keys(local).length },
    key: i => Object.keys(local)[i] ?? null,
    getItem: k => local[k] ?? null,
    setItem: (k, v) => { local[k] = String(v) },
  }
  const ctx = {
    navigator: { language: system },
    document: { documentElement: root, querySelector: s => (page.parsed && s === '.boot-fail' ? box : null), addEventListener: (n, f) => { on[n] = f } },
    window: { addEventListener: (n, f) => { on[n] = f } },
  }
  Object.defineProperty(ctx, 'localStorage', { get: () => { if (broken) throw new Error('denied'); return storage } })
  vm.runInNewContext(BOOT, ctx)
  return { root, box, parsed() { page.parsed = true; on.readystatechange() }, changed(value) { if (value === null) delete local.asnLang; else local.asnLang = value; on.storage({ key: 'asnLang', newValue: value }) }, on }
}

test('#6529 早讀的判斷跟共用案例檔、resolveLang 一致', () => {
  for (const c of VECTORS.filter(c => typeof c.choice === 'string')) {
    const got = open({ local: { asnLang: c.choice }, system: c.system }).root.lang
    assert.equal(got, c.expect, c.name)
    assert.equal(got, resolveLang(c.choice, c.system), c.name)
  }
})

test('#6529 沒選過語言：有 ASN 存過的東西就是舊安裝、用繁中；完全空白才跟系統', () => {
  assert.equal(open({ local: { asnSkin: 'modern' } }).root.lang, 'zh-Hant')
  assert.equal(open({ local: { somethingElse: '1' } }).root.lang, 'en')
  assert.equal(open().root.lang, 'en')
  assert.equal(open({ system: 'ja-JP' }).root.lang, 'en')
  assert.equal(open({ system: 'zh-CN' }).root.lang, 'zh-Hant')
})

test('#6529 瀏覽器不給讀存檔：不擋畫面，用繁中', () => {
  assert.equal(open({ broken: true }).root.lang, 'zh-Hant')
})

test('#6529 救急字：頁面讀完就換成選的語言，別的視窗改了語言也跟著換', () => {
  const p = open({ local: { asnLang: 'en' } })
  assert.equal(p.box.textContent, TEXT['zh-Hant'])
  p.parsed()
  assert.equal(p.box.textContent, TEXT.en)
  p.changed('zh-Hant')
  assert.deepEqual([p.root.lang, p.box.textContent], ['zh-Hant', TEXT['zh-Hant']])
  p.on.storage({ key: 'asnSkin', newValue: 'modern' })
  assert.equal(p.root.lang, 'zh-Hant')
})

test('#6529 有套外觀的頁面都掛上早讀，而且在畫面程式之前', () => {
  const dir = at('app/ui/pages/')
  const pages = fs.readdirSync(dir).filter(d => fs.existsSync(new URL(`${d}/${d}.html`, dir))).map(d => [d, read(`app/ui/pages/${d}/${d}.html`)])
  const need = pages.filter(([, html]) => html.includes('skin-boot.js'))
  assert.ok(need.length >= 8)
  for (const [d, html] of need) {
    const i = html.indexOf('<script src="../../themes/lang-boot.js"></script>')
    assert.ok(i > 0 && i < html.indexOf('</head>'), d)
  }
})
