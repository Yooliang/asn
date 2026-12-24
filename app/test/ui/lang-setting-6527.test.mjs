import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import vm from 'node:vm'
import { LANG_CHOICES, LANG_CHOICE_TEXT, applyLang, langChoiceOf } from '../../ui/lib/settings/lang-pref.mjs'
import { currentLang, setLang } from '../../ui/lib/i18n/lang.mjs'
import { CATALOG } from '../../ui/lib/i18n/catalog.mjs'
import { ME_FIELDS_DESKTOP } from '../../ui/lib/core/storage-keys.mjs'
import { lookItems } from '../../ui/parts/look-panel.mjs'
import { capsDesktop } from '../../ui/shells/caps-desktop.mjs'
import { capsAndroid } from '../../ui/shells/caps-android.mjs'
import { capsWeb } from '../../ui/shells/caps-web.mjs'

const read = p => fs.readFileSync(new URL(p, import.meta.url), 'utf8')
const memory = (init = {}) => {
  const m = new Map(Object.entries(init))
  return { getItem: k => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: k => m.delete(k), key: i => [...m.keys()][i] ?? null, get length() { return m.size }, all: () => Object.fromEntries(m) }
}

test('#6532 存檔裡的選項照用；用過的舊安裝沒選過就是繁體中文；全新安裝跟隨系統', () => {
  const pick = (saved, local = {}) => langChoiceOf(saved, { storage: memory(local) })
  for (const c of LANG_CHOICES) assert.equal(pick({ skin: 'aero', lang: c }), c)
  assert.equal(pick({ skin: 'aero' }), 'zh-Hant')
  assert.equal(pick({ mobilePrefs: {} }, { asnLang: 'system' }), 'zh-Hant', '早讀腳本先記了跟隨系統，存檔看得出是舊安裝就改回來')
  assert.equal(pick({}), 'system')
  assert.equal(pick(null), 'system')
  assert.equal(pick({ pendingDeviceName: '書房' }, { asnLang: 'system' }), 'system', '引導頁只先存了設備名字，還是全新安裝')
  assert.equal(pick({}, { asnLang: 'zh-Hant' }), 'zh-Hant', '網頁：早讀腳本看出這個瀏覽器用過')
  assert.equal(pick({ skin: 'aero', lang: 'fr' }), 'zh-Hant')
})

test('#6527 套用語言：畫面的字、頁面的語言標記、這台記的選項一起換', () => {
  const storage = memory(), doc = { documentElement: { lang: '' } }
  const go = (choice, system) => [applyLang(choice, { doc, storage, system }), currentLang(), doc.documentElement.lang, storage.getItem('asnLang')]
  assert.deepEqual(go('en', 'zh-TW'), ['en', 'en', 'en', 'en'])
  assert.deepEqual(go('system', 'zh-CN'), ['zh-Hant', 'zh-Hant', 'zh-Hant', 'system'])
  assert.deepEqual(go('system', 'ja-JP'), ['en', 'en', 'en', 'system'])
  assert.deepEqual(go('zh-Hant', 'en-US'), ['zh-Hant', 'zh-Hant', 'zh-Hant', 'zh-Hant'])
  setLang('zh-Hant')
})

test('#6527 電腦、手機、網頁的外觀頁都有語言；三個選項的字；存檔有這兩欄', () => {
  for (const caps of [capsDesktop, capsAndroid, capsWeb]) for (const custom of [true, false]) assert.ok(lookItems(caps, custom).some(i => i.key === 'lang' && i.label === '語言'))
  assert.deepEqual(LANG_CHOICES.map(c => LANG_CHOICE_TEXT[c]), ['跟隨系統', '繁體中文', 'English'])
  for (const f of ['lang', 'lang_resolved']) assert.ok(ME_FIELDS_DESKTOP.includes(f))
  assert.match(read('../../ui/pages/list/chat-open.mjs'), /lang: lang\.value, lang_resolved: langResolved\.value/)
  assert.match(read('../../ui/pages/list/list.js'), /case 'lang': if \(LANG_CHOICES\.includes\(value\)\) lang\.value = value; break/)
})

const BOOT = read('../../ui/themes/lang-boot.js')
function boot({ local = {}, system, locked = false } = {}) {
  const on = {}, heard = {}, storage = memory(local), box = { textContent: '畫面載入失敗，請重開 ASN' }, root = { lang: '' }
  const add = (n, f) => { on[n] = f }
  const window = { navigator: { language: system }, addEventListener: add, __TAURI__: { event: { listen: (n, f) => { heard[n] = f } } } }
  const localStorage = locked ? { get length() { throw new Error('不給讀') }, getItem() { throw new Error('不給讀') } } : storage
  vm.runInNewContext(BOOT, { window, localStorage, document: { documentElement: root, addEventListener: add, querySelector: s => (s === '.boot-fail' ? box : null) }, console: { warn() {} } })
  on.DOMContentLoaded()
  return { root, box, storage, on, heard }
}

test('#6529 早讀腳本：跟隨系統的判斷跟共用案例檔一致', () => {
  const { cases, choices } = JSON.parse(read('../../../shared/test-vectors/system-lang.json'))
  for (const c of cases.filter(x => choices.includes(x.choice))) assert.equal(boot({ local: { asnLang: c.choice }, system: c.system }).root.lang, c.expect, c.name)
})

test('#6529 沒選過語言：這台有 ASN 記過的東西就是繁體中文，全空的才跟隨系統；記下來讓下一頁照同一個答案', () => {
  const old = boot({ local: { asnSkin: 'aero' }, system: 'en-US' })
  assert.deepEqual([old.root.lang, old.storage.getItem('asnLang')], ['zh-Hant', 'zh-Hant'])
  const fresh = boot({ local: { other: '1' }, system: 'en-US' })
  assert.deepEqual([fresh.root.lang, fresh.storage.getItem('asnLang')], ['en', 'system'])
  assert.equal(boot({ local: { ...fresh.storage.all(), asnSkin: 'aero' }, system: 'en-US' }).root.lang, 'en', '全新安裝開到第二頁，不會因為記了外觀就變回中文')
  assert.equal(boot({ locked: true, system: 'zh-TW' }).root.lang, 'zh-Hant')
})

test('#6684 畫面載入失敗的那句照語言；字跟字串表同一句', () => {
  const words = CATALOG['page_boot.failed']
  for (const lang of ['zh-Hant', 'en']) assert.equal(boot({ local: { asnLang: lang } }).box.textContent, words[lang])
  for (const page of ['askpass', 'chat', 'list', 'login', 'onboard', 'panel', 'setup-progress']) assert.ok(read(`../../ui/pages/${page}/${page}.html`).includes(`role="alert">${words['zh-Hant']}</div>`), page)
})

test('#6535 別的視窗換語言：兩條通知都聽，系統語言變了也跟著變；不認得的值不理', () => {
  const b = boot({ local: { asnLang: 'zh-Hant' }, system: 'en-US' })
  b.heard['asn:lang']({ payload: 'en' }); assert.deepEqual([b.root.lang, b.box.textContent], ['en', CATALOG['page_boot.failed'].en])
  b.on.storage({ key: 'asnLang', newValue: 'zh-Hant' }); assert.equal(b.root.lang, 'zh-Hant')
  b.on.storage({ key: 'asnSkin', newValue: 'en' }); b.heard['asn:lang']({ payload: 'fr' }); b.on.storage({ key: 'asnLang', newValue: null })
  assert.equal(b.root.lang, 'zh-Hant')
  b.on.languagechange(); assert.equal(b.root.lang, 'zh-Hant')
  b.on.storage({ key: 'asnLang', newValue: 'system' }); assert.equal(b.root.lang, 'en')
  assert.match(read('../../ui/pages/list/startup-prefs.mjs'), /watch\(lang, v => \{ langResolved\.value = applyLang\(v\); void emit\('asn:lang', v\) \}\)/)
})

test('#6684 每一頁都先掛早讀腳本、不寫死語言', () => {
  const pages = fs.readdirSync(new URL('../../ui/pages', import.meta.url)).filter(p => p !== 'liff')
  assert.equal(pages.length, 9)
  for (const p of pages) {
    const html = read(`../../ui/pages/${p}/${p}.html`)
    assert.doesNotMatch(html, /<html[^>]* lang=/, p)
    assert.match(html.split('</head>')[0], /<script src="\.\.\/\.\.\/themes\/lang-boot\.js"><\/script>/, p)
  }
})
