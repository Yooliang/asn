import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { rulesOf } from './aero-skeleton-2695.test.mjs'
import { AERO_LINK_ID, applySkin, initSkin } from '../../ui/lib/settings/skin.mjs'

const UI = fileURLToPath(new URL('../../ui/', import.meta.url))
const read = f => fs.readFileSync(UI + f, 'utf8').replace(/\r\n/g, '\n')
const PAGES = ['askpass', 'chat', 'list', 'login', 'onboard', 'panel', 'quota-widget', 'setup-progress', 'toast']

test('#2695 片 2b：八個頁面依序載入 共用基底、共用外觀、復古 Aero（帶固定 id）、再來才是 parts', () => {
  for (const p of PAGES) {
    const html = read(`pages/${p}/${p}.html`)
    const links = [...html.matchAll(/<link [^>]*rel="stylesheet"[^>]*>/g)].map(m => m[0])
    const at = frag => links.findIndex(l => l.includes(frag))
    const [base, shared, aero, firstPart] = ['themes/base/style.css', 'themes/base/shared-look.css', 'themes/aero/aero.css', 'parts/'].map(at)
    assert.ok(base >= 0 && base < shared && shared < aero && aero < firstPart, `${p}：載入順序要是 base/style.css → base/shared-look.css → aero/aero.css → parts`)
    assert.match(links[aero], new RegExp(`id="${AERO_LINK_ID}"`), `${p}：aero.css 那條 link 要有固定 id，切外觀才找得到`)
    assert.doesNotMatch(links[shared], /media=/, `${p}：共用外觀三套都要載入，不能被關`)
  }
})

test('#2695 片 2b：切到現代或 LINE 就把復古 Aero 樣式表停用，切回來接上（applySkin、initSkin 與別的視窗改了的 storage 事件）', () => {
  const mk = () => {
    const link = { media: 'all' }
    const doc = { documentElement: { dataset: {} }, getElementById: id => (id === AERO_LINK_ID ? link : null) }
    return { link, doc }
  }
  const store = {}
  const storage = { getItem: k => store[k] ?? null, setItem: (k, v) => { store[k] = String(v) } }
  for (const [skin, media] of [['modern', 'not all'], ['line', 'not all'], ['aero', 'all'], ['壞值', 'all']]) {
    const { link, doc } = mk()
    applySkin(skin, { doc, storage })
    assert.equal(link.media, media, `applySkin(${skin})`)
  }
  const { link, doc } = mk()
  let handler = null
  store.asnSkin = 'line'
  assert.equal(initSkin({ doc, storage, win: { addEventListener: (k, f) => { handler = f } } }), 'line')
  assert.equal(link.media, 'not all', '開窗時記下來的是 LINE')
  handler({ key: 'asnSkin', newValue: 'aero' })
  assert.equal(link.media, 'all', '別的視窗切回復古 Aero，這個視窗跟著接回')
  handler({ key: 'asnSkin', newValue: 'modern' })
  assert.equal(link.media, 'not all')
  handler({ key: '別的鍵', newValue: 'aero' })
  assert.equal(link.media, 'not all', '不相干的 storage 事件不理')
  assert.equal(doc.documentElement.dataset.skin, 'modern')
})

test('#2695 片 2b：共用外觀檔與 aero.css 的規則不重複；共用外觀檔用到的變數，現代與 LINE 兩邊都自己定義', () => {
  const shared = rulesOf(read('themes/base/shared-look.css'))
  const aero = rulesOf(read('themes/aero/aero.css'))
  assert.ok(shared.length >= 200 && aero.length >= 15, '兩邊都要有規則，沒有被清空')
  const aeroHeads = new Set(aero.map(r => r.head))
  assert.deepEqual(shared.map(r => r.head).filter(h => aeroHeads.has(h)), [], '同一條規則不能兩邊都放')
  const defines = f => new Set([...read(f).matchAll(/(--[\w-]+)\s*:/g)].map(m => m[1]))
  const modern = defines('themes/modern/modern.css'), line = defines('themes/line/line.css'), base = defines('themes/base/style.css')
  const used = new Set([...read('themes/base/shared-look.css').matchAll(/var\(\s*(--[\w-]+)/g)].map(m => m[1]))
  const aeroOnly = [...defines('themes/aero/aero.css')].filter(v => used.has(v) && !base.has(v))
  assert.deepEqual(aeroOnly.filter(v => !modern.has(v) || !line.has(v)), [], '這些變數只有復古 Aero 定義：共用外觀檔用了它，現代或 LINE 就會掉色')
  assert.doesNotMatch(read('themes/base/shared-look.css'), /url\(\.\.\/img\//, '共用外觀檔在 themes/base/ 底下，圖片路徑要寫 ../../img/')
})
