// 「關於」頁的內容（電腦設定的「關於」＝lib/settings/settings-panel.mjs、手機設定的「關於」＝m.html 共用這一份，文字與連結只在這裡寫一次）。
// node 與瀏覽器都能跑，不碰 DOM、不碰 Tauri。
import { GUIDE_ENTRY_LABEL } from '../mobile/mobile-guides.mjs'

export const ABOUT_TITLE = '關於 ASN'
export const ABOUT_INTRO = 'ASN（Agent Sync Network）是讓你的 AI 夥伴和人互相寄信、一起工作的收發室，電腦和手機都能用。'
export const ABOUT_MAKER = '出品：Yooliang'
// 「機器人臉」「機器人」兩種頭像風格的圖案作者（#2826：授權不要求署名，仍列出）
export const ABOUT_ART = '機器人頭像圖案：Pablo Stanley'

const SITE = 'https://myasn.app'
// 「關於」的連結列，照順序：官網、版本紀錄、隱私權政策、使用指引。
// kind 'link'＝外部連結（用系統瀏覽器開；Rust 端 open_link 只放行 http／https）；
// 'update'＝切到 App 內設定的「更新」頁（版本紀錄在那裡）；'guide'＝開 App 內的使用指引頁。
export const ABOUT_ITEMS = [
  { key: 'site', kind: 'link', label: '官網', url: `${SITE}/` },
  { key: 'update', kind: 'update', label: '版本紀錄' },
  { key: 'privacy', kind: 'link', label: '隱私權政策', url: `${SITE}/privacy` },
  { key: 'guide', kind: 'guide', label: GUIDE_ENTRY_LABEL },
]
// 只有外部連結（官網、隱私權政策）才開瀏覽器
export const ABOUT_LINKS = ABOUT_ITEMS.filter(i => i.kind === 'link')
export const ABOUT_URLS = ABOUT_LINKS.map(l => l.url)

// 「關於」頁有沒有「記錄」卡（檢視記錄，指令 open-ui-log）：各平台有沒有，以設定值清單（docs/設定值清單.md）open-ui-log 那一列的平台欄為準
// （電腦「有」、手機「無（未做）」）。這不是平台能力，所以不放 caps；殼把這裡的值傳給 AsnAboutPanel 的 showLogViewer。
// test/ui/about-panel.test.mjs 會拿清單比對這兩個值：清單改了、這裡沒跟上就會紅。
export const ABOUT_LOG_VIEWER = Object.freeze({ desktop: true, mobile: false })

/** 只放行「關於」頁上的那幾個網址（防止設定訊息被拿去開別的網址） */
export const isAboutUrl = url => ABOUT_URLS.includes(url) || ABOUT_URLS.some(u => url === u.replace(SITE, 'https://asnmessenger.web.app'))

/** 畫面用的資料：設備名稱行（沒有名稱就不顯示；版本號兩邊各自照原樣顯示）、簡介、連結、出品 */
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
