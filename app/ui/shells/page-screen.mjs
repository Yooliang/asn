// 這個畫面現在看不看得到、什麼時候變了、什麼時候失去焦點。
// 功能層（lib/）不直接碰 document；要依畫面狀態停輪詢、取消按住的東西，由入口把這一個交給它（lib/notice/ask-session.mjs）。
export const pageScreen = Object.freeze({
  visible: () => document.visibilityState === 'visible',
  onVisibility: fn => document.addEventListener('visibilitychange', fn),
  onBlur: fn => window.addEventListener('blur', fn),
  covered: () => !!document.querySelector('.dlg-back, .partner-dlg-back'),
})
