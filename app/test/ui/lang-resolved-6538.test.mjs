import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { langToSave } from '../../ui/lib/i18n/lang-choice.mjs'

const list = fs.readFileSync(new URL('../../ui/pages/list/startup-prefs.mjs', import.meta.url), 'utf8')

test('#6538 實際語言變了才寫：選 English → en；跟隨系統照系統算', () => {
  assert.deepEqual(langToSave({ lang: 'zh-Hant', lang_resolved: 'zh-Hant' }, 'en', 'zh-TW'), { lang: 'en', lang_resolved: 'en' })
  assert.deepEqual(langToSave({ lang: 'zh-Hant' }, 'zh-Hant', 'en-US'), { lang_resolved: 'zh-Hant' })
  assert.deepEqual(langToSave({}, 'system', 'zh-HK'), { lang: 'system', lang_resolved: 'zh-Hant' })
  assert.deepEqual(langToSave(null, 'system', 'ja-JP'), { lang: 'system', lang_resolved: 'en' })
})

test('#6538 沒變就不再寫；系統語言換了，只補實際語言', () => {
  const saved = { lang: 'system', lang_resolved: 'zh-Hant', skin: 'line' }
  assert.equal(langToSave(saved, 'system', 'zh-TW'), null)
  assert.deepEqual(langToSave(saved, 'system', 'en-GB'), { lang_resolved: 'en' })
})

test('#6538 開畫面、換選項、系統語言變了，三處都會寫；截圖模式不寫', () => {
  assert.match(list, /^keepLang\(\)$/m)
  assert.match(list, /watch\(langChoice, v => \{ applyLangChoice\(v\); keepLang\(\);/)
  assert.match(list, /onLangSeen = v => \{ langChoice\.value = v; keepLang\(\) \}/)
  assert.match(list, /info\.shot \? null : langToSave\(savedMe, langChoice\.value\)/)
})
