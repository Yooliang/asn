import test from 'node:test'
import assert from 'node:assert/strict'
import { mountComponent } from '../helpers/render.mjs'
import { SOURCES } from '../../../ci/gen-i18n-catalog.mjs'
import { DEFAULT_LANG, LANGS, currentLang, setLang } from '../../ui/lib/i18n/lang.mjs'

test('#6513 目前語言：預設繁體中文，設成英文就讀到英文，不認得的值維持原值（沒有瀏覽器也能用）', () => {
  assert.equal(globalThis.Vue, undefined)
  assert.equal(currentLang(), 'zh-Hant')
  assert.equal(DEFAULT_LANG, 'zh-Hant')
  setLang('en')
  assert.equal(currentLang(), 'en')
  for (const bad of ['ja', 'zh', 'EN', '', null, undefined, {}]) {
    setLang(bad)
    assert.equal(currentLang(), 'en', `設成 ${String(bad)} 要維持原值`)
  }
})

test('#6513 可選的語言跟字串表的正本一致', () => {
  assert.deepEqual(LANGS, Object.keys(SOURCES))
})

test('#6513 換語言時訂閱的一方收到一次通知，畫面跟著重畫；載入畫面之前設的值留著', async () => {
  setLang('en')
  const seen = []
  const Label = {
    template: '<p>{{ currentLang() }}</p>',
    setup() {
      globalThis.Vue.watch(currentLang, (now, before) => seen.push([before, now]), { flush: 'sync' })
      return { currentLang }
    },
  }
  const m = mountComponent(Label)
  try {
    assert.equal(m.find('p').textContent, 'en')
    setLang('zh-Hant')
    assert.deepEqual(seen, [['en', 'zh-Hant']])
    await globalThis.Vue.nextTick()
    assert.equal(m.find('p').textContent, 'zh-Hant')
    setLang('zh-Hant')
    setLang('ja')
    assert.equal(seen.length, 1, '同一個值、不認得的值都不通知')
  } finally { m.unmount() }
})
