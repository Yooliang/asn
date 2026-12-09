// 「頭像風格」入口列與選單頁（#2826）：電腦、手機同一份元件；點了就生效、只影響這台設備。
// tauri.mjs 在載入時就把 __TAURI__ 抓起來，所以要先放假的、再動態載入設定頁；node --test 每支測試檔各自一個行程。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mountComponent } from '../helpers/render.mjs'
import { jsSource } from '../helpers/js-module.mjs'
import { withCodes } from '../fake-relay.mjs'
import { styleCss } from '../helpers/ui-css.mjs'
import { buildFriends } from '../../ui/lib/roster/roster.mjs'
import { autoAvatarDataUrl } from '../../ui/lib/avatar/avatar.mjs'
import { setAvatarStyle } from '../../ui/lib/avatar/avatar-style.mjs'
import { AVATAR_STYLES, AVATAR_STYLE_PAGE, AVATAR_STYLE_TEXT, DEFAULT_AVATAR_STYLE, sampleSeeds } from '../../ui/lib/avatar/avatar-styles.mjs'
import { catByKey } from '../../ui/lib/settings/settings-cats.mjs'
import { pageLayers, pageTabName, settingPage } from '../../ui/lib/mobile/mobile-fourth.mjs'
import { mobileSettingTitle, settingIcon } from '../../ui/lib/mobile/mobile-settings.mjs'

globalThis.__TAURI__ = { core: { invoke: async () => null } }
const { AsnAvatarStylePage } = await import('../../ui/parts/avatar-style-page.mjs')
const { AsnProfilePanel } = await import('../../ui/parts/profile-panel.mjs')
const { SettingsPanel } = await import('../../ui/lib/settings/settings-panel.mjs')

const DOC = { globals: { Document: class FakeDocument {} } }
const SELF = 'H/H-ASN'
const friends = buildFriends([withCodes({ id: 'W', agents: ['甲', '乙', '丙', '丁'].map(n => ({ name: `W-${n}`, status: 'idle' })) })], { selfNode: 'H', selfName: 'H-ASN' })
const card = (m, id) => m.find(`.avs-card[data-style="${id}"]`)

test('小圖的代號：名單上前三位夥伴；不在名單上的寄件人不算', () => {
  const ids = friends.filter(f => f.onRoster === true).map(f => f.id)
  assert.equal(ids.length, 4)
  assert.deepEqual(sampleSeeds([{ id: 'X/路人', onRoster: false }, ...friends]), ids.slice(0, 3))
  assert.deepEqual(sampleSeeds(undefined), [])
})

for (const layout of ['split', 'stack']) {
  test(`「個人」頁（${layout}）：有一列「頭像風格」，寫著目前的風格、小圖畫自己；有上傳大頭貼也一樣，按了送 open-avatar-style`, async () => {
    setAvatarStyle(DEFAULT_AVATAR_STYLE)
    const m = mountComponent(AsnProfilePanel, { layout, avSelf: SELF, meAv: 'data:upload', hasUpload: true }, DOC)
    try {
      const row = m.find('.avs-row')
      assert.ok(row)
      assert.equal(row.querySelector('.avs-tx b').textContent, '頭像風格')
      assert.equal(row.querySelector('.avs-tx span').textContent, '機器人臉')
      assert.equal(row.querySelector('img').getAttribute('src'), autoAvatarDataUrl(SELF))
      // 電腦照設定頁的慣例在右側放共用按鈕；手機整列可點
      const go = layout === 'split' ? row.querySelector('button.asn-btn') : row
      assert.equal(go.textContent.includes('更換'), layout === 'split')
      await m.trigger(go, 'click')
      assert.equal(m.emitted('open-avatar-style').length, 1)
      setAvatarStyle('shapes')
      await m.nextTick()
      assert.equal(m.find('.avs-tx span').textContent, '幾何圖形')
    } finally { m.unmount(); setAvatarStyle(DEFAULT_AVATAR_STYLE) }
  })

  test(`選單頁（${layout}）：九格、目前那格打勾、預設有標、點了送 pick；署名永遠在最下面`, async () => {
    setAvatarStyle(DEFAULT_AVATAR_STYLE)
    const m = mountComponent(AsnAvatarStylePage, { layout, self: SELF, mates: sampleSeeds(friends) }, DOC)
    try {
      assert.equal(m.findAll('.avs-card').length, AVATAR_STYLES.length)
      assert.deepEqual(m.findAll('.avs-card input').filter(i => i.checked).map(i => i.value), [DEFAULT_AVATAR_STYLE])
      assert.deepEqual(m.findAll('.avs-ck').length, 1)
      assert.equal(card(m, DEFAULT_AVATAR_STYLE).querySelector('.avs-nm small').textContent, AVATAR_STYLE_TEXT.preset)
      assert.equal(m.findAll('.avs-nm small').length, 1)
      assert.deepEqual(m.findAll('.avs-lic').map(e => e.textContent), AVATAR_STYLES.map(s => s.license))
      assert.equal(m.findAll('.avs-others img').length, AVATAR_STYLES.length * 3)
      // CC BY 4.0 要寫的幾樣一樣都不能少：作者、作品名、來源網址、授權與授權網址、改作
      const credit = m.find('.avs-credit').textContent
      assert.ok(credit.startsWith('大耳卡通臉：改作自 '), credit)
      for (const need of ['The Visual Team', 'Face Generator', 'https://www.figma.com/community/file/986078800058673824', 'CC BY 4.0', 'https://creativecommons.org/licenses/by/4.0/']) assert.ok(credit.includes(need), need)
      assert.equal(!!m.find('.dv-back'), layout === 'split', '手機的返回鈕在內頁標頭，這裡不畫')
      await m.trigger(card(m, 'shapes').querySelector('input'), 'change', { checked: true })
      assert.deepEqual(m.emitted('pick'), [['shapes']])
      setAvatarStyle('shapes')
      await m.nextTick()
      assert.ok(card(m, 'shapes').classList.contains('on') && card(m, 'shapes').querySelector('.avs-ck'))
      assert.equal(m.find('.asn-note'), null)
      await m.trigger(m.find('.asn-help'), 'click')
      assert.equal(m.find('.asn-note').textContent, AVATAR_STYLE_TEXT.help)
    } finally { m.unmount(); setAvatarStyle(DEFAULT_AVATAR_STYLE) }
  })
}

test('名單上還沒有夥伴：每格不畫小圖列', () => {
  const m = mountComponent(AsnAvatarStylePage, { self: SELF }, DOC)
  try { assert.equal(m.find('.avs-others'), null) } finally { m.unmount() }
})

test('樣式不撞全站規則：格子與入口列的內層類名都帶 avs-（全站的 .lic 是 display:none，授權小標整個不見過）；置中蓋得過 label 的通用規則', () => {
  const page = mountComponent(AsnAvatarStylePage, { self: SELF, mates: sampleSeeds(friends) }, DOC)
  const bare = root => root.flatMap(e => [...e.classList]).filter(c => !c.startsWith('avs-'))
  try { assert.deepEqual(bare(page.findAll('.avs-card *')), []) } finally { page.unmount() }
  for (const layout of ['split', 'stack']) {
    const m = mountComponent(AsnProfilePanel, { layout, avSelf: SELF }, DOC)
    try { assert.deepEqual(bare(m.findAll('.avs-row > span, .avs-row > span *')), [], layout) } finally { m.unmount() }
  }
  const css = styleCss()
  assert.match(css, /\.avs-page \.avs-grid \.avs-card\{align-items:center/)
  assert.doesNotMatch(css, /\.avs-lic\{[^}]*display:none/)
})

test('電腦設定接線：個人頁按那一列開子頁；子頁點一格送 avatar-style、返回回個人', async () => {
  const st = { status: 'online', avSelf: SELF, avMates: sampleSeeds(friends), nowPlaying: { on: false } }
  const me = mountComponent(SettingsPanel, { st, catKey: 'me', meAv: 'data:x' }, DOC)
  try {
    await me.trigger(me.find('.av-set .avs-row button'), 'click')
    assert.deepEqual(me.emitted('act').at(-1), ['open-setting', AVATAR_STYLE_PAGE])
  } finally { me.unmount() }
  const m = mountComponent(SettingsPanel, { st, catKey: AVATAR_STYLE_PAGE }, DOC)
  try {
    assert.equal(m.findAll('.avs-card').length, AVATAR_STYLES.length)
    await m.trigger(card(m, 'thumbs').querySelector('input'), 'change', { checked: true })
    assert.deepEqual(m.emitted('act').at(-1), ['avatar-style', 'thumbs'])
    await m.trigger(m.find('.dv-back'), 'click')
    assert.deepEqual(m.emitted('act').at(-1), ['open-setting', 'me'])
  } finally { m.unmount() }
  assert.equal(catByKey(AVATAR_STYLE_PAGE).title, '頭像風格')
})

test('手機：是「個人」底下的一層（返回回個人），標題是頭像風格、分頁字和圖照個人', () => {
  const page = settingPage(AVATAR_STYLE_PAGE)
  assert.deepEqual(page, { kind: 'setting', cat: AVATAR_STYLE_PAGE })
  assert.deepEqual(pageLayers(page), [settingPage('me'), page])
  assert.equal(mobileSettingTitle(AVATAR_STYLE_PAGE), '頭像風格')
  assert.equal(pageTabName(page), '個人')
  assert.equal(settingIcon(AVATAR_STYLE_PAGE), 'me')
  assert.match(jsSource('ui/pages/m/m.js'), /app\.component\('AsnAvatarStylePage', AsnAvatarStylePage\)/)
})

test('每個視窗在畫第一屏之前先載好目前的風格', () => {
  for (const page of ['chat', 'list', 'm', 'panel', 'toast']) {
    const src = jsSource(`ui/pages/${page}/${page}.js`)   // 入口檔接在最後，用最後一次出現的位置
    const load = src.lastIndexOf('\nawait loadAvatarStyle(currentAvatarStyle())')
    assert.ok(load >= 0 && load < src.lastIndexOf(".mount('#app')"), page)
  }
})

test('電腦：選了之後廣播給其他視窗，對話視窗與分離的設定視窗都有接', () => {
  const sent = []
  setAvatarStyle('thumbs', (...a) => { sent.push(a) })
  setAvatarStyle(DEFAULT_AVATAR_STYLE)
  assert.deepEqual(sent, [['asn:avatar-style', 'thumbs']])
  assert.match(jsSource('ui/pages/list/list.js'), /case 'avatar-style': setAvatarStyle\(value, emit\)/)
  for (const f of ['ui/pages/chat/chat.js', 'ui/pages/panel/panel.js']) assert.match(jsSource(f), /subscribe\('asn:avatar-style', syncAvatarStyle\)/, f)
})
