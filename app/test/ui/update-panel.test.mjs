// 「更新」頁共用元件 AsnUpdatePanel 與版本記錄 AsnReleaseLog（#1763 C2，U4）：電腦（split）與手機（stack）用同一個元件，畫面只搬不改。
// 守門：三張能力表 × 三套外觀都渲染得出來；網頁（shellSelfUpdate 是 false）更新項目不出現；updateItems 的結果跟 setting-needs／設定值清單的平台欄一致；
// 手機固定傳 PLAY_ITEMS（判斷在 lib/update/play-update.mjs）；版本記錄照舊顯示、重試送事件；
// 兩個殼真的掛載確認版面（電腦 is-split、手機 is-stack）；舊的 chlog／m-rel／upd-status 樣式規則已從 style.css、mobile.css 刪掉，新規則只在 parts/update-panel.css。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { AsnReleaseLog, AsnUpdatePanel, PLAY_ITEMS, reloadOnly, updateItems } from '../../ui/parts/update-panel.mjs'
import { PLAY_BUTTON_LABEL, PLAY_LATEST_TEXT, PLAY_NOTICE_NOT_AUTO, playNewText, playUpdateView } from '../../ui/lib/update/play-update.mjs'
import { RETRY_LABEL, UNREADABLE_TEXT } from '../../ui/lib/update/releases.mjs'
import { settingNeeds } from '../../ui/lib/settings/setting-needs.mjs'
import { capsDesktop } from '../../ui/shells/caps-desktop.mjs'
import { capsAndroid } from '../../ui/shells/caps-android.mjs'
import { capsWeb } from '../../ui/shells/caps-web.mjs'
import { ATTRS_DESKTOP, ATTRS_ANDROID, ATTRS_WEB } from '../../ui/shells/platform-attrs.mjs'
import { mountComponent, assertNoEl } from '../helpers/render.mjs'
import { COLS, colOf, parsePlatform, parseList } from '../settings-list-check.mjs'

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
        assert.equal(m.findAll('input[type="checkbox"]').length, 0, '開／關設定不再用勾選框（#2718）')
        assert.equal(m.findAll('[role="switch"]').length, items.some(i => i.kind === 'toggle') ? 1 : 0)
        assert.equal(m.findAll('button').length, (items.some(i => i.kind === 'check') ? 1 : 0) + (items.some(i => i.kind === 'toggle') ? 1 : 0))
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
  assert.deepEqual(updateItems(undefined), [])
  for (const layout of ['split', 'stack']) {
    const m = mountComponent(AsnUpdatePanel, { items: updateItems(capsWeb), layout, autoCheck: true, status: STATUS, play: { kind: 'new', version: '9.9.9' } })
    try { assert.equal(m.findAll('input, button, p, label, section, div').length, 0, `${layout}：網頁什麼都不畫`) } finally { m.unmount() }
  }
})

test('#4401 網頁的「更新」只寫一句重新整理就是最新版，兩種版面都一樣；電腦與手機不出現這句', () => {
  assert.equal(reloadOnly(capsWeb), true)
  assert.equal(reloadOnly(capsDesktop), false)
  assert.equal(reloadOnly(capsAndroid), false)
  for (const layout of ['split', 'stack']) {
    const m = mountComponent(AsnUpdatePanel, { items: updateItems(capsWeb), layout, reload: reloadOnly(capsWeb), status: STATUS })
    try {
      assert.equal(m.findAll('.asn-update-reload').length, 1, layout)
      assert.ok(m.container.textContent.includes('重新整理頁面就是最新版'))
      assert.equal(m.findAll('input, button').length, 0)
    } finally { m.unmount() }
  }
  const d = mountComponent(AsnUpdatePanel, { ...upProps(capsDesktop, ATTRS_DESKTOP), reload: reloadOnly(capsDesktop) })
  try { assert.equal(d.findAll('.asn-update-reload').length, 0) } finally { d.unmount() }
})

test('文字與順序照搬家前：電腦「自動檢查更新」→「立即檢查」→ 狀態', () => {
  const d = mountComponent(AsnUpdatePanel, upProps(capsDesktop, ATTRS_DESKTOP))
  try {
    assert.equal(d.find('[role="switch"]').closest('.asn-row').querySelector('.asn-row-label').textContent.trim(), '自動檢查更新', '#6302 標題在列左邊、開關在右側控制區')
    assert.equal(d.find('[role="switch"][aria-label="自動檢查更新"]').getAttribute('aria-checked'), 'true')
    assert.equal(d.findAll('.upd-row > *').length, 2)
    assert.equal(d.find('.upd-row button').textContent.trim(), '立即檢查')
    assert.equal(d.find('.upd-result .asn-status').textContent, '已是最新版')
    assert.equal(d.find('.upd-result .asn-status.k-ok').getAttribute('role'), 'status')
    assert.equal(d.find('section').getAttribute('aria-label'), '更新')
  } finally { d.unmount() }
})

test('按鈕與開關送對的事件：toggle 帶切換後的值、check 不帶值；檢查中或安裝下載中變灰', async () => {
  for (const [caps, attrs] of [[capsDesktop, ATTRS_DESKTOP]]) {
    const m = mountComponent(AsnUpdatePanel, upProps(caps, attrs))
    try {
      await m.trigger(m.find('[role="switch"]'), 'click')
      await m.trigger(m.findAll('button').find(b => b.textContent.trim() === '立即檢查'), 'click')
      assert.deepEqual(m.emitted('toggle'), [[false]])
      assert.equal(m.emitted('check').length, 1)
    } finally { m.unmount() }
    for (const extra of [{ checking: true }, { busy: true }]) {
      const b = mountComponent(AsnUpdatePanel, upProps(caps, attrs, extra))
      try {
        const checkBtn = b.findAll('button').find(x => x.textContent.trim() === '立即檢查')
        assert.equal(checkBtn.disabled, true, JSON.stringify(extra))
        await b.trigger(checkBtn, 'click')
        assert.equal((b.emitted('check') ?? []).length, 0, '變灰就不送')
      } finally { b.unmount() }
    }
  }
})

// ---- 手機（Google Play 更新）----
const ROWS = v => [{ version: v, date: '', lines: [], platforms: ['官網', 'Play'] }]
const playMount = play => mountComponent(AsnUpdatePanel, { items: PLAY_ITEMS, layout: 'stack', autoCheck: true, play })

test('手機：不畫勾選與檢查，只有 Play 的說明；有新版＝新版本字樣＋到 Play 商店更新；已是最新；讀不到維持原句', async () => {
  assert.deepEqual(updateItems(capsAndroid), [])
  assert.deepEqual(PLAY_ITEMS.map(i => i.kind), ['play'])
  const nw = playMount(playUpdateView({ phase: 'ok', entries: ROWS('0.2.14') }, '0.2.10'))
  try {
    assert.equal(nw.findAll('input').length, 0)
    assert.equal(nw.find('p.asn-note').textContent, playNewText('0.2.14'))
    assert.equal(nw.find('p.asn-note').getAttribute('role'), 'note')
    assert.equal(nw.findAll('button').length, 1)
    assert.equal(nw.find('button').textContent.trim(), PLAY_BUTTON_LABEL)
    await nw.trigger(nw.find('button'), 'click')
    assert.equal(nw.emitted('open-play').length, 1)
  } finally { nw.unmount() }
  const latest = playMount(playUpdateView({ phase: 'ok', entries: ROWS('0.2.10') }, '0.2.10'))
  try { assert.equal(latest.find('p.asn-status.k-ok').textContent, PLAY_LATEST_TEXT); assert.equal(latest.find('p.asn-status').getAttribute('role'), 'status'); assert.equal(latest.findAll('button').length, 0) } finally { latest.unmount() }
  for (const rel of [{ phase: 'error', entries: [] }, { phase: 'ok', entries: [] }, undefined]) {
    const u = playMount(playUpdateView(rel, '0.2.10'))
    try { assert.equal(u.findAll('p').length, 1); assert.equal(u.find('p').textContent, PLAY_NOTICE_NOT_AUTO); assert.equal(u.find('p').getAttribute('role'), 'note'); assert.equal(u.findAll('button').length, 0) } finally { u.unmount() }
  }
})

// ---- 版本記錄 ----
test('版本記錄：電腦有「目前版本」「可更新」標籤與日期；手機只有「目前版本」與日期；沒資料時顯示一句話，讀失敗才有重試', async () => {
  const log = [{ version: '9.9.9', date: '2026-11-29', tag: 'update', lines: ['新'] }, { version: '9.9.8', date: '2026-11-28', tag: 'current', lines: [] }]
  const d = mountComponent(AsnReleaseLog, { log, layout: 'split' })
  try {
    assert.deepEqual(d.findAll('.asn-update-log-tag').map(x => x.textContent), ['可更新', '目前版本'])
    assert.deepEqual(d.findAll('time').map(x => x.textContent), ['2026-11-29', '2026-11-28'])
    assert.ok(d.find('article.update') && d.find('article.current'), '電腦的條目帶 tag 當 class')
    assertNoEl(d, 'p')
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
  const rows = parseList(read('../../../docs/設定值清單.md'))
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

test('能力名稱：三張表都是 25 個（#4381 加了 shellVoice、storeUpdate、touchKeyboard，#4954 加了 perfTrace，#4388 加了 notifySound、browserNotify，#4401 加了 knownPeers、accountRoster），更新只有外殼自己更新與走商店兩種', () => {
  for (const c of [capsDesktop, capsAndroid, capsWeb]) assert.equal(Object.keys(c).length, 25)
  assert.deepEqual([capsDesktop.shellSelfUpdate, capsAndroid.shellSelfUpdate, capsWeb.shellSelfUpdate], [true, false, false])
  assert.deepEqual(Object.keys(capsAndroid).filter(k => /play|store|selfUpdate$/i.test(k)), ['shellSelfUpdate', 'storeUpdate'], '更新相關的能力只有這兩個')
  assert.deepEqual([capsDesktop.storeUpdate, capsAndroid.storeUpdate, capsWeb.storeUpdate], [false, true, false], '只有手機走商店更新')
  assert.match(read('../../ui/lib/settings/settings-panel.mjs'), /updateList = caps\.storeUpdate \? PLAY_ITEMS\b/, '走商店更新才傳 Play 那一項（#5007）')
})

test('版面接線：電腦殼真的掛載，「更新」與版本記錄都畫成 split（is-split）', async () => {
  const { SettingsPanel } = await import('../../ui/lib/settings/settings-panel.mjs')
  const m = mountComponent(SettingsPanel, { st: { autoCheck: true, upd: { checking: false, installing: false, status: STATUS }, log: LOG, logNote: '', logRetry: false }, catKey: 'update' })
  try {
    assert.ok(m.find('section.asn-update-card.is-split'), '電腦的更新卡要帶 is-split')
    assert.ok(m.find('section.asn-update-log.is-split'), '電腦的版本記錄要帶 is-split')
    assertNoEl(m, '.is-stack')
    assert.equal(m.findAll('.m-card').length, 0)
    assert.equal(m.findAll('article.asn-update-log-item.is-split').length, 2)
  } finally { m.unmount() }
})

test('版面接線：手機殼把 ATTRS_ANDROID.layout（stack）傳給兩個元件；用殼裡同一份接線真的掛載，畫出 is-stack', async () => {
  const { SettingsPanel } = await import('../../ui/lib/settings/settings-panel.mjs')
  const { narrowPanelProps } = await import('../../ui/lib/roster/narrow-settings.mjs')
  const panel = read('../../ui/lib/settings/settings-panel.mjs')
  assert.match(panel, /<asn-update-panel :items="updateList" :layout="updateLayout"/, '手機要傳 :layout（元件預設是 split，沒傳會畫成電腦版面）')
  assert.match(panel, /<asn-release-log [^>]*:layout="updateLayout"/)
  assert.match(panel, /updateLayout = panelLayout\b/, '版面取自設定頁的 layout')
  assert.equal(ATTRS_ANDROID.layout, 'stack')
  const props = narrowPanelProps({ kind: 'setting', cat: 'update' }, { phone: true })
  assert.equal(props.layout, 'stack', '窄版手機傳給設定頁的是 stack')
  const m = mountComponent(SettingsPanel, { st: { autoCheck: true, upd: { checking: false, installing: false, status: STATUS }, log: LOG, logNote: '', logRetry: false }, ...props })
  try {
    assert.ok(m.find('.asn-update-card.is-stack'), '手機的更新卡要帶 is-stack')
    assert.ok(m.find('.asn-update-log.is-stack'), '手機的版本記錄要帶 is-stack')
    assertNoEl(m, '.is-split')
    assert.equal(m.findAll('section.asn-update-card, section.asn-update-log').length, 0)
  } finally { m.unmount() }
})

test('舊的 chlog／m-rel／upd-status 樣式規則已從 style.css、mobile.css、三套外觀刪掉，新規則只在 parts/update-panel.css；模板不再用舊 class', () => {
  const OLD = /\.chlog|\.m-rel\b|\.m-rel-|\.upd-status|\.upd-card/
  for (const f of ['themes/base/style.css', 'parts/style-shell.css', 'parts/style-chat-media.css', 'parts/style-settings.css', 'themes/base/mobile.css', 'themes/modern/modern.css', 'themes/line/line.css', 'themes/shared/skin-common.css', 'themes/base/group.css', 'themes/base/kit.css']) assert.ok(!OLD.test(read(`../../ui/${f}`)), `${f} 還有舊的更新規則`)
  const css = read('../../ui/parts/update-panel.css')
  for (const sel of ['.asn-update-log.is-split', '.asn-update-log-item:where(.is-split)', '.asn-update-log-item.current:where(.is-split)', '.asn-update-log-item.update:where(.is-split)', '.asn-update-log-tag.upd:where(.is-split)', '.upd-result', '.upd-result small', '.asn-update-log:where(.is-stack)', '.asn-update-log-item:where(.is-stack)', '.asn-update-log-tag:where(.is-stack),.asn-update-log-date:where(.is-stack)']) assert.ok(css.includes(sel), `update-panel.css 少了 ${sel}`)
  const html = read('../../ui/pages/list/list.html'), panel = read('../../ui/lib/settings/settings-panel.mjs')
  assert.doesNotMatch(html + panel, /\bchlog\b|chlog-item|m-rel\b|m-rel-item|upd-card/, '殼的模板不再寫舊的更新 class')
  for (const f of ['pages/list/list.html', 'pages/panel/panel.html']) { const h = read(`../../ui/${f}`); assert.ok(h.indexOf('href="../../themes/base/style.css"') < h.indexOf('href="../../parts/update-panel.css"') && h.indexOf('href="../../parts/update-panel.css"') < h.indexOf('href="../../themes/shared/skin-common.css"'), f) }
})
