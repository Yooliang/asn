// 手機底部浮層的返回鍵（#1763 D1）：浮層佔一筆瀏覽記錄，系統返回鍵＝瀏覽器上一頁＝關浮層；浮層自己關了就把那一筆退掉。
// 原本是 m.js 重新登入抽屜裡抄的三行（推一筆記錄／記錄被退掉時關閉／自己關了就 history.back()），其他浮層也要同一套，所以收成這個出口。
// 不碰 DOM：watch、nav、go、history 都由呼叫端給（node 測試用假的）。
//   name     這個浮層在 nav.sheet 裡的名字（登記守門 test/sheet-back-registry.test.mjs 用它對應）
//   isOpen   () => boolean，浮層自己的開關（例如抽屜的 state.active）
//   onBack   記錄被退掉（nav.sheet 不再是 name）時要做的收尾，通常是把浮層的狀態關掉
//   回傳 { open() }：現在沒有別的浮層才推那一筆記錄並回 true；已經有別的 nav.sheet 就什麼都不做、回 false
export function bindSheetBack({ watch, nav, go, history, name, isOpen, onBack }) {
  // 已經叫過 history.back() 但 popstate 還沒回來：這段時間再有人關浮層，不能再退第二次（會連底下那一頁一起退掉）
  let backing = false
  watch(() => nav.sheet, s => {
    if (s !== name) { backing = false; void onBack() }
  })
  watch(isOpen, on => {
    if (!on && nav.sheet === name && !backing) { backing = true; history.back() }
  })
  return {
    open() {
      if (nav.sheet) return false
      backing = false
      go({ tab: nav.tab, sheet: name })
      return true
    },
  }
}
