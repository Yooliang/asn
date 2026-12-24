import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import vm from 'node:vm'
import { firstLangChoice } from '../../ui/lib/i18n/lang-choice.mjs'
import { resolveLang } from '../../ui/lib/i18n/resolve-lang.mjs'

const BOOT = fs.readFileSync(new URL('../../ui/themes/lang-boot.js', import.meta.url), 'utf8')
function boot(local, language = 'en-US') {
  vm.runInNewContext(BOOT, {
    navigator: { language },
    document: { documentElement: {}, querySelector: () => null, addEventListener() {} },
    window: { addEventListener() {} },
    localStorage: { get length() { return Object.keys(local).length }, key: i => Object.keys(local)[i], getItem: k => local[k] ?? null, setItem: (k, v) => { local[k] = v } },
  })
  return local
}
const start = (saved, local, system, web) => {
  const choice = firstLangChoice(saved, boot(local, system).asnLang ?? null, { web })
  return [choice, resolveLang(choice, system)]
}

test('#6532 電腦與手機 App：升級上來、存檔沒有語言這一欄 → 繁體中文，不看系統語言', () => {
  assert.deepEqual(start({ skin: 'modern' }, {}, 'en-US'), ['zh-Hant', 'zh-Hant'])
  assert.deepEqual(start({ me: {}, version: 1 }, { asnSkin: 'aero' }, 'ja-JP'), ['zh-Hant', 'zh-Hant'])
})

test('#6532 電腦與手機 App：沒有存檔就是全新安裝 → 跟隨系統', () => {
  assert.deepEqual(start({}, {}, 'en-US'), ['system', 'en'])
  assert.deepEqual(start({}, {}, 'ja-JP'), ['system', 'en'])
  assert.deepEqual(start(null, {}, 'zh-TW'), ['system', 'zh-Hant'])
  assert.equal(firstLangChoice({ version: 1 }, null), 'system')
})

test('#6532 網頁：瀏覽器裡有 ASN 存過的東西就是舊的 → 繁體中文；第一次來 → 跟隨系統，登入之後再讀還是一樣', () => {
  assert.deepEqual(start({}, { asnWebStore: '{}' }, 'en-US', true), ['zh-Hant', 'zh-Hant'])
  const local = boot({}, 'en-US')
  Object.assign(local, { asnWebStore: '{"me":{"skin":"aero"}}' })
  assert.deepEqual(start({ skin: 'aero' }, local, 'en-US', true), ['system', 'en'])
})

test('#6532 已經有選過的，哪個平台都不動；看不懂的值當成沒選過的舊安裝', () => {
  for (const web of [true, false]) for (const lang of ['system', 'zh-Hant', 'en']) assert.equal(firstLangChoice({ lang }, 'zh-Hant', { web }), lang)
  assert.equal(firstLangChoice({ lang: 'fr' }, 'system'), 'zh-Hant')
})
