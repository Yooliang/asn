import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import vm from 'node:vm'
import { applyLangChoice, followLang } from '../../ui/lib/i18n/lang-choice.mjs'
import { currentLang, setLang } from '../../ui/lib/i18n/lang.mjs'

const read = p => fs.readFileSync(new URL(`../../ui/${p}`, import.meta.url), 'utf8')
const PAGES = ['askpass', 'chat', 'login', 'onboard', 'panel', 'setup-progress', 'toast']

function win(local, language = 'ja-JP') {
  const heard = {}, seen = []
  let changed = () => {}
  const root = { attr: '', get lang() { return this.attr }, set lang(v) { this.attr = v; changed() } }
  const storage = { get length() { return Object.keys(local).length }, key: i => Object.keys(local)[i], getItem: k => local[k] ?? null, setItem: (k, v) => { local[k] = String(v) }, removeItem: k => { delete local[k] } }
  vm.runInNewContext(read('themes/lang-boot.js'), {
    navigator: { language }, localStorage: storage,
    document: { documentElement: root, querySelector: () => null, addEventListener() {} },
    window: { addEventListener: (n, f) => { heard[n] = f }, __TAURI__: { event: { listen: (n, f) => { heard[n] = f } } } },
  })
  class Observer { constructor(f) { this.f = f } observe(el, o) { assert.equal(el, root); assert.deepEqual(o.attributeFilter, ['lang']); changed = this.f } }
  followLang(v => seen.push(v), { doc: { documentElement: root }, storage, system: () => language, Observer })
  return { heard, root, seen, storage }
}

test('#6535 主視窗換語言，別的視窗收到 asn:lang 或 storage 都當場換', t => {
  t.after(() => setLang('zh-Hant'))
  const local = { asnLang: 'zh-Hant' }, w = win(local)
  assert.equal(currentLang(), 'zh-Hant')
  local.asnLang = 'en'
  w.heard['asn:lang']({ payload: 'en' })
  assert.deepEqual([w.root.lang, currentLang()], ['en', 'en'])
  local.asnLang = 'zh-Hant'
  w.heard.storage({ key: 'asnLang', newValue: 'zh-Hant' })
  assert.deepEqual([w.root.lang, currentLang()], ['zh-Hant', 'zh-Hant'])
  assert.deepEqual(w.seen, ['zh-Hant', 'en', 'zh-Hant'])
})

test('#6535 跟隨系統也算得出來；瀏覽器翻譯改了頁面標的語言，不會把 ASN 的語言帶走', t => {
  t.after(() => setLang('zh-Hant'))
  const w = win({ asnLang: 'system' }, 'zh-TW')
  assert.deepEqual([currentLang(), w.seen], ['zh-Hant', ['system']])
  w.root.lang = 'fr'
  assert.equal(currentLang(), 'zh-Hant')
})

test('#6535 讀不到存檔就不動目前的語言', t => {
  t.after(() => setLang('zh-Hant'))
  setLang('en')
  const blocked = { getItem: () => null }
  followLang(() => assert.fail('沒有值不該通知'), { doc: { documentElement: {} }, storage: blocked, system: () => 'zh-TW', Observer: class { observe() {} } })
  assert.equal(currentLang(), 'en')
})

test('#6535 同一個分頁自己換，寫一次就停，不會來回打', t => {
  t.after(() => setLang('zh-Hant'))
  const local = { asnLang: 'zh-Hant' }, w = win(local)
  let writes = 0
  const storage = { ...w.storage, setItem: (k, v) => { writes++; local[k] = v } }
  applyLangChoice('en', { doc: { documentElement: w.root }, storage })
  for (const v of w.seen.slice(1)) applyLangChoice(v, { doc: { documentElement: {} }, storage })
  assert.ok(writes <= 2)
})

test('#6535 每一頁都接上，主視窗換了會通知別的視窗', () => {
  for (const p of PAGES) assert.match(read(`pages/${p}/${p}.js`), /^followLang\(\)$/m, p)
  assert.match(read('pages/list/startup-prefs.mjs'), /emit\('asn:lang', v\)/)
})
