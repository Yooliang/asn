// 「關於」頁的內容（電腦設定的「關於」＝lib/settings/settings-panel.mjs、手機設定的「關於」＝m.html 共用這一份，文字與連結只在這裡寫一次）。
// node 與瀏覽器都能跑，不碰 DOM、不碰 Tauri。
import { GUIDE_ENTRY_LABEL } from '../mobile/mobile-guides.mjs'

export const ABOUT_TITLE = '關於 ASN'
export const ABOUT_INTRO = 'ASN（Agent Sync Network）是讓你的 AI 夥伴和人互相寄信、一起工作的收發室，電腦和手機都能用。'
export const ABOUT_MAKER = '出品：Yooliang'
export const ABOUT_ART = '機器人頭像圖案：Pablo Stanley'

const SITE = 'https://myasn.app'
export const ABOUT_ITEMS = [
  { key: 'site', kind: 'link', label: '官網', url: `${SITE}/` },
  { key: 'update', kind: 'update', label: '版本紀錄' },
  { key: 'privacy', kind: 'link', label: '隱私權政策', url: `${SITE}/privacy` },
  { key: 'guide', kind: 'guide', label: GUIDE_ENTRY_LABEL },
]
// 只有外部連結（官網、隱私權政策）才開瀏覽器
export const ABOUT_LINKS = ABOUT_ITEMS.filter(i => i.kind === 'link')
export const ABOUT_URLS = ABOUT_LINKS.map(l => l.url)

export const ABOUT_LOG_VIEWER = Object.freeze({ desktop: true, mobile: false, web: false })

export const isAboutUrl = url => ABOUT_URLS.includes(url) || ABOUT_URLS.some(u => url === u.replace(SITE, 'https://asnmessenger.web.app'))

export function aboutView({ deviceName = '' } = {}) {
  const name = String(deviceName ?? '').trim()
  return {
    title: ABOUT_TITLE,
    intro: ABOUT_INTRO,
    deviceLine: name ? `這台設備：${name}` : '',
    items: ABOUT_ITEMS,
    maker: ABOUT_MAKER,
    art: ABOUT_ART,
  }
}
