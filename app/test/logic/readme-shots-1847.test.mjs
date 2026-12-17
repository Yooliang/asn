import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

const root = new URL('../../../', import.meta.url)
const readme = fs.readFileSync(new URL('README.md', root), 'utf8')

// 沿用官網已公開的示範畫面圖（site_official/public/index.html 引用同一批），不另造圖
const shots = [
  'site_official/public/img/hero-desktop.webp',
  'site_official/public/img/hero-phone-list.webp',
  'site_official/public/img/shot-group.webp',
]

test('#1847 README 有畫面截圖段，圖檔路徑存在且有 alt 文字', () => {
  assert.match(readme, /## 畫面/)
  for (const shot of shots) {
    const m = readme.match(new RegExp(`!\\[([^\\]]+)\\]\\(${shot.replaceAll('/', '\\/')}\\)`))
    assert.ok(m, `README 缺截圖 ${shot}（或缺 alt 文字）`)
    assert.ok(m[1].trim().length >= 4, `${shot} 的 alt 文字太短`)
    assert.ok(fs.existsSync(new URL(shot, root)), `圖檔不存在：${shot}`)
  }
})
