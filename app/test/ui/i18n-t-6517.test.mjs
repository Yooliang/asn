import test, { afterEach, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { mountComponent } from '../helpers/render.mjs'
import { INVOKE_LOG_DEDUP_MS } from '../../ui/lib/core/tauri.mjs'
import { formatUiLogLine, isAsnLog } from '../../ui/lib/core/ui-log.mjs'
import { CATALOG } from '../../ui/lib/i18n/catalog.mjs'
import { setLang } from '../../ui/lib/i18n/lang.mjs'
import { t } from '../../ui/lib/i18n/t.mjs'

const only = { 'test.zh_only': { 'zh-Hant': '只有中文：{name}' }, 'test.zh_only_plural_other': { 'zh-Hant': '{count} 個' }, 'test.pair': { 'zh-Hant': '{a}與{b}', en: '{b} and {a}' } }
let logs = []

beforeEach(ctx => {
  Object.assign(CATALOG, only)
  logs = []
  ctx.mock.method(console, 'warn', (...args) => logs.push(args))
  setLang('zh-Hant')
})
afterEach(() => { for (const key of Object.keys(only)) delete CATALOG[key] })

test('#6517 參數代入：照各語言的語序，值裡的大括號不再代一次，沒給的參數留著看得出來', () => {
  assert.equal(t('common.cancel'), '取消')
  assert.equal(t('chat.no_such_message', { n: 12 }), '群組裡還沒有第 12 則。')
  assert.equal(t('test.pair', { a: '甲', b: '乙' }), '甲與乙')
  assert.equal(t('test.pair', { a: '{b}', b: '$&' }), '{b}與$&')
  assert.equal(t('test.pair', { a: 0 }), '0與{b}')
  setLang('en')
  assert.equal(t('test.pair', { a: 'A', b: 'B' }), 'B and A')
  assert.equal(logs.length, 0)
})

test('#6517 單複數：英文 1 個用單數、其餘用複數，中文只有一種', () => {
  setLang('en')
  assert.deepEqual([0, 1, 2, '1'].map(count => t('accounts.count', { count })), ['0 accounts', '1 account', '2 accounts', '1 account'])
  setLang('zh-Hant')
  assert.deepEqual([0, 1, 2].map(count => t('accounts.count', { count })), ['0 個帳號', '1 個帳號', '2 個帳號'])
  assert.equal(logs.length, 0)
})

test('#6517 找不到鍵：顯示繁中那一份，同一個鍵一分鐘內只記一行', ctx => {
  ctx.mock.timers.enable({ apis: ['Date'], now: 1000 })
  setLang('en')
  for (let i = 0; i < 3; i++) assert.equal(t('test.zh_only', { name: '小明' }), '只有中文：小明')
  assert.equal(logs.length, 1)
  assert.ok(isAsnLog(logs[0]), '開頭要是 [ASN]，installUiLog 才會寫進 ui.log')
  assert.ok(formatUiLogLine('warn', logs[0]).endsWith('warn [ASN] 字串表找不到鍵：test.zh_only（en）'))
  assert.equal(t('test.zh_only_plural', { count: 1 }), '1 個')
  assert.equal(logs.length, 2, '不同的鍵各記一行')
  ctx.mock.timers.tick(INVOKE_LOG_DEDUP_MS)
  t('test.zh_only', { name: '小明' })
  assert.equal(logs.length, 3)
})

test('#6517 兩份都沒有的鍵：顯示鍵名，不是空白也不丟錯，一樣記一行', () => {
  assert.equal(t('test.nowhere'), 'test.nowhere')
  assert.equal(t('constructor'), 'constructor')
  assert.equal(logs.length, 2)
})

test('#6517 換語言後同一個鍵回另一種語言；寫在樣板裡會自己重畫', async () => {
  const m = mountComponent({ props: ['n'], setup: () => ({ t }), template: '<button :title="t(\'chat.no_such_message\', { n })">{{ t(\'common.cancel\') }}</button>' }, { n: 3 })
  try {
    const button = m.find('button')
    assert.deepEqual([button.textContent, button.title], ['取消', '群組裡還沒有第 3 則。'])
    setLang('en')
    assert.equal(t('common.cancel'), 'Cancel')
    await globalThis.Vue.nextTick()
    assert.deepEqual([button.textContent, button.title], ['Cancel', "Message 3 isn't in this group yet."])
    setLang('zh-Hant')
    await globalThis.Vue.nextTick()
    assert.equal(button.textContent, '取消')
  } finally { m.unmount() }
})
