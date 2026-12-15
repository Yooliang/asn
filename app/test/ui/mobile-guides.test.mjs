// 手機版「使用指引」：篇目沿用電腦版（不複製內容）、每篇有手機適用標示、導覽、頁面不用 v-html。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { GUIDES, GUIDE_KEYS } from '../../ui/lib/settings/guides.mjs'
import { GUIDE_FIT, phoneGuide, phoneGuideList } from '../../ui/lib/mobile/mobile-guides.mjs'
import { normalizeNav, pageNav } from '../../ui/lib/mobile/mobile.mjs'
import { guidePage } from '../../ui/lib/mobile/mobile-fourth.mjs'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '../..')
const read = (...p) => fs.readFileSync(path.join(root, ...p), 'utf8').replace(/\r\n/g, '\n')

test('篇目：跟電腦版同一份（順序、標題、副標），每一篇都有手機適用標示', () => {
  const list = phoneGuideList()
  assert.deepEqual(list.map(g => g.key), GUIDE_KEYS)
  assert.deepEqual(list.map(g => g.title), GUIDES.map(g => g.title))
  assert.deepEqual(Object.keys(GUIDE_FIT).sort(), [...GUIDE_KEYS].sort(), '新增篇目時要決定它在手機上適不適用')
  for (const g of list) assert.ok(['desktop', 'part', 'phone'].includes(g.fit), g.key)
})

test('電腦才能做的篇目註明「電腦版功能」並說明原因；手機也能用的不亂標', () => {
  const by = Object.fromEntries(phoneGuideList().map(g => [g.key, g]))
  assert.equal(by.bridge.badge, '電腦版功能'); assert.ok(by.bridge.note.length > 10)
  assert.equal(by.cloud.badge, '部分是電腦版功能'); assert.ok(by.cloud.note.length > 10)   // #756：手機可以邀請雲端代理
  assert.match(by.start.badge, /電腦版/); assert.equal(by.groups.fit, 'phone'); assert.equal(by.faq.badge, '')
})

test('單篇：內容就是電腦版那一份（同一個物件），不存在的鍵回 null', () => {
  assert.equal(phoneGuide('faq').guide, GUIDES.find(g => g.key === 'faq'))
  assert.equal(phoneGuide('nope'), null)
  assert.equal(phoneGuide(undefined), null)
})

test('導覽：內頁（#461）；壞的篇目鍵退回篇目列表；舊記錄轉成內頁', () => {
  assert.deepEqual(guidePage(), { kind: 'guide', guide: '' })
  assert.deepEqual(guidePage('faq'), { kind: 'guide', guide: 'faq' })
  assert.deepEqual(guidePage('../x'), { kind: 'guide', guide: '' })
  assert.deepEqual(normalizeNav({ sheet: 'guide', guide: 'start' }), pageNav(guidePage('start')))
  assert.deepEqual(normalizeNav({ sheet: 'guide', guide: 5 }), pageNav(guidePage()))
})

test('頁面：指引是設定分頁的一個項目、是獨立的內頁有返回；內文只用文字插值，手機頁面不用 v-html 顯示指引', () => {
  const html = read('ui', 'pages/list/list.html')
  const sheet = /<section class="nf-host" v-if="fourthViewing"[\s\S]*?<\/section>/.exec(html)[0]
  assert.match(sheet, /<asn-phone-head v-else chat back :title="fourthTitle"[^>]*@back="fourthBack">/, '左上返回')
  assert.doesNotMatch(sheet, /v-html/, '指引頁不用 v-html')
  assert.match(sheet, /<asn-guide-page v-if="fourthPage && fourthPage\.kind === 'guide'" :guides="narrowSet\.guides" :open="narrowSet\.guideOpen" @pick="narrowSet\.pickGuide">/)
  const part = read('ui', 'parts/guide-page.mjs')
  assert.match(part, /<guide-doc :guide="open\.guide">/)
  assert.doesNotMatch(part, /v-html/, '指引元件不用 v-html')
  assert.match(read('ui', 'pages/list/list.js'), /app\.component\('guide-doc', GuideDoc\)/)
})
