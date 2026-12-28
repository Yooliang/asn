import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

// #8608：官網首頁兩處「網頁版」要連到正式網頁版，不能退回灰色「即將推出」。
const html = fs.readFileSync(new URL('../../../site_official/public/index.html', import.meta.url), 'utf8')
const css = fs.readFileSync(new URL('../../../site_official/public/home.css', import.meta.url), 'utf8')

test('#8608 官網兩處網頁版按鈕都連到正式網頁版', () => {
  const links = html.match(/<a class="btn line" href="https:\/\/web\.myasn\.app\/">網頁版<\/a>/g) ?? []
  assert.equal(links.length, 2, '上方與下方按鈕列各一顆可點的網頁版按鈕')
  assert.ok(!html.includes('即將推出'), '不再寫「即將推出」')
  assert.ok(!html.includes('btn soon'), '不再有不能點的灰色按鈕')
  assert.ok(!css.includes('.btn.soon'), 'soon 樣式已無人用，一併清掉')
})
