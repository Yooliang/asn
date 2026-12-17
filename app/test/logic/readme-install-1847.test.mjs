import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

const readme = fs.readFileSync(new URL('../../../README.md', import.meta.url), 'utf8')
const site = fs.readFileSync(new URL('../../../site_official/public/index.html', import.meta.url), 'utf8')

test('#1847 README 有「三分鐘裝起來」，下載入口與官網一致', () => {
  assert.match(readme, /## 三分鐘裝起來/)
  for (const link of ['https://myasn.app/#download', 'https://play.google.com/store/apps/details?id=tw.yooliang.asn', 'curl -fsSL https://www.myasn.app/install.sh | sh', 'https://demo.myasn.app/']) {
    assert.ok(readme.includes(link), `README 缺 ${link}`)
  }
  assert.ok(site.includes('play.google.com/store/apps/details?id=tw.yooliang.asn'), '官網 Android 連結變了，README 要跟著改')
  assert.ok(site.includes('https://www.myasn.app/install.sh'), '官網 install.sh 連結變了，README 要跟著改')
})

test('#1847 README 不再寫已過時的搬家未切換狀態', () => {
  assert.doesNotMatch(readme, /搬家進行中|尚未切換/)
})

test('#1847 README Linux 安裝第 3 步寫核准流程，不寫按「＋雲端代理」', () => {
  assert.match(readme, /短碼/)
  assert.match(readme, /核對短碼後核准/)
  assert.doesNotMatch(readme, /裝完在 App 的設備頁按「＋雲端代理」/)
})
