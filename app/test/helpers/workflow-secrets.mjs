// 發版 workflow 守門共用的 secret 寫法判斷（#2770）。五份守門（Linux、電腦版、手機版、演練檔、官網部署）都只呼叫這一支，不各抄正則。
// 由來：守門原本只認 secrets.NAME 的點號寫法；GitHub 還有 secrets['NAME']（中括號）與 toJSON(secrets)（整包）兩種寫法能取到 secret，正則看不到。
// 規則：只檢 ${{ … }} 表達式裡面（可以跨行），以及不帶花括號的 if: 那一行；裡面出現 secrets 這個字（不分大小寫），後面一定要緊接「.」加大寫名稱
// （[A-Z][A-Z0-9_]*）才算合規，其餘（中括號、整包、secrets 後面直接結束、點號前後有空白、小寫名稱）一律算違規。
// 不是「整份文字裡的 secrets 都限定」：run 字串裡的 --components=secrets 不在表達式裡，不算。
// 不管的事：secrets: inherit（各守門自己有規則）、哪幾個名稱可以用（名稱白名單由各守門自己決定）、GITHUB_TOKEN 照舊算合規。
// 吃的是「已去掉註解」的文字（各守門自己的 strip）；回違規訊息陣列，空陣列＝通過。
const EXPR = /\$\{\{([\s\S]*?)\}\}/g
const IF_LINE = /^[ \t]*(?:-[ \t]+)?if[ \t]*:[ \t]*(\S.*)$/gm
const WORD = /\bsecrets\b/gi
const GOOD_TAIL = /^\.[A-Z][A-Z0-9_]*(?![A-Za-z0-9_])/

const bad = code => {
  for (const m of code.matchAll(WORD)) if (!GOOD_TAIL.test(code.slice(m.index + m[0].length))) return true
  return false
}

/** 去掉註解的 workflow 文字裡，secrets 的寫法不合規的片段（訊息陣列） */
export function secretUsageProblems(strippedText) {
  const text = String(strippedText)
  const out = new Set()
  for (const m of text.matchAll(EXPR)) if (bad(m[1])) out.add(m[1])
  for (const m of text.matchAll(IF_LINE)) if (bad(m[1])) out.add(m[1])
  return [...out].map(f => `secrets 只准寫成 secrets.大寫名稱：${f.replace(/\s+/g, ' ').trim().slice(0, 80)}`)
}
