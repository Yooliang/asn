// 「關於」頁共用元件 AsnAboutPanel（#1763 C1，U3）：電腦（split）與手機（stack）用同一個元件，畫面只搬不改。
// 守門：三種平台 × 三種外觀都渲染得出來、每一行都在、按了送對的事件；「檢視記錄」有沒有由設定值清單 open-ui-log 那一列決定（不是 caps）；
// 舊的 about 樣式規則已從 style.css／mobile.css／三套外觀刪掉。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { AsnAboutPanel } from '../../ui/parts/about-panel.mjs'
import { ABOUT_ITEMS, ABOUT_LOG_VIEWER, aboutView } from '../../ui/lib/update/about-info.mjs'
import { capsDesktop } from '../../ui/shells/caps-desktop.mjs'
import { capsAndroid } from '../../ui/shells/caps-android.mjs'
import { capsWeb } from '../../ui/shells/caps-web.mjs'
import { ATTRS_DESKTOP, ATTRS_ANDROID, ATTRS_WEB } from '../../ui/shells/platform-attrs.mjs'
import { mountComponent, assertNoEl } from '../helpers/render.mjs'
import { COLS, colOf, parsePlatform, parseList } from '../settings-list-check.mjs'; import { jsSource } from '../helpers/js-module.mjs'

const read = p => fs.readFileSync(new URL(p, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const PLATFORMS = [['desktop', capsDesktop, ATTRS_DESKTOP], ['android', capsAndroid, ATTRS_ANDROID], ['web', capsWeb, ATTRS_WEB]]
const SKINS = ['aero', 'modern', 'line']
const about = aboutView({ deviceName: '測試筆電' })
const props = (attrs, extra = {}) => ({ about, version: '9.9.9', layout: attrs.layout, showLogViewer: false, ...extra })

for (const [pname, caps, attrs] of PLATFORMS) {
  for (const skin of SKINS) {
    test(`AsnAboutPanel 在 ${pname} × ${skin} 都能渲染，簡介、版本、設備名稱、連結、出品都在`, () => {
      assert.ok(caps)
      const m = mountComponent(AsnAboutPanel, props(attrs))
      try {
        m.document.documentElement.setAttribute('data-skin', skin)
        const text = m.container.textContent
        assert.ok(text.includes(about.intro), '簡介')
        assert.ok(text.includes('版本 9.9.9'), '版本號')
        assert.ok(text.includes('這台設備：測試筆電'), '設備名稱')
        assert.ok(text.includes(about.maker), '出品')
        const labels = m.findAll(`[class*="asn-about-"] button, button[class*="asn-about-"]`).map(b => b.textContent.replace(/[↗▸]/g, '').trim())
        assert.deepEqual(labels.filter(Boolean), ABOUT_ITEMS.map(i => i.label), '連結照順序')
        assert.ok(m.find(attrs.layout === 'stack' ? '.asn-about-intro.is-stack' : '.asn-about-intro.is-split'), '版面類別跟著 layout')
      } finally { m.unmount() }
    })
  }
}

test('split（電腦）：連結一排按鈕；stack（手機）：一列一列、外部連結帶 ↗、其他帶 ▸', () => {
  const d = mountComponent(AsnAboutPanel, props(ATTRS_DESKTOP))
  try { assert.equal(d.findAll('.upd-row button').length, 4); assert.equal(d.findAll('.m-row-btn').length, 0) } finally { d.unmount() }
  const s = mountComponent(AsnAboutPanel, props(ATTRS_ANDROID))
  try {
    assert.equal(s.findAll('.m-row-btn').length, 4)
    assert.deepEqual(s.findAll('.m-caret').map(c => c.textContent), ['↗', '▸', '↗', '▸'])
    assert.equal(s.findAll('.upd-row').length, 0)
  } finally { s.unmount() }
})

test('設備名稱是空的就不顯示那一行', () => {
  for (const attrs of [ATTRS_DESKTOP, ATTRS_ANDROID]) {
    const m = mountComponent(AsnAboutPanel, { ...props(attrs), about: aboutView({ deviceName: ' ' }) })
    try { assert.ok(!m.container.textContent.includes('這台設備')) } finally { m.unmount() }
  }
})

test('按連結送對的事件：外部連結交出網址、版本紀錄與使用指引只送事件名（兩種版面一樣）', async () => {
  for (const attrs of [ATTRS_DESKTOP, ATTRS_ANDROID]) {
    const m = mountComponent(AsnAboutPanel, props(attrs))
    try {
      for (const it of ABOUT_ITEMS) await m.trigger(m.find(`button.asn-about-${it.key}`), 'click')
      assert.deepEqual(m.emitted('open-link'), [[ABOUT_ITEMS[0].url], [ABOUT_ITEMS[2].url]])
      assert.equal(m.emitted('open-update').length, 1)
      assert.equal(m.emitted('open-guide').length, 1)
      assert.equal(m.emitted('open-log').length, 0)
    } finally { m.unmount() }
  }
})

test('「記錄」卡：showLogViewer 為 true 才顯示，按了送 open-log，結果提示照 logMsg；預設不顯示', async () => {
  const off = mountComponent(AsnAboutPanel, props(ATTRS_DESKTOP))
  try { assert.ok(!off.container.textContent.includes('檢視記錄')); assert.ok(!off.container.textContent.includes('出問題時可以看這份記錄')) } finally { off.unmount() }
  const on = mountComponent(AsnAboutPanel, props(ATTRS_DESKTOP, { showLogViewer: true, logMsg: '記錄檔打不開' }))
  try {
    const t = on.container.textContent
    assert.ok(t.includes('記錄') && t.includes('出問題時可以看這份記錄') && t.includes('檢視記錄'))
    assert.equal(on.find('[role="status"]').textContent, '記錄檔打不開')
    await on.trigger(on.findByText('檢視記錄'), 'click')
    assert.equal(on.emitted('open-log').length, 1)
  } finally { on.unmount() }
  const noMsg = mountComponent(AsnAboutPanel, props(ATTRS_DESKTOP, { showLogViewer: true }))
  try { assertNoEl(noMsg, '[role="status"]') } finally { noMsg.unmount() }
})

// ---- 「檢視記錄」有沒有，照設定值清單 ----
test('設定值清單 open-ui-log 那一列：電腦欄「有」、手機欄「無（未做）」；殼傳的 ABOUT_LOG_VIEWER 要跟清單一致', () => {
  const row = parseList(read('../../../docs/設定值清單.md')).find(r => r.tokens.includes('open-ui-log'))
  assert.ok(row, '清單裡找不到 open-ui-log')
  const desk = parsePlatform(colOf(row, COLS.desktop)), mob = parsePlatform(colOf(row, COLS.mobile))
  assert.ok(desk.ok && mob.ok)
  assert.equal(ABOUT_LOG_VIEWER.desktop, desk.has, '電腦：清單寫有，就要傳 true')
  assert.equal(ABOUT_LOG_VIEWER.mobile, mob.has, '手機：清單寫無（未做），就要傳 false；清單改成有，這裡也要改')
  assert.equal(mob.kind, 'todo', '手機沒有是「未做」不是「平台做不到」，所以不放 caps')
})

test('兩個殼都把 ABOUT_LOG_VIEWER 的值傳給元件（不寫死、不看 caps）', () => {
  assert.match(read('../../ui/lib/settings/settings-panel.mjs'), /aboutLogViewer = props\.phone \? ABOUT_LOG_VIEWER\.mobile : ABOUT_LOG_VIEWER\.desktop/)
  assert.match(read('../../ui/lib/settings/settings-panel.mjs'), /:show-log-viewer="aboutLogViewer"/)
  assert.match(read('../../ui/lib/settings/settings-panel.mjs'), /@open-log="act\('open-ui-log'\)"/)
  assert.match(jsSource('ui/pages/m/m.js'), /aboutLogViewer = ABOUT_LOG_VIEWER\.mobile/)
  assert.match(read('../../ui/pages/m/m.html'), /<asn-about-panel [^>]*:show-log-viewer="aboutLogViewer"/)
  assert.ok(!/logViewer/.test(read('../../ui/shells/caps-desktop.mjs') + read('../../ui/shells/caps-android.mjs') + read('../../ui/shells/caps-web.mjs')), 'logViewer 不是能力')
})

// ---- 版面接線（#2455 二審）：手機一定畫 stack、電腦一定畫 split；元件預設是 split，所以手機漏傳 :layout 會靜默畫成電腦版面 ----
test('版面接線：電腦殼真的掛載，「關於」畫成 split（is-split）', async () => {
  const { SettingsPanel } = await import('../../ui/lib/settings/settings-panel.mjs')
  const m = mountComponent(SettingsPanel, { st: { version: '9.9.9' }, catKey: 'about' })
  try {
    assert.ok(m.find('.asn-about-intro.is-split'), '電腦的關於要帶 is-split')
    assertNoEl(m, '.is-stack')
    assert.equal(m.findAll('.m-row-btn').length, 0)
  } finally { m.unmount() }
  assert.match(read('../../ui/lib/settings/settings-panel.mjs'), /aboutLayout = panelLayout/)
  assert.match(read('../../ui/lib/settings/settings-panel.mjs'), /layout: \{ type: String, default: ATTRS_DESKTOP\.layout \}/, '沒傳版面就是電腦的 split')
  assert.match(read('../../ui/lib/settings/settings-panel.mjs'), /<asn-about-panel [^>]*:layout="aboutLayout"/)
  assert.equal(ATTRS_DESKTOP.layout, 'split')
})

test('版面接線：手機殼把 ATTRS_ANDROID.layout（stack）傳給元件；用同一個值真的掛載，畫出 is-stack 與一列一列的連結', () => {
  const html = read('../../ui/pages/m/m.html'), js = jsSource('ui/pages/m/m.js')
  const tag = /<asn-about-panel\s[^>]*>/.exec(html)?.[0]
  assert.ok(tag, 'm.html 找不到 asn-about-panel')
  assert.match(tag, /\s:layout="aboutLayout"/, '手機要傳 :layout（元件預設是 split，沒傳會畫成電腦版面）')
  const src = /\baboutLayout = (\w+)\.layout\b/.exec(js)?.[1]
  assert.equal(src, 'ATTRS_ANDROID', 'm.js 的 aboutLayout 要取自 ATTRS_ANDROID')
  assert.match(js, /import \{[^}]*\bATTRS_ANDROID\b[^}]*\} from '\.\.\/\.\.\/shells\/platform-attrs\.mjs'/, 'ATTRS_ANDROID 來自 platform-attrs')
  assert.equal(ATTRS_ANDROID.layout, 'stack')
  const m = mountComponent(AsnAboutPanel, props({ layout: ATTRS_ANDROID.layout }))
  try {
    assert.ok(m.find('.asn-about-intro.is-stack'), '手機的關於要帶 is-stack')
    assert.equal(m.findAll('.m-row-btn').length, 4)
    assertNoEl(m, '.is-split')
  } finally { m.unmount() }
})

// ---- 舊樣式已刪、新樣式只在一個檔 ----
test('舊的 about 樣式規則已從 style.css、mobile.css、modern.css、line.css、skin-common.css 刪掉，新規則只在 parts/about-panel.css', () => {
  const OLD = /\.ver-line|\.about-(intro|device|maker|links)|\.m-about(-|\b)/
  for (const f of ['themes/base/style.css', 'parts/style-shell.css', 'parts/style-chat-media.css', 'parts/style-settings.css', 'themes/base/mobile.css', 'themes/modern/modern.css', 'themes/line/line.css', 'themes/shared/skin-common.css', 'themes/base/group.css', 'themes/base/kit.css']) assert.ok(!OLD.test(read(`../../ui/${f}`)), `${f} 還有舊的 about 規則`)
  const css = read('../../ui/parts/about-panel.css')
  for (const sel of ['.asn-about-ver.is-split', '.asn-about-intro.is-split', '.asn-about-device.is-split', '.asn-about-maker.is-split', '.asn-about-links.is-split', '.asn-about-intro:where(.is-stack)', '.asn-about-links:where(.is-stack)', '.asn-about-maker:where(.is-stack)']) assert.ok(css.includes(sel), `about-panel.css 少了 ${sel}`)
  // 載入位置：電腦頁在 style.css 之後、手機頁在 mobile.css 之後（維持原本跟其他規則的先後）
  for (const f of ['pages/list/list.html', 'pages/panel/panel.html']) { const h = read(`../../ui/${f}`); assert.ok(h.indexOf('href="../../themes/base/style.css"') < h.indexOf('href="../../parts/about-panel.css"') && h.indexOf('href="../../parts/about-panel.css"') < h.indexOf('href="../../themes/shared/skin-common.css"'), f) }
  const m = read('../../ui/pages/m/m.html'); assert.ok(m.indexOf('href="../../themes/base/mobile.css"') < m.indexOf('href="../../parts/about-panel.css"') && m.indexOf('href="../../parts/about-panel.css"') < m.indexOf('href="../../themes/base/group.css"'))
})
