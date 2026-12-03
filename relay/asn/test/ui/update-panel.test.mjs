// 「更新」頁共用元件 AsnUpdatePanel 與版本記錄 AsnReleaseLog（#1763 C2，U4）：電腦（split）與手機（stack）用同一個元件，畫面只搬不改。
// 守門：三張能力表 × 三套外觀都渲染得出來；網頁（shellSelfUpdate 是 false）更新項目不出現；updateItems 的結果跟 setting-needs／設定值清單的平台欄一致；
// Play 版與自行安裝版的分支照舊（判斷在 lib/update/play-update.mjs，殼只把 upd.enabled 傳成 selfInstall）；版本記錄照舊顯示、重試送事件；
// 兩個殼真的掛載確認版面（電腦 is-split、手機 is-stack）；舊的 chlog／m-rel／upd-status 樣式規則已從 style.css、mobile.css 刪掉，新規則只在 parts/update-panel.css。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { AsnReleaseLog, AsnUpdatePanel, updateItems } from '../../ui/parts/update-panel.mjs'
import { PLAY_BUTTON_LABEL, PLAY_LATEST_TEXT, PLAY_NOTICE_NOT_AUTO, playNewText, playUpdateView } from '../../ui/lib/update/play-update.mjs'
import { RETRY_LABEL, UNREADABLE_TEXT } from '../../ui/lib/update/releases.mjs'
import { settingNeeds } from '../../ui/lib/settings/setting-needs.mjs'
import { capsDesktop } from '../../ui/shells/caps-desktop.mjs'
import { capsAndroid } from '../../ui/shells/caps-android.mjs'
import { capsWeb } from '../../ui/shells/caps-web.mjs'
import { ATTRS_DESKTOP, ATTRS_ANDROID, ATTRS_WEB } from '../../ui/shells/platform-attrs.mjs'
import { mountComponent } from '../helpers/render.mjs'
import { COLS, colOf, parsePlatform, parseList } from '../settings-list-check.mjs'; import { jsSource } from '../helpers/js-module.mjs'

const read = p => fs.readFileSync(new URL(p, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const PLATFORMS = [['desktop', capsDesktop, ATTRS_DESKTOP, COLS.desktop], ['android', capsAndroid, ATTRS_ANDROID, COLS.mobile], ['web', capsWeb, ATTRS_WEB, COLS.web]]
const SKINS = ['aero', 'modern', 'line']
const TOKENS = ['autoCheck', 'check-update']
const STATUS = { tone: 'ok', head: '已是最新版', lines: ['目前版本 9.9.9'] }
const LOG = [{ version: '9.9.9', date: '2026-11-29', tag: 'current', lines: ['甲', '乙'] }, { version: '9.9.8', date: '', tag: '', lines: ['丙'] }]
const upProps = (caps, attrs, extra = {}) => ({ items: updateItems(caps), layout: attrs.layout, autoCheck: true, status: STATUS, ...extra })

// ---- 渲染：三張能力表 × 三套外觀 ----
for (const [pname, caps, attrs] of PLATFORMS) {
  for (const skin of SKINS) {
    test(`AsnUpdatePanel／AsnReleaseLog 在 ${pname} × ${skin} 都能渲染；項目照 updateItems（網頁沒有）`, () => {
      const items = updateItems(caps)
      const m = mountComponent(AsnUpdatePanel, upProps(caps, attrs))
      const l = mountComponent(AsnReleaseLog, { log: LOG, layout: attrs.layout })
      try {
        m.document.documentElement.setAttribute('data-skin', skin)
        assert.equal(m.findAll('input[type="checkbox"]').length, items.some(i => i.kind === 'toggle') ? 1 : 0)
        assert.equal(m.findAll('button').length, items.some(i => i.kind === 'check') ? 1 : 0)
        if (items.length) assert.ok(m.find(attrs.layout === 'stack' ? '.is-stack' : '.is-split'), '版面類別跟著 layout')
        assert.equal(l.findAll('article').length, 2)
        assert.deepEqual(l.findAll('li').map(x => x.textContent), ['甲', '乙', '丙'])
        assert.ok(l.container.textContent.includes('版本更新記錄'))
      } finally { m.unmount(); l.unmount() }
    })
  }
}

test('網頁（shellSelfUpdate 是 false）：updateItems 是空的，兩種版面都不畫任何更新項目', () => {
  assert.equal(capsWeb.shellSelfUpdate, false)
  assert.deepEqual(updateItems(capsWeb), [])
  assert.deepEqual(updateItems(capsWeb, { selfInstall: false }), [])
  assert.deepEqual(updateItems(undefined), [])
  for (const layout of ['split', 'stack']) {
    const m = mountComponent(AsnUpdatePanel, { items: updateItems(capsWeb), layout, autoCheck: true, status: STATUS, play: { kind: 'new', version: '9.9.9' } })
    try { assert.equal(m.findAll('input, button, p, label, section, div').length, 0, `${layout}：網頁什麼都不畫`) } finally { m.unmount() }
  }
})

test('文字與順序照搬家前：電腦「自動檢查更新」→「立即檢查」→ 狀態；手機「自動檢查新版本」→「檢查更新」', () => {
  const d = mountComponent(AsnUpdatePanel, upProps(capsDesktop, ATTRS_DESKTOP))
  try {
    assert.equal(d.find('label.chk span').textContent, '自動檢查更新')
    assert.equal(d.find('input[aria-label="自動檢查更新"]').checked, true)
    assert.equal(d.findAll('.upd-row > *').length, 2)
    assert.equal(d.find('.upd-row button').textContent.trim(), '立即檢查')
    assert.equal(d.find('.upd-status b').textContent, '已是最新版')
    assert.equal(d.find('.upd-status.tone-ok').getAttribute('role'), 'status')
    assert.equal(d.find('section').getAttribute('aria-label'), '更新')
  } finally { d.unmount() }
  const s = mountComponent(AsnUpdatePanel, { items: updateItems(capsAndroid), layout: 'stack', autoCheck: false, manual: '目前已是最新版。' })
  try {
    assert.equal(s.find('label.m-check').textContent.trim(), '自動檢查新版本')
    assert.equal(s.find('input').checked, false)
    assert.equal(s.find('input').hasAttribute('checked'), false, '手機原本是 v-model，不會有 HTML 的 checked 屬性（:checked 會多寫一個）')
    assert.equal(s.find('button').textContent.trim(), '檢查更新')
    assert.equal(s.find('p.m-note').textContent, '目前已是最新版。')
    assert.equal(s.find('p.m-note').getAttribute('role'), 'status')
    assert.ok(s.find('.m-card.m-form.is-stack'))
  } finally { s.unmount() }
})

test('按鈕與勾選送對的事件：toggle 帶勾選後的值、check 不帶值；檢查中（手機寫「檢查中…」）或安裝下載中變灰', async () => {
  for (const [caps, attrs] of [[capsDesktop, ATTRS_DESKTOP], [capsAndroid, ATTRS_ANDROID]]) {
    const m = mountComponent(AsnUpdatePanel, upProps(caps, attrs))
    try {
      await m.trigger(m.find('input'), 'change', { checked: false })
      await m.trigger(m.find('button'), 'click')
      assert.deepEqual(m.emitted('toggle'), [[false]])
      assert.equal(m.emitted('check').length, 1)
    } finally { m.unmount() }
    for (const extra of [{ checking: true }, { busy: true }]) {
      const b = mountComponent(AsnUpdatePanel, upProps(caps, attrs, extra))
      try {
        assert.equal(b.find('button').disabled, true, JSON.stringify(extra))
        if (extra.checking && attrs.layout === 'stack') assert.equal(b.find('button').textContent.trim(), '檢查中…')
        await b.trigger(b.find('button'), 'click')
        assert.equal((b.emitted('check') ?? []).length, 0, '變灰就不送')
      } finally { b.unmount() }
    }
  }
})

// ---- Play 版與自行安裝版的分支（照舊）----
const ROWS = v => [{ version: v, date: '', lines: [], platforms: ['官網', 'Play'] }]
const playMount = play => mountComponent(AsnUpdatePanel, { items: updateItems(capsAndroid, { selfInstall: false }), layout: 'stack', autoCheck: true, manual: '不該出現', play })

test('Play 版（selfInstall false）：不畫勾選與檢查，只有 Play 的說明；有新版＝新版本字樣＋到 Play 商店更新；已是最新；讀不到維持原句', async () => {
  assert.deepEqual(updateItems(capsAndroid, { selfInstall: false }).map(i => i.kind), ['play'])
  const nw = playMount(playUpdateView({ phase: 'ok', entries: ROWS('0.2.14') }, '0.2.10'))
  try {
    assert.equal(nw.findAll('input').length, 0)
    assert.equal(nw.find('p.m-note').textContent, playNewText('0.2.14'))
    assert.equal(nw.find('p.m-note').getAttribute('role'), 'status')
    assert.equal(nw.findAll('button').length, 1)
    assert.equal(nw.find('button').textContent.trim(), PLAY_BUTTON_LABEL)
    assert.ok(!nw.container.textContent.includes('不該出現'), 'Play 版不顯示手動檢查的結果句')
    await nw.trigger(nw.find('button'), 'click')
    assert.equal(nw.emitted('open-play').length, 1)
  } finally { nw.unmount() }
  const latest = playMount(playUpdateView({ phase: 'ok', entries: ROWS('0.2.10') }, '0.2.10'))
  try { assert.equal(latest.find('p.m-note').textContent, PLAY_LATEST_TEXT); assert.equal(latest.find('p.m-note').getAttribute('role'), 'status'); assert.equal(latest.findAll('button').length, 0) } finally { latest.unmount() }
  for (const rel of [{ phase: 'error', entries: [] }, { phase: 'ok', entries: [] }, undefined]) {
    const u = playMount(playUpdateView(rel, '0.2.10'))
    try { assert.equal(u.findAll('p').length, 1); assert.equal(u.find('p').textContent, PLAY_NOTICE_NOT_AUTO); assert.equal(u.find('p').getAttribute('role'), null); assert.equal(u.findAll('button').length, 0) } finally { u.unmount() }
  }
})

test('自行安裝版（selfInstall 預設 true）：不管 play 傳什麼，都不畫 Play 的字', () => {
  const m = mountComponent(AsnUpdatePanel, { items: updateItems(capsAndroid), layout: 'stack', autoCheck: true, play: { kind: 'new', version: '9.9.9' } })
  try { assert.ok(!m.container.textContent.includes(PLAY_BUTTON_LABEL) && !m.container.textContent.includes(PLAY_NOTICE_NOT_AUTO) && !m.container.textContent.includes('有新版本')) } finally { m.unmount() }
})

// ---- 版本記錄 ----
test('版本記錄：電腦有「目前版本」「可更新」標籤與日期；手機只有「目前版本」與日期；沒資料時顯示一句話，讀失敗才有重試', async () => {
  const log = [{ version: '9.9.9', date: '2026-11-29', tag: 'update', lines: ['新'] }, { version: '9.9.8', date: '2026-11-28', tag: 'current', lines: [] }]
  const d = mountComponent(AsnReleaseLog, { log, layout: 'split' })
  try {
    assert.deepEqual(d.findAll('.asn-update-log-tag').map(x => x.textContent), ['可更新', '目前版本'])
    assert.deepEqual(d.findAll('time').map(x => x.textContent), ['2026-11-29', '2026-11-28'])
    assert.ok(d.find('article.update') && d.find('article.current'), '電腦的條目帶 tag 當 class')
    assert.equal(d.find('p'), null)
  } finally { d.unmount() }
  const s = mountComponent(AsnReleaseLog, { log, layout: 'stack' })
  try {
    assert.deepEqual(s.findAll('.asn-update-log-tag').map(x => x.textContent), ['目前版本'])
    assert.deepEqual(s.findAll('.asn-update-log-date').map(x => x.textContent), ['2026-11-29', '2026-11-28'])
    assert.ok(s.find('.m-card.m-form.is-stack'))
  } finally { s.unmount() }
  for (const layout of ['split', 'stack']) {
    const m = mountComponent(AsnReleaseLog, { log: [], note: UNREADABLE_TEXT, retry: true, layout })
    try {
      assert.equal(m.find('p').textContent.replace(RETRY_LABEL, ''), UNREADABLE_TEXT)
      assert.equal(m.find('p').getAttribute('role'), 'status')
      const btn = m.findByText(RETRY_LABEL, 'button')
      assert.ok(btn)
      await m.trigger(btn, 'click')
      assert.equal(m.emitted('retry').length, 1)
    } finally { m.unmount() }
    const n = mountComponent(AsnReleaseLog, { log: [], note: '還沒有版本紀錄。', retry: false, layout })
    try { assert.equal(n.findAll('button').length, 0) } finally { n.unmount() }
  }
})

// ---- updateItems 跟 setting-needs／設定值清單一致；沒有新增能力 ----
test('updateItems 的每一項，在三張能力表下有沒有，跟 setting-needs 的 needs 一致（自動檢查與檢查都掛 shellSelfUpdate）', () => {
  for (const t of TOKENS) assert.deepEqual(settingNeeds(t), ['shellSelfUpdate'], `${t} 掛在 shellSelfUpdate`)
  for (const [pname, caps] of PLATFORMS) {
    const got = new Set(updateItems(caps).map(i => i.token))
    for (const t of TOKENS) assert.equal(got.has(t), settingNeeds(t).every(n => caps[n] === true), `${pname}：${t}`)
    for (const t of got) assert.ok(TOKENS.includes(t), `${pname}：多出沒對照的項目 ${t}`)
  }
})

test('updateItems 的每一項，在三張能力表下有沒有，跟設定值清單「更新」那兩列的平台欄一致', () => {
  const rows = parseList(read('../../../../docs/設定值清單.md'))
  for (const t of TOKENS) {
    const row = rows.find(r => r.tokens.includes(t))
    assert.ok(row, `清單裡找不到 ${t}`)
    for (const [pname, caps, , col] of PLATFORMS) {
      const p = parsePlatform(colOf(row, col))
      assert.ok(p.ok, `${t} ${pname} 欄看不懂`)
      assert.equal(updateItems(caps).some(i => i.token === t), p.has, `${pname}：${t} 清單寫${p.has ? '有' : '無'}`)
    }
  }
})

test('沒有新增能力名稱：三張表都是 17 個（#2627 加了 biometric、qrShow、qrScan），更新用的是既有的 shellSelfUpdate；Play 的分支不是能力（執行時才知道）', () => {
  for (const c of [capsDesktop, capsAndroid, capsWeb]) assert.equal(Object.keys(c).length, 17)
  assert.deepEqual([capsDesktop.shellSelfUpdate, capsAndroid.shellSelfUpdate, capsWeb.shellSelfUpdate], [true, true, false])
  assert.ok(!Object.keys(capsAndroid).some(k => /play|store|selfUpdate$/i.test(k) && k !== 'shellSelfUpdate'))
  assert.match(jsSource('ui/pages/m/m.js'), /updateItems\(capsAndroid, \{ selfInstall: !!upd\.enabled \}\)/, '手機把外殼執行時的 selfUpdateEnabled（upd.enabled）傳成 selfInstall')
})

// ---- 版面接線：手機一定畫 stack、電腦一定畫 split；元件預設是 split，所以手機漏傳 :layout 會靜默畫成電腦版面 ----
test('版面接線：電腦殼真的掛載，「更新」與版本記錄都畫成 split（is-split）', async () => {
  const { SettingsPanel } = await import('../../ui/lib/settings/settings-panel.mjs')
  const m = mountComponent(SettingsPanel, { st: { autoCheck: true, upd: { checking: false, installing: false, status: STATUS }, log: LOG, logNote: '', logRetry: false }, catKey: 'update' })
  try {
    assert.ok(m.find('section.asn-update-card.is-split'), '電腦的更新卡要帶 is-split')
    assert.ok(m.find('section.asn-update-log.is-split'), '電腦的版本記錄要帶 is-split')
    assert.equal(m.find('.is-stack'), null)
    assert.equal(m.findAll('.m-card').length, 0)
    assert.equal(m.findAll('article.asn-update-log-item.is-split').length, 2)
  } finally { m.unmount() }
})

const TAG_PANEL = read('../../ui/pages/m/m.html').match(/<asn-update-panel\s[^>]*>/)?.[0]
const TAG_LOG = read('../../ui/pages/m/m.html').match(/<asn-release-log\s[^>]*>/)?.[0]

// 用 m.html 裡真的那兩行標籤當樣板；updateList、setAutoUpdate 從 m.js 原始碼取出來照原樣執行，殼的接線改壞測試會紅
function hostFor(updEnabled, rel = { phase: 'ok', entries: [] }) {
  const js = jsSource('ui/pages/m/m.js')
  const listSrc = /const (updateList = computed\([^\n]*?\)\)), updateLayout = (\w+)\.layout/.exec(js)
  const setSrc = /const (setAutoUpdate = [^\n]*)/.exec(js)?.[1]
  assert.ok(listSrc && setSrc, 'm.js 找不到 updateList／updateLayout／setAutoUpdate')
  const calls = []
  const Host = {
    components: { AsnUpdatePanel, AsnReleaseLog },
    setup() {
      const { reactive, computed } = globalThis.Vue
      const upd = reactive({ enabled: updEnabled, checking: false, phase: 'idle', manual: '' })
      const prefs = reactive({ autoUpdate: true })
      const playView = playUpdateView(rel, '0.2.10')
      const updateList = new Function('computed', 'updateItems', 'capsAndroid', 'upd', `${listSrc[1]}; return updateList`)(computed, updateItems, capsAndroid, upd)
      const updateLayout = { ATTRS_ANDROID }[listSrc[2]].layout
      const setAutoUpdate = new Function('prefs', `const ${setSrc}; return setAutoUpdate`)(prefs)
      return { upd, prefs, playView, updateList, updateLayout, setAutoUpdate, relLog: LOG, relNote: '', rel: { phase: 'ok' }, checkUpdate: () => calls.push('check'), openPlay: () => calls.push('play'), loadRel: () => calls.push('retry') }
    },
    template: `<div>${TAG_PANEL.replace(/>$/, '>')}</asn-update-panel>${TAG_LOG}</asn-release-log></div>`,
  }
  return { Host, calls }
}

test('版面接線：手機殼把 ATTRS_ANDROID.layout（stack）傳給兩個元件；用殼裡同一份接線真的掛載，畫出 is-stack', () => {
  const js = jsSource('ui/pages/m/m.js')
  assert.ok(TAG_PANEL && TAG_LOG, 'm.html 找不到 asn-update-panel／asn-release-log')
  assert.match(TAG_PANEL, /\s:layout="updateLayout"/, '手機要傳 :layout（元件預設是 split，沒傳會畫成電腦版面）')
  assert.match(TAG_LOG, /\s:layout="updateLayout"/)
  assert.equal(/\bupdateLayout = (\w+)\.layout\b/.exec(js)?.[1], 'ATTRS_ANDROID', 'm.js 的 updateLayout 要取自 ATTRS_ANDROID')
  assert.match(js, /import \{[^}]*\bATTRS_ANDROID\b[^}]*\} from '\.\.\/\.\.\/shells\/platform-attrs\.mjs'/)
  assert.equal(ATTRS_ANDROID.layout, 'stack')
  for (const enabled of [true, false]) {
    const { Host } = hostFor(enabled)
    const m = mountComponent(Host)
    try {
      assert.ok(m.find('.asn-update-card.is-stack'), `手機的更新卡要帶 is-stack（自行安裝 ${enabled}）`)
      assert.ok(m.find('.asn-update-log.is-stack'), '手機的版本記錄要帶 is-stack')
      assert.equal(m.find('.is-split'), null)
      assert.equal(m.findAll('section').length, 0)
    } finally { m.unmount() }
  }
})

test('殼裡的接線（手機）：自行安裝版有勾選與檢查更新，按了改 prefs.autoUpdate、呼叫 checkUpdate；Play 版只有說明（有新版時按鈕呼叫 openPlay）；版本記錄重試呼叫 loadRel', async () => {
  const a = hostFor(true)
  const m = mountComponent(a.Host)
  try {
    assert.equal(m.findAll('input').length, 1)
    await m.trigger(m.find('input'), 'change', { checked: false })
    assert.equal(m.find('input').checked, false)
    await m.trigger(m.findByText('檢查更新', 'button'), 'click')
    assert.deepEqual(a.calls, ['check'])
  } finally { m.unmount() }
  const p = hostFor(false, { phase: 'ok', entries: ROWS('0.2.14') })
  const n = mountComponent(p.Host)
  try {
    assert.equal(n.findAll('input').length, 0)
    assert.equal(n.find('.asn-update-card p.m-note').textContent, playNewText('0.2.14'))
    await n.trigger(n.findByText(PLAY_BUTTON_LABEL, 'button'), 'click')
    assert.deepEqual(p.calls, ['play'])
  } finally { n.unmount() }
})

// ---- 舊樣式已刪、新樣式只在一個檔 ----
test('舊的 chlog／m-rel／upd-status 樣式規則已從 style.css、mobile.css、三套外觀刪掉，新規則只在 parts/update-panel.css；模板不再用舊 class', () => {
  const OLD = /\.chlog|\.m-rel\b|\.m-rel-|\.upd-status|\.upd-card/
  for (const f of ['themes/base/style.css', 'parts/style-shell.css', 'parts/style-chat-media.css', 'parts/style-settings.css', 'themes/base/mobile.css', 'themes/modern/modern.css', 'themes/line/line.css', 'themes/shared/skin-common.css', 'themes/base/group.css', 'themes/base/kit.css']) assert.ok(!OLD.test(read(`../../ui/${f}`)), `${f} 還有舊的更新規則`)
  const css = read('../../ui/parts/update-panel.css')
  for (const sel of ['.asn-update-log.is-split', '.asn-update-log-item:where(.is-split)', '.asn-update-log-item.current:where(.is-split)', '.asn-update-log-item.update:where(.is-split)', '.asn-update-log-tag.upd:where(.is-split)', '.upd-status', '.upd-status.tone-ok b', '.upd-status.tone-new b', '.upd-status.tone-err b', '.asn-update-log:where(.is-stack)', '.asn-update-log-item:where(.is-stack)', '.asn-update-log-tag:where(.is-stack),.asn-update-log-date:where(.is-stack)']) assert.ok(css.includes(sel), `update-panel.css 少了 ${sel}`)
  const html = read('../../ui/pages/m/m.html'), panel = read('../../ui/lib/settings/settings-panel.mjs')
  assert.doesNotMatch(html + panel, /\bchlog\b|chlog-item|m-rel\b|m-rel-item|upd-card/, '殼的模板不再寫舊的更新 class')
  // 載入位置：電腦頁在 style.css 之後、手機頁在 mobile.css 之後（維持原本跟其他規則的先後）
  for (const f of ['pages/list/list.html', 'pages/panel/panel.html']) { const h = read(`../../ui/${f}`); assert.ok(h.indexOf('href="../../themes/base/style.css"') < h.indexOf('href="../../parts/update-panel.css"') && h.indexOf('href="../../parts/update-panel.css"') < h.indexOf('href="../../themes/shared/skin-common.css"'), f) }
  assert.ok(html.indexOf('href="../../themes/base/mobile.css"') < html.indexOf('href="../../parts/update-panel.css"') && html.indexOf('href="../../parts/update-panel.css"') < html.indexOf('href="../../themes/base/group.css"'))
})
