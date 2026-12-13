// 這個畫面現在看不看得到、什麼時候變了、什麼時候失去焦點。
// 功能層（lib/）不直接碰 document；要依畫面狀態停輪詢、取消按住的東西，由入口把這一個交給它（lib/notice/ask-session.mjs）。
export const pageScreen = Object.freeze({
  visible: () => document.visibilityState === 'visible',
  onVisibility: fn => { document.addEventListener('visibilitychange', fn); return () => document.removeEventListener('visibilitychange', fn) },
  onBlur: fn => window.addEventListener('blur', fn),
  onFocus: fn => window.addEventListener('focus', fn),
  covered: () => !!document.querySelector('.dlg-back, .partner-dlg-back'),
})

/** 網路狀態（#2161）：只有明確回 false 才算離線。這個值可能報錯，用的人要有保底（lib/core/core-timers.mjs） */
export const pageNetwork = Object.freeze({
  online: () => navigator.onLine !== false,
  onOnline: fn => window.addEventListener('online', fn),
  onOffline: fn => window.addEventListener('offline', fn),
})

/**
 * 電腦的視窗用：縮到系統匣、縮到最小時網頁的可見狀態不會跟著變（啟動參數關掉了遮蔽偵測），要問視窗本身。
 * shown：() => Promise<boolean>。呼叫端定時叫 refresh()；問不到維持上一次的答案
 */
export function windowScreen(base, shown) {
  let on = true, warned = false
  const subs = []
  return Object.freeze({
    ...base,
    visible: () => on && base.visible(),
    onVisibility: fn => {
      subs.push(fn)
      const off = base.onVisibility(fn)
      return () => { const i = subs.indexOf(fn); if (i >= 0) subs.splice(i, 1); if (typeof off === 'function') off() }
    },
    refresh: async () => {
      let next
      try { next = (await shown()) !== false } catch (e) {
        if (!warned) console.warn(`[ASN] 問不到視窗看不看得到：${e?.message ?? e}`)
        warned = true
        return
      }
      if (next === on) return
      on = next
      for (const fn of subs) fn()
    },
  })
}
