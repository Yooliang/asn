// 視窗模式（分開／整合）、整合模式的對話分頁、大頭貼欄收合的純邏輯。介面與測試共用，不碰 DOM、不碰 Tauri。

export const MODES = ['split', 'merged']
export const MODE_LABEL = { split: '分離（每位好友各一扇視窗）', merged: '整合（一個視窗，右邊分頁聊天）' }
export const normalizeMode = v => (v === 'merged' ? 'merged' : 'split')
export const modeFor = (saved, caps) => (caps?.desktopWindow === true ? normalizeMode(saved) : 'merged')

// ---------- 視窗大小 ----------
export const DEFAULT_SIZE = { split: { w: 360, h: 660 }, merged: { w: 900, h: 640 } }
export const MIN_SIZE = { split: { w: 280, h: 420 }, merged: { w: 360, h: 480 } }
const MAX_SIDE = 8000
// 讀回存檔的大小：不是數字、小於該模式的最小值或大到離譜就用預設（壞檔不會把視窗變成 1 像素）
export function normalizeSize(raw, mode) {
  const d = DEFAULT_SIZE[mode], m = MIN_SIZE[mode]
  const ok = (v, min) => Number.isFinite(v) && v >= min && v <= MAX_SIDE
  return ok(raw?.w, m.w) && ok(raw?.h, m.h) ? { w: Math.round(raw.w), h: Math.round(raw.h) } : { ...d }
}

export const LIST_PANE_W = 300
export const LIST_PANE_MIN_W = 260
export const LIST_PANE_MAX_W = 480
export const CHAT_MIN_W = 360
// 合併模式列表寬度（#6316）：夾在 260～480，且右側對話不得窄於 360（shellW 給得出時最大值跟著縮）；壞值回預設 300
export function clampListPaneW(w, shellW) {
  if (!Number.isFinite(w)) return LIST_PANE_W
  const max = Number.isFinite(shellW) && shellW > 0 ? Math.min(LIST_PANE_MAX_W, shellW - CHAT_MIN_W - PANE_GAP) : LIST_PANE_MAX_W
  return Math.round(Math.min(Math.max(w, LIST_PANE_MIN_W), Math.max(LIST_PANE_MIN_W, max)))
}
export const normalizeListPaneW = raw => clampListPaneW(typeof raw === 'string' ? Number(raw) : raw)
export const PANE_GAP = 6
export const SIDE_FOLDED_W = 20
export const SIDE_OPEN_W = 128
export const CHAT_CHROME_W = 44 + 64
export const INPUT_MIN_W = 72
export const CHAT_PANE_MIN_W = SIDE_FOLDED_W + CHAT_CHROME_W + INPUT_MIN_W
export const WINDOW_CHROME_W = 14
export const SINGLE_PANE_BELOW = 780
export const SIDE_FOLD_BELOW = LIST_PANE_W + PANE_GAP + SIDE_OPEN_W + CHAT_CHROME_W + 100 + WINDOW_CHROME_W
export const autoFoldSide = ({ mode, width }) => normalizeMode(mode) === 'merged' && width < SIDE_FOLD_BELOW
export const sideAutoFolded = ({ mode, width, collapsed }) => autoFoldSide({ mode, width }) && collapsed !== true
export const SIDE_FOLD_LOCK_TIP = '視窗太窄，放寬就會恢復'
export const isNarrow = ({ mode, width }) => normalizeMode(mode) === 'merged' && width < SINGLE_PANE_BELOW
export function singlePane({ mode, width, hasTabs, showList }) {
  if (!isNarrow({ mode, width })) return ''
  return !hasTabs || showList ? 'list' : 'chat'
}

// ---------- 對話分頁（整合模式） ----------
// 狀態：{ tabs: [好友 id…], active: 好友 id | '' }。不改傳入的物件。
export function openTab(st, id) {
  const tabs = st.tabs.includes(id) ? [...st.tabs] : [...st.tabs, id]
  return { tabs, active: id }
}
// 關分頁：關到的是目前這個就切到右邊那個（沒有就左邊），都沒有就沒有目前分頁
export function closeTab(st, id) {
  const i = st.tabs.indexOf(id)
  if (i < 0) return { tabs: [...st.tabs], active: st.active }
  const tabs = st.tabs.filter(x => x !== id)
  const active = st.active !== id ? st.active : (tabs[i] ?? tabs[i - 1] ?? '')
  return { tabs, active }
}
// 整合模式下這位好友的對話「看得到」嗎（來信要不要算未讀、要不要彈提示）：是目前分頁，且主視窗開著沒最小化
export const tabVisible = (st, id, windowVisible) => Boolean(windowVisible) && st.active === id
// 這段對話使用者現在看得到嗎（1 對 1 與群組共用；決定來信算不算未讀、要不要標已讀）
//   整合模式：是目前分頁、窄版不是停在名單，且主視窗開著沒最小化；分開模式：這段對話自己的視窗開著沒最小化
// st＝{ mode, active }；mainVisible()／chatVisible(id) 由呼叫端問視窗狀態（可回 Promise），只問需要的那一個
export async function chatShown(st, id, { mainVisible, chatVisible, listOnly }) {
  if (normalizeMode(st?.mode) !== 'merged') return Boolean(await chatVisible(id))
  return !listOnly?.() && tabVisible(st, id, await mainVisible())
}

// 切換視窗模式時，已開的對話怎麼接：
//   分開→整合：已開的對話視窗（windowIds）全關掉、變成分頁（最後一個當目前分頁）
//   整合→分開：每個分頁開成一扇對話視窗、分頁清空
// 回傳 { tabs, active, openWindows, closeWindows }（closeWindows 只是描述，實際關窗由呼叫端做）
export function switchMode(from, to, { tabs = [], active = '', windowIds = [] } = {}) {
  from = normalizeMode(from); to = normalizeMode(to)
  if (from === to) return { tabs: [...tabs], active, openWindows: [], closeWindows: [] }
  if (to === 'merged') {
    const merged = [...new Set([...tabs, ...windowIds])]
    return { tabs: merged, active: merged.at(-1) ?? '', openWindows: [], closeWindows: [...windowIds] }
  }
  return { tabs: [], active: '', openWindows: [...tabs], closeWindows: [] }
}

// ---------- 對話區外觀：頭像模式與文字底色（跟視窗模式彼此獨立，任意組合都要能用） ----------
// 頭像模式：left／right＝對話區旁邊一欄放大頭貼（對方在上、自己在下），欄旁有箭頭可收合；inline（整合）＝像 LINE，頭像跟著每則訊息、沒有側欄。
export const DP_MODES = ['left', 'right', 'inline']
export const DP_LABEL = { left: '左（對話區左邊一欄）', right: '右（對話區右邊一欄）', inline: '整合（頭像在訊息旁）' }
export const normalizeDpMode = v => (DP_MODES.includes(v) ? v : 'left')
// 文字底色：none＝透明（原樣）；color＝每則訊息一個底色泡泡、雙方同色；auto＝像 LINE，對方一色、自己一色
export const BUBBLES = ['none', 'color', 'auto']
export const BUBBLE_LABEL = { none: '透明', color: '色彩（雙方同色）', auto: '自動（雙方各一色）' }
export const normalizeBubble = v => (BUBBLES.includes(v) ? v : 'none')
// 工具列位置：top＝輸入框上方（預設，舊版 MSN 6～2009：在對話紀錄和輸入框之間）；bottom＝輸入框下方（較新版本）
export const TOOLBARS = ['top', 'bottom']
export const TOOLBAR_LABEL = { top: '輸入框上方', bottom: '輸入框下方' }
export const normalizeToolbar = v => (TOOLBARS.includes(v) ? v : 'top')
export const DEFAULT_LOOK = { dpMode: 'left', bubble: 'none', collapsed: false, toolbar: 'top' }
// 從存檔讀回三個設定（壞值一律退回預設）
export const normalizeLook = raw => ({ dpMode: normalizeDpMode(raw?.dpMode), bubble: normalizeBubble(raw?.bubble), toolbar: normalizeToolbar(raw?.toolbar), collapsed: raw?.dpCollapsed === true || raw?.collapsed === true })

// 有沒有側欄（左右才有；整合沒有側欄，也就沒有收合箭頭）
export const hasSideCol = dpMode => normalizeDpMode(dpMode) !== 'inline'
export const sideOf = dpMode => (normalizeDpMode(dpMode) === 'right' ? 'right' : 'left')
// 收合只對側欄有意義；整合模式一律視為沒收合
export const isCollapsed = (dpMode, collapsed) => hasSideCol(dpMode) && collapsed === true
export const toggleCollapsed = c => c !== true
// 收合箭頭：箭頭指向「按下去大頭貼欄會往哪邊移動」——展開時指向它所在的那一側（收進去），收起時指回來（拉出來）
export function foldArrow(side, collapsed) {
  const towardSide = side === 'left' ? '‹' : '›'
  const towardMiddle = side === 'left' ? '›' : '‹'
  return collapsed ? towardMiddle : towardSide
}

/** 側欄底部橫向收合鈕：展開時指向側欄外（收合），收起時指回（展開） */
export function foldBarArrow(side, collapsed) {
  if (side === 'left') return collapsed ? '›' : '‹'
  return collapsed ? '‹' : '›'
}
// 對話區根元素的版面類別：頭像模式、底色、收合（模式與底色互不影響）
export function paneClasses({ dpMode, bubble, collapsed, toolbar } = {}) {
  const d = normalizeDpMode(dpMode)
  const c = ['dp-' + d, 'bub-' + normalizeBubble(bubble), 'tb-' + normalizeToolbar(toolbar)]
  if (isCollapsed(d, collapsed)) c.push('dp-collapsed')
  return c
}
// 一則訊息怎麼排：kind＝'me'｜'them'
//   整合頭像：對方靠左、帶對方小頭像；自己靠右、不帶頭像。其餘模式：兩邊都靠左、不帶頭像（原版面）
//   tone（底色）：none＝無；same＝雙方同色；them／me＝雙方各一色
export function msgLayout(kind, { dpMode, bubble } = {}) {
  const inline = normalizeDpMode(dpMode) === 'inline'
  const mine = kind === 'me'
  const b = normalizeBubble(bubble)
  return {
    align: inline && mine ? 'right' : 'left',
    avatar: inline && !mine,
    tone: b === 'none' ? 'none' : b === 'color' ? 'same' : mine ? 'me' : 'them',
  }
}
