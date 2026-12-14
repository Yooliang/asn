// 桌面「開新夥伴」「新電腦引導」這幾支探測共用的假資料與情境外形（#2479 清債：原本各抄一份）。
// 不 import 任何本機檔：探測檔不能 import smoke-lib／smoke-fixtures（載入時會卡住），共用的放在這種最底層的小模組。

// 本機偵測到的一個 AI 工具（found＝有裝；有裝才能登入）
export const TOOL = (id, found) => ({ id, label: id, binary_found: found, install_available: false, login_available: found, install_blurb: '', login_blurb: '', version: '' })
// 五個工具的偵測結果；found＝有裝的工具 id 清單
export const detectTools = found => ({ checked_at: '0', tools: ['claude', 'codex', 'agy', 'grok', 'pi'].map(id => TOOL(id, found.includes(id))) })
// 本機已登入的 Claude 帳號清單（只有一個、使用中）
export const CLAUDE = [{ email: 'me@example.com', plan: 'pro', current: true }]

// 桌面版（list.html）探測的情境外形：名稱、尺寸、狀態、探測；shot 預設照名稱存一張截圖
export const listScene = ({ name, width = 900, height = 760, state, probe, shot = true }) => ({
  name, page: 'pages/list/list.html', width, height,
  state,
  ready: '#app.win', probe, ...(shot ? { shot: `${name}.png` } : {}),
})
