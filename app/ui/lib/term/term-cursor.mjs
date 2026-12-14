// 手機看別台終端時讓游標那一列看得到（純函式與狀態），從 term-remote.mjs 搬出來（#3113）；不碰 xterm 與 DOM。

/**
 * 手機看終端：xterm 依電腦端的列數固定高度，區塊比它矮（鍵盤開著）時，最底下的輸入列會在可見範圍外。
 * 回傳要把外層 scrollTop 設成多少，才讓游標那一整列看得到；不用動回 null。
 * follow＝使用者沒有自己捲離底部（false 就完全不動，不把正在看舊內容的人拉回來）。
 * offset＝畫面頂端離外層內容頂端的距離（內距）。
 */
export function cursorScrollTop({ cursorRow, rowHeight, viewHeight, scrollTop, maxScroll, follow, offset = 0 }) {
  if (!follow) return null
  const row = Number(cursorRow), h = Number(rowHeight), view = Number(viewHeight)
  if (!(h > 0) || !(view > 0) || !Number.isFinite(row) || row < 0) return null
  const top = offset + row * h, bottom = top + h
  const cur = Number(scrollTop) || 0
  let want = null
  if (bottom > cur + view) want = bottom - view
  else if (top < cur) want = top
  if (want === null) return null
  const t = Math.min(Math.max(0, Number(maxScroll) || 0), Math.max(0, Math.ceil(want)))
  return Math.abs(t - cur) < 0.5 ? null : t
}

/** 位置差在這個像素內，不算使用者捲的（鍵盤開關造成的版面夾值、慣性殘留、瀏覽器多送的 scroll 事件） */
export const USER_SCROLL_SLACK = 8

/**
 * 手機看終端的「使用者是否自己捲離」狀態。和電腦版 createFollow 不同：我們把 scrollTop 設在游標列下緣（不是最底），
 * 所以不能用「在最底」判斷。
 * - onProgrammatic(t)：我們自己設了 scrollTop；之後離 t 在 USER_SCROLL_SLACK 內的 scroll 事件都不算使用者捲的。
 * - onScroll(scrollTop, { cursorVisible })：離最後一次自己設的位置超過 SLACK 才算使用者捲的；
 *   捲到游標看不到的地方就 away，捲回游標看得到的位置就恢復（不是捲到最底）。
 * - away()：true 時 cursorScrollTop 要用 follow=false。reset()：重新開始。
 */
export function createCursorFollow(slack = USER_SCROLL_SLACK) {
  let userAway = false, lastSet = null
  return {
    away: () => userAway,
    onProgrammatic: t => { lastSet = Number(t) },
    // 容器大小變了（鍵盤收起／長高）：瀏覽器會把 scrollTop 夾回新範圍並送 scroll 事件，那不是使用者捲的。
    // 還沒捲離時，把夾值後的位置當成「自己設的」，讓那次事件落在 slack 內；已經捲離的不動（使用者的意思照舊）
    onLayout: scrollTop => { if (!userAway) lastSet = Number(scrollTop) },
    onScroll: (scrollTop, { cursorVisible }) => {
      // 小幅變動不會讓人「捲離」，但游標看得到時可以恢復
      if (lastSet !== null && Math.abs(scrollTop - lastSet) <= slack) { if (cursorVisible) userAway = false; return false }
      userAway = !cursorVisible
      return true
    },
    reset: () => { userAway = false; lastSet = null },
  }
}
