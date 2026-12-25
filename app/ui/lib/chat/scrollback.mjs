// 對話往上捲載入更舊的信：畫面端的純邏輯（不碰 DOM，方便測試）。chatpane.mjs 負責接線。
export const TOP_THRESHOLD = 120   // 捲到距頂端這麼近（像素）就自動載入
export const REARM_DISTANCE = 240  // 載入失敗後，要先離開頂端這麼遠，才會再試（免得停在頂端一直重試）

// 這次捲動要不要載入更舊的信
//  top＝scrollTop；state＝'loading'｜'done'｜undefined；armed＝上次失敗後是否已離開頂端；visible＝這個對話現在看得到（隱藏的分頁不載入）；hasLog＝已有信可當錨點
export function wantsOlder({ top, state, armed = true, visible = true, hasLog = true, threshold = TOP_THRESHOLD }) {
  return Boolean(visible && hasLog && armed && !state && top <= threshold)
}

export const rearmed = (top, distance = REARM_DISTANCE) => top > distance

export const keepScroll = (prevTop, prevHeight, newHeight) => Math.max(0, prevTop + (newHeight - prevHeight))

export function olderNote(state, hasLog = true) {
  if (state === 'loading' && hasLog) return '載入更早的訊息…'
  if (state === 'failed') return hasLog ? '更早的訊息載不到。' : '這個對話的訊息載不到。'
  if (state === 'done' && hasLog) return '沒有更早的訊息了（訊息保存 90 天）'
  return ''
}

export function startsLater(next, prev) {
  const a = next?.[0], b = prev?.[0]
  if (!a || !b) return false
  return Number.isInteger(a.seq) && Number.isInteger(b.seq) ? a.seq > b.seq : a.t > b.t
}
