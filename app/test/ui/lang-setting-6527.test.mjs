import { test } from 'node:test'
import assert from 'node:assert/strict'
import { applyLangChoice, langOptions, normalizeLangChoice } from '../../ui/lib/i18n/lang-choice.mjs'
import { currentLang, setLang } from '../../ui/lib/i18n/lang.mjs'
import { AsnLookPanel, lookItems } from '../../ui/parts/look-panel.mjs'
import { mountComponent } from '../helpers/render.mjs'
import { ME_FIELDS_DESKTOP } from '../../ui/lib/core/storage-keys.mjs'
import { CATALOG } from '../../ui/lib/i18n/catalog.mjs'

const box = (init = {}) => { const d = { ...init }, writes = []; return { d, writes, getItem: k => d[k] ?? null, setItem: (k, v) => { writes.push(k); d[k] = String(v) }, removeItem: k => { delete d[k] } } }
const page = () => ({ documentElement: { lang: 'zh-Hant' } })

test('#6527 選了語言：查字、頁面標的語言、給別的視窗看的那一份一起換', t => {
  t.after(() => setLang('zh-Hant'))
  const doc = page(), storage = box()
  assert.equal(applyLangChoice('en', { doc, storage, system: 'zh-TW' }), 'en')
  assert.deepEqual([currentLang(), doc.documentElement.lang, storage.d.asnLang], ['en', 'en', 'en'])
  applyLangChoice('system', { doc, storage, system: 'zh-CN' })
  assert.deepEqual([currentLang(), doc.documentElement.lang, storage.d.asnLang], ['zh-Hant', 'zh-Hant', 'system'])
  applyLangChoice('system', { doc, storage, system: 'ja-JP' })
  assert.equal(currentLang(), 'en')
})

test('#6527 沒變就不重寫；看不懂的值用繁中', t => {
  t.after(() => setLang('zh-Hant'))
  const storage = box({ asnLang: 'en' })
  applyLangChoice('en', { doc: page(), storage })
  assert.deepEqual(storage.writes, [])
  for (const v of [undefined, null, '', 'fr', 1]) assert.equal(normalizeLangChoice(v), 'zh-Hant')
})

test('#6527 三個選項的字照目前語言，兩種語言的名字都用自己的寫法', t => {
  t.after(() => setLang('zh-Hant'))
  assert.deepEqual(langOptions(), [{ value: 'system', label: '跟隨系統' }, { value: 'zh-Hant', label: '繁體中文' }, { value: 'en', label: 'English' }])
  setLang('en')
  assert.deepEqual(langOptions().map(o => o.label), ['System default', '繁體中文', 'English'])
  assert.equal(lookItems({}, false).find(i => i.key === 'lang').label, CATALOG['settings.lang_ui'].en)
})

test('#6527 電腦、手機、網頁都看得到這個設定，存檔有這一欄', () => {
  for (const custom of [true, false]) assert.ok(lookItems({}, custom).some(i => i.key === 'lang'))
  assert.ok(ME_FIELDS_DESKTOP.includes('lang'))
})

test('#6527 在設定頁換了語言，這一區的標題、項目名稱、選項當場一起換，不用重開', async t => {
  t.after(() => setLang('zh-Hant'))
  const m = mountComponent(AsnLookPanel, { items: lookItems({}, false), skin: 'aero', values: { skin: 'aero', lang: 'zh-Hant' }, layout: 'stack' })
  try {
    const shown = () => ['顯示語言', 'Display language'].map(l => m.find(`.asn-segmented[aria-label="${l}"]`) !== null)
    assert.deepEqual(shown(), [true, false])
    setLang('en')
    await new Promise(r => setTimeout(r))
    assert.deepEqual(shown(), [false, true])
    assert.match(m.container.textContent, /Language[^]*System default/)
  } finally { m.unmount() }
})
