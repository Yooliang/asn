import { t } from '../i18n/t.mjs'
// 自動頭像的風格清單（#2826）：打包（release/prep.mjs）、畫頭像、風格選單頁都讀這一份。
//   id＝@dicebear 套件名；main＝打在 ui/vendor/dicebear.mjs 裡（所有視窗一開就有），其餘各自一檔、用到才載入。
//   license＝畫面上的授權小標；credit＝要署名的風格才有（寫在選單頁最下面）。完整授權在 THIRD_PARTY_NOTICES.md。
export const DEFAULT_AVATAR_STYLE = 'bottts-neutral'

export const AVATAR_STYLES = Object.freeze([
  { id: DEFAULT_AVATAR_STYLE, get name() { return t('avatar_style.bot') }, get license() { return t('avatar_style.no_credit') }, main: true },
  { id: 'shapes', get name() { return t('avatar_style.shapes') }, license: 'CC0', main: true },
  { id: 'bottts', get name() { return t('avatar_style.bottts') }, get license() { return t('avatar_style.no_credit') } },
  { id: 'thumbs', get name() { return t('avatar_style.thumbs') }, license: 'CC0' },
  { id: 'lorelei', get name() { return t('avatar_style.lorelei') }, license: 'CC0' },
  { id: 'notionists', get name() { return t('avatar_style.notionists') }, license: 'CC0' },
  { id: 'open-peeps', get name() { return t('avatar_style.peeps') }, license: 'CC0' },
  { id: 'pixel-art', get name() { return t('avatar_style.pixel') }, license: 'CC0' },
  // 授權（CC BY 4.0）要寫：作者、作品名、來源網址、授權網址、有沒有改作（DiceBear 拿原作改的）
  { id: 'big-ears-neutral', get name() { return t('avatar_style.ears') }, get license() { return t('avatar_style.credit_needed') },
    get credit() { return t('avatar_style.credit_big_ears', { source: 'https://www.figma.com/community/file/986078800058673824', license: 'https://creativecommons.org/licenses/by/4.0/' }) } },
].map(s => Object.freeze(s)))

// 不認得的值（舊版留下的、被改壞的）一律當預設
export const avatarStyleOf = id => AVATAR_STYLES.find(s => s.id === id) ?? AVATAR_STYLES[0]

// 設定「個人」底下那一頁的分類鍵與字（畫面在 parts/avatar-style-page.mjs，電腦與手機同一份）
export const AVATAR_STYLE_PAGE = 'me:avatar-style'
export const AVATAR_STYLE_TEXT = Object.freeze({
  get title() { return t('avatar_style.title') },
  get parent() { return t('avatar_style.parent') },
  get preset() { return t('avatar_style.preset') },
  get change() { return t('avatar_style.change') },
  get helpLabel() { return t('common.help') },
  get broken() { return t('avatar_style.broken') },
  get help() { return t('avatar_style.help') },
})
export const avatarCredits = () => AVATAR_STYLES.filter(s => s.credit).map(s => t('avatar_style.credit_line', { name: s.name, credit: s.credit }))
// 選單頁每一格下面的小圖：名單前三位夥伴的代號
export const sampleSeeds = friends => (friends ?? []).filter(f => f?.onRoster === true).slice(0, 3).map(f => f.id)
