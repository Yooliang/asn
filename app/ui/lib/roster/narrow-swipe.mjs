// 電腦窄版的左右滑動切換四個大分頁（#3248 S2，#3181 階段 3a）：手勢本身用 lib/core/swipe-pager.mjs 的 createSwipePager（手機同一份），
// 這裡只給電腦窄版自己的三件事：目前是第幾個大分頁、一共幾個（夥伴／對話／設定／通知，LINE 外觀的順序不同，由呼叫端給）、放開換到哪一個。
// 換分頁走名單頁的 pickTop（點上方分頁列同一條）：窄版在對話欄時連帶回名單，走 lib/roster/narrow-back.mjs 的返回記錄，不另開第二條。
// 只接觸控：事件是 touchstart／touchmove／touchend，滑鼠不會產生它們（滑鼠拖曳不換分頁）。寬版（並排）與分離模式不接手（narrow() 回 false）。
// 畫面與手機同一份做法（#3498 第 3 步）：四個大分頁並排成一排平移，拖動時隔壁頁跟著露出來，放開吸附到最近的一頁、沒拖夠彈回；非目前頁不掛載（拖動與轉場期間才掛隔壁頁），離頁就不輪詢。
import { createSwipePager, SWIPE_BLOCK_BASE } from '../core/swipe-pager.mjs'

// 電腦窄版多擋的元素（接在兩邊共同的清單後面）：聊天分頁列自己會橫向捲；選單與對話框開著時不接手
export const NARROW_SWIPE_BLOCK = `${SWIPE_BLOCK_BASE}, .tabbar, [role="menu"], [role="dialog"], .m-ops`

// 手勢狀態的初始值（呼叫端包成響應式物件交進來）：欄位與 createSwipePager 說明的一致
export const narrowSwipeState = () => ({ mode: '', locked: '', x0: 0, y0: 0, t0: 0, dx: 0, shift: 0, width: 0, dragging: false, moving: false })

// 畫面要的位移（px）：只有手指拖著的時候才有；放開（換頁或彈回）就是 0
export const narrowSwipeShift = state => (state.dragging ? Math.round(state.shift) : 0)

export const narrowPagerIndex = (order, current) => Math.max(0, order.indexOf(current))

export function narrowNeighborKey(state, order, current) {
  if (!state.dragging || !state.shift) return ''
  const i = narrowPagerIndex(order, current) + (state.shift < 0 ? 1 : -1)
  return order[i] ?? ''
}

export const narrowPageMount = (key, { current, neighbor = '', peek = '', moving = false } = {}) => moving || key === current || key === neighbor || key === peek

export const narrowPagerTransform = (index, shift, count) => `translate3d(calc(${-index * 100 / count}% + ${Math.round(shift)}px), 0, 0)`

export const narrowChatTransform = (index, shift, chatIndex = 1) => `translate3d(calc(${(chatIndex - index) * 100}% + ${Math.round(shift)}px), 0, 0)`

/**
 * 電腦窄版左右滑切換大分頁的手勢處理（start／move／end 接觸控事件）：順序、目前第幾個、換頁走哪裡由呼叫端給，手勢是 swipe-pager 同一份
 * @param {object} o
 * @param {object} o.state narrowSwipeState() 的響應式物件，手勢控制器直接改它、畫面自己讀
 * @param {() => string[]} o.order 大分頁的順序（鍵），一共幾個、哪一個在第幾格都從這裡來
 * @param {() => string} o.current 目前的大分頁（鍵）
 * @param {(key: string) => void} o.pick 放開換到哪一個大分頁（名單頁的 pickTop）
 * @param {() => boolean} o.narrow 現在是不是窄版（只有窄版才接手）
 */
export function createNarrowSwipe({ state, order, current, pick, narrow, now, env }) {
  const index = () => Math.max(0, order().indexOf(current()))
  const pager = createSwipePager({
    state, index, count: () => order().length, commit: to => pick(order()[to]),
    blocked: () => !narrow(), blockSelector: NARROW_SWIPE_BLOCK, now, env,
  })
  return { start: e => pager.start(e, 'narrow'), move: pager.move, end: pager.end }
}
