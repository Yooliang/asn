// 「關於」頁（#1439）：電腦、手機讀同一份內容；連結網址、使用指引走 App 內頁。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { ABOUT_INTRO, ABOUT_ITEMS, ABOUT_LINKS, ABOUT_MAKER, aboutView, isAboutUrl } from '../ui/lib/about-info.mjs'
import { GUIDE_ENTRY_LABEL } from '../ui/lib/mobile-guides.mjs'; import { jsSource } from './helpers/js-module.mjs'

const read = p => readFileSync(new URL(p, import.meta.url), 'utf8')

test('內容：簡介、版本、設備名稱、出品', () => {
  const v = aboutView({ deviceName: '擁有者的筆電' })
  assert.match(v.intro, /Agent Sync Network/)
  assert.equal(v.intro, ABOUT_INTRO)
  assert.equal(v.deviceLine, '這台設備：擁有者的筆電')
  assert.equal(v.maker, ABOUT_MAKER); assert.match(ABOUT_MAKER, /Yooliang/)
  assert.equal(aboutView({ deviceName: '  ' }).deviceLine, '', '沒有名稱就不顯示那一行')
})

test('連結：外部網址只有官網、隱私權政策；版本紀錄與使用指引走 App 內頁', () => {
  assert.deepEqual(ABOUT_LINKS.map(l => [l.label, l.url]), [
    ['官網', 'https://asnmessenger.web.app/'],
    ['隱私權政策', 'https://asnmessenger.web.app/privacy'],
  ])
  assert.ok(ABOUT_LINKS.every(l => /^https:\/\//.test(l.url)))
  assert.deepEqual(aboutView().items.map(i => [i.label, i.kind]), [['官網', 'link'], ['版本紀錄', 'update'], ['隱私權政策', 'link'], [GUIDE_ENTRY_LABEL, 'guide']], '順序：官網、版本紀錄、隱私權政策、使用指引')
  assert.ok(ABOUT_ITEMS.filter(i => i.kind !== 'link').every(i => !i.url), '版本紀錄、使用指引沒有網址')
  assert.ok(isAboutUrl('https://asnmessenger.web.app/privacy')); assert.ok(isAboutUrl('https://asnmessenger.web.app/'))
  assert.ok(!isAboutUrl('https://asnmessenger.web.app/log'), '/log 不再放行'); assert.ok(!isAboutUrl('https://evil.example/')); assert.ok(!isAboutUrl('file:///c:/x'))
  for (const p of ['privacy.html']) assert.ok(existsSync(new URL(`../../../site/public/${p}`, import.meta.url)), `官網少了 ${p}`)
})

test('電腦、手機都讀同一份（不各寫一次）', () => {
  const desk = read('../ui/lib/settings-panel.mjs'), deskJs = read('../ui/list.js'), mob = jsSource('ui/m.js'), mobHtml = read('../ui/m.html')
  assert.match(desk, /from '\.\/about-info\.mjs'/); assert.match(mob, /from '\.\.?\/lib\/about-info\.mjs'/)
  assert.match(deskJs, /isAboutUrl/); assert.match(mob, /isAboutUrl/)
  for (const s of [desk, mob, mobHtml]) assert.ok(!s.includes('Agent Sync Network') && !s.includes('/log`') && !s.includes('web.app/log'), '文字與網址只寫在 about-info.mjs')
  // 連結列改由共用元件 AsnAboutPanel 畫（#1763 C1）：電腦在元件事件上接 act，手機接 openAboutLink；元件依 kind 送出 open-link／open-update／open-guide
  assert.match(desk, /@open-link="url => act\('open-link', url\)"/); assert.match(desk, /'open-update'/); assert.match(mobHtml, /@open-link="openAboutLink"/)
  assert.match(read('../ui/parts/about-panel.mjs'), /l\.kind === 'link'\) emit\('open-link', l\.url\)/)
  assert.match(deskJs, /case 'open-link':[^\n]*linkApi\.openLink\(value\)/); assert.match(mob, /isAboutUrl\(url\)\) openLink\(url\)\?\.catch\(/)   // 指令名在出口 openLink（#2106 ⑪）
})

test('使用指引、版本紀錄：開 App 內的頁，不開外部瀏覽器', () => {
  assert.match(read('../ui/lib/settings-panel.mjs'), /act\('open-update'\)[\s\S]*act\('open-guide'\)/)
  assert.match(read('../ui/list.js'), /case 'open-guide': await openPanel\('guide'/)
  assert.match(read('../ui/list.js'), /case 'open-update': await openPanel\('setting', 'update'\)/, '電腦：切到設定的更新類')
  const mh = read('../ui/m.html')
  assert.match(mh, /@open-update="openSetting\('update'\)"/, '手機：版本紀錄切到更新頁')
  assert.match(mh, /@open-guide="openGuides\(\)"/, '手機：使用指引開內頁')
  assert.match(read('../ui/parts/about-panel.mjs'), /@click="pick\(l\)"/)
})
