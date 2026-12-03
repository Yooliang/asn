// 命令列旗標的共同讀法（#2479 清債：hit-targets、settings-effects、ui-shots-lib 各抄了一份）。
// 沒有 import 任何本機檔，誰都能放心 import。

// 逐個吃旗標：「--名稱=值」與「--名稱 值」兩種寫法都收。
// onFlag(旗標, 取值函式, 原字串)：認得就處理（要值就呼叫取值函式，它會往後吃一個參數）；不認得自己丟錯或結束。
export const eachFlag = (argv, onFlag) => {
  for (let i = 0; i < argv.length; i++) {
    const raw = argv[i]
    let a = raw, inline
    const eq = a.startsWith('--') ? a.indexOf('=') : -1
    if (eq > 0) { inline = a.slice(eq + 1); a = a.slice(0, eq) }
    onFlag(a, () => (inline !== undefined ? inline : argv[++i]), raw)
  }
}

// 無頭瀏覽器驅動腳本（hit-targets、settings-effects）共通的四個旗標：--only（逗號分隔，可重複）、--out、--timeout、--browser。
// 認得就寫進 opts 並回 true，不認得回 false（由呼叫端接著判斷自己專屬的旗標或報錯）
export const takeDriverFlag = (opts, a, val) => {
  if (a === '--only') opts.only.push(...String(val() ?? '').split(',').filter(Boolean))
  else if (a === '--out') opts.out = val() ?? ''
  else if (a === '--timeout') opts.timeoutMs = Number(val())
  else if (a === '--browser') opts.browser = val() ?? ''
  else return false
  return true
}
