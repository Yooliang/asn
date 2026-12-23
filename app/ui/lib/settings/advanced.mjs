// 設定「進階設定」（#2923）：各家 AI 的專屬設定集中在這一類，一家一頁。清單、鍵與字在這裡（node 與瀏覽器都能跑），
// 畫面是 parts/advanced-settings.mjs，電腦與手機同一份。
// 某一家那一頁的分類鍵是「advanced:<家>」：分頁標題（「設定：Claude」）、分離視窗、手機內頁與瀏覽記錄都跟著這個鍵走。
export const ADVANCED_KEY = 'advanced'

export const ADVANCED_VENDORS = Object.freeze([
  { key: 'claude', title: 'Claude', sub: '換帳號、交接、提示、外掛' },
  { key: 'codex', title: 'Codex', sub: '命令列工具的安裝與登入' },
  { key: 'gemini', title: 'Gemini', sub: '命令列工具的安裝與登入' },
  { key: 'grok', title: 'Grok', sub: '命令列工具的安裝與登入' },
  { key: 'pi', title: 'pi', sub: '與 ASN 互通' },
].map(v => Object.freeze(v)))

export const advancedTools = (tools, vendor) => (Array.isArray(tools) ? tools : []).filter(t => t?.id === vendor)

export const ADVANCED_TEXT = Object.freeze({
  title: '進階設定',
  summary: '各家 AI 的安裝、登入與專屬設定',
  phoneTools: '命令列工具的安裝與登入狀態請到各台電腦的這一頁看。',
  handoff: '自動交接與提示',
  scopeLocal: '僅限這台電腦',
  scopeAccount: '跟著帳號',
  accountHead: '換帳號',
  unread: '暫時讀不到這台電腦的設定。',
  piUnread: '暫時讀不到 pi 的狀態。',
  phoneOthers: '其他項目請在各台電腦上設定。',
  phonePiTitle: '與 ASN 互通',
  phonePi: '請在各台電腦上設定。',
})

const CLI_NAMES = Object.freeze({ claude: 'Claude Code 命令列工具', codex: 'Codex 命令列工具', gemini: 'Gemini 命令列工具', grok: 'Grok 命令列工具', pi: 'pi 命令列工具' })
export const advancedCliName = vendor => CLI_NAMES[vendor] ?? '命令列工具'
export const advancedToolHead = vendor => `${advancedCliName(vendor)}：安裝與登入`
export const advancedVendor = vendor => ADVANCED_VENDORS.find(v => v.key === vendor) ?? null
/** 家 → 那一頁的分類鍵；不認得的家回清單的鍵 */
export const advancedKey = vendor => (advancedVendor(vendor) ? `${ADVANCED_KEY}:${vendor}` : ADVANCED_KEY)
/** 分類鍵 → 家；清單本身、別的分類、認不得的都回空字串 */
export const advancedVendorOf = key => ADVANCED_VENDORS.find(v => key === `${ADVANCED_KEY}:${v.key}`)?.key ?? ''
