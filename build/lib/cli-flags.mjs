// 命令列旗標的共同讀法（#2479 清債：hit-targets、settings-effects、ui-shots-lib 各抄了一份）。
// 沒有 import 任何本機檔（只用 node 內建模組），誰都能放心 import。
import os from 'node:os'
import path from 'node:path'

// 命令列腳本的結果行：「通過：…」或「失敗：…」（r.ok、r.message）
export const printVerdict = r => console.log(`${r.ok ? '通過' : '失敗'}：${r.message}`)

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

// --out 沒給時放系統暫存資料夾底下的 tmpName（hit-targets、settings-effects、ui-shots 共用）；回絕對路徑
export const outDirOf = (out, tmpName) => path.resolve(out || path.join(os.tmpdir(), tmpName))

// 「--旗標 檔案」成對的讀法（hooks-probe、hooks-proof、hooks-marker-scan 共用）：allowed＝收哪幾個旗標。
// 回 { pairs: [[旗標, 檔案], …] }；旗標不認得、或旗標後面沒接檔案，回 { error }
export const parseFileFlags = (argv, allowed) => {
  const pairs = []
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (!allowed.includes(a)) return { error: `不認得的參數：${a}` }
    const file = argv[++i]
    if (!file) return { error: `${a} 後面要接檔案` }
    pairs.push([a, file])
  }
  return { pairs }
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

export const laneCount = text => (/^[1-9]\d?$/.test(String(text ?? '')) ? Number(text) : 0)
