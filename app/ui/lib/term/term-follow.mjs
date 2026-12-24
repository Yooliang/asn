// 終端畫面跟著游標捲（#904）的純函式與狀態，從 term-view.mjs 搬出來（#3113）；不碰 xterm 與 DOM。

/** 要讓游標那一列看得到（下面多留一列），捲動位置該在哪 */
export function followTarget({ cursorRow, rowHeight, clientHeight, scrollHeight }) {
  const max = Math.max(0, scrollHeight - clientHeight)
  return Math.min(max, Math.max(0, (cursorRow + 2) * rowHeight - clientHeight))
}

export function lastTextRow(text) {
  const lines = String(text ?? '').replace(/\x1b(\[[0-9;?:]*[ -/]*[@-~]|\([A-Z0-9])/g, '').split(/\r?\n/)
  return lines.findLastIndex(l => l.trim() !== '')
}

export const latestTarget = ({ cursorRow, textRow, ...box }) => followTarget({ ...box, cursorRow: Math.max(cursorRow, textRow - 1) })

export function createFollow() {
  let following = true, lastSet = null
  const SLACK = 2
  return {
    following: () => following,
    place: top => { lastSet = top },
    resume: top => { following = true; lastSet = top },
    onScroll: (scrollTop, max) => {
      const mine = lastSet !== null && Math.abs(scrollTop - lastSet) <= SLACK
      lastSet = null   // 只算一次：使用者之後捲回同一個位置，要算他捲的
      if (!mine) following = scrollTop >= max - SLACK
      return mine
    },
  }
}

/** 跟隨時這幅畫面要把 scrollTop 設成多少：只往下推進、不後退；不跟隨或不需要動回 null */
export function followScrollTo({ following, current, target }) {
  return following && target > current ? target : null
}

/** 「回到最新」提示：停止跟隨、或正在看凍結的歷史（#904 B3）才顯示 */
export function latestVisible(following, frozen = false) {
  return following === false || frozen === true
}
