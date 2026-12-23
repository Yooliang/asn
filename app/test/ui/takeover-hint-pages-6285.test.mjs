import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { SETTING_CATS } from '../../ui/lib/settings/settings-cats.mjs'
import { ADVANCED_TEXT, ADVANCED_VENDORS } from '../../ui/lib/settings/advanced.mjs'

const read = p => fs.readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const takeover = read('src-tauri/src/bridge/partner_ops/takeover.rs')
const hint = name => takeover.match(new RegExp(`^const ${name}: &str = "([^"]*)";$`, 'm'))?.[1] ?? ''
const panel = read('ui/lib/settings/settings-panel.mjs')

test('#6285 接手失敗的兩句不再指「啟動設定」，改指「進階設定 → Claude」', () => {
  for (const name of ['NO_PROFILE', 'NO_PROGRAM']) {
    const text = hint(name)
    assert.ok(text, name + ' 讀得到')
    assert.doesNotMatch(text, /→ 啟動設定/, name + ' 不再指啟動設定')
    assert.match(text, /設定 → 進階設定 → Claude/, name + ' 指進階設定的 Claude 頁')
  }
  assert.match(hint('NO_PROFILE'), /安裝 Claude/)
  assert.match(hint('NO_PROGRAM'), /按「重新檢查」/)
})

test('#6285 句子指的頁與按鈕真的在：設定有「進階設定」、裡面有 Claude 頁，頁上有重新檢查與安裝', () => {
  assert.ok(SETTING_CATS.some(c => c.key === 'advanced'), '設定有進階設定這一類')
  assert.equal(ADVANCED_TEXT.title, '進階設定')
  assert.ok(ADVANCED_VENDORS.some(v => v.key === 'claude' && v.title === 'Claude'), '進階設定裡有 Claude 頁')
  assert.ok(!SETTING_CATS.some(c => c.title === '啟動設定'), '啟動設定這一類已經不在')
  const tools = panel.slice(panel.indexOf('<template #tools="{ vendor }">'), panel.indexOf('<template #claude>'))
  assert.match(tools, /'重新檢查'/, '工具狀態那一段有「重新檢查」')
  assert.match(tools, /act\('launch-install-ask'/, '工具狀態那一段有安裝鈕')
})
