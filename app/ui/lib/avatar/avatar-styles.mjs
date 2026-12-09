// 自動頭像的風格清單（#2826）：打包（release/prep.mjs）、畫頭像、風格選單頁都讀這一份。
//   id＝@dicebear 套件名；main＝打在 ui/vendor/dicebear.mjs 裡（所有視窗一開就有），其餘各自一檔、用到才載入。
//   license＝畫面上的授權小標；credit＝要署名的風格才有（寫在選單頁最下面）。完整授權在 THIRD_PARTY_NOTICES.md。
export const DEFAULT_AVATAR_STYLE = 'bottts-neutral'

export const AVATAR_STYLES = Object.freeze([
  { id: DEFAULT_AVATAR_STYLE, name: '機器人臉', license: '免署名', main: true },
  { id: 'shapes', name: '幾何圖形', license: 'CC0', main: true },
  { id: 'bottts', name: '機器人', license: '免署名' },
  { id: 'thumbs', name: '拇指小人', license: 'CC0' },
  { id: 'lorelei', name: '線條人像', license: 'CC0' },
  { id: 'notionists', name: '手繪人像', license: 'CC0' },
  { id: 'open-peeps', name: '手繪人物', license: 'CC0' },
  { id: 'pixel-art', name: '像素人物', license: 'CC0' },
  { id: 'big-ears-neutral', name: '大耳卡通臉', license: 'CC BY 需署名', credit: 'The Visual Team（CC BY 4.0）' },
].map(s => Object.freeze(s)))

// 不認得的值（舊版留下的、被改壞的）一律當預設
export const avatarStyleOf = id => AVATAR_STYLES.find(s => s.id === id) ?? AVATAR_STYLES[0]
