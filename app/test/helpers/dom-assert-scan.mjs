// 掃測試檔：把「畫面元素」直接交給斷言比對的寫法（asn#3219）。
// 為什麼不准：斷言失敗時 node 為了印「期望值與實際值的差異」，會把元素連同它所在的整棵 happy-dom 畫面樹遞迴印出來，
// 一個失敗案例就吃數十 GB 記憶體（2026-12-09 工作機因此虛擬記憶體耗盡，ASN 電腦版被連帶中止，#3217）。
// 改法：「沒有這個元素」用 helpers/render.mjs 的 assertNoEl(根, 選擇器, 說明)；「有」用 assert.ok(元素, 說明)；要比內容就先取文字或屬性再比。
// 只認「呼叫」形式：.find(…)、.querySelector(…)、.closest(…)、.findByText(…)、.getElementById(…) 的結果，
// 以及 .findAll(…)／.querySelectorAll(…)（可再接 .filter／.slice）的元素陣列，直接當 equal／deepEqual 系列斷言的參數。
// .find 的參數是箭頭函式或 function 的是陣列的 find（比的是資料不是元素），不算。取了 .textContent／.getAttribute(…)／.length 之後比的是字串或數字，也不算。

const COMPARES = /\bassert\.(?:equal|strictEqual|deepEqual|deepStrictEqual|notEqual|notStrictEqual|notDeepEqual|notDeepStrictEqual)\(/g
const ELEMENT_CALLS = new Set(['find', 'querySelector', 'closest', 'findByText', 'getElementById'])
const ELEMENT_LIST_LAST = new Set(['findAll', 'querySelectorAll', 'filter', 'slice'])
const OPEN = '([{'
const CLOSE = ')]}'

// 從 src[i]（引號）開始，回傳字串結尾（含）的位置；樣板字串裡的 ${…} 內層括號不另外處理（測試檔裡的比較式不會把斷言放進樣板字串）
function skipString(src, i) {
  const q = src[i]
  for (let j = i + 1; j < src.length; j++) {
    if (src[j] === '\\') j++
    else if (src[j] === q) return j
  }
  return src.length - 1
}

// 讀 assert.xxx( 之後的參數（只切頂層的逗號），回傳 { args, end }；括號沒配成對回 null
export function readArgs(src, openParen, mask = insideLiterals(src)) {
  const args = []
  let depth = 0
  let start = openParen + 1
  for (let i = openParen + 1; i < src.length; i++) {
    const c = src[i]
    if (mask[i]) continue // 字串、正規表示式、註解裡的括號與逗號不算
    if (OPEN.includes(c)) depth++
    else if (CLOSE.includes(c)) {
      if (depth === 0) { args.push(src.slice(start, i)); return { args, end: i } }
      depth--
    } else if (c === ',' && depth === 0) { args.push(src.slice(start, i)); start = i + 1 }
  }
  return null
}

// 一個參數是不是「元素呼叫的結果」：最後一個呼叫是 find／querySelector／closest…，且不是陣列的 find（參數沒有箭頭函式）
export function isElementExpr(arg) {
  const s = arg.trim()
  if (!s.endsWith(')') || /^(?:[!+\-~]|typeof\b|void\b)/.test(s)) return false // !!元素、typeof 之類取到的是布林或字串，不是元素
  // 由尾端往回配對，找最後一個呼叫的左括號
  let depth = 0
  let open = -1
  for (let i = s.length - 1; i >= 0; i--) {
    const c = s[i]
    if (c === ')') depth++
    else if (c === '(') { depth--; if (depth === 0) { open = i; break } }
  }
  if (open < 1) return false
  const name = /\.\s*([A-Za-z_$][\w$]*)\s*$/.exec(s.slice(0, open))?.[1] // 一定是「某個東西.方法(…)」，單獨一個 find(…) 函式不算
  if (!name) return false
  const inner = s.slice(open + 1, -1)
  // 元素陣列：findAll／querySelectorAll 的結果，或它接 filter／slice 之後（接 map 取文字就不是元素了）
  if (ELEMENT_LIST_LAST.has(name) && /\b(?:findAll|querySelectorAll)\(/.test(s)) return true
  if (!ELEMENT_CALLS.has(name)) return false
  return !(/=>|\bfunction\b/.test(inner))
}

// 標出「字串、樣板字串、正規表示式、註解」裡面的位置（1＝在裡面）：寫在說明字串或註解裡的 assert.equal(…) 不算
export function insideLiterals(src) {
  const mask = new Uint8Array(src.length)
  const fill = (from, to) => { for (let k = from; k <= to && k < src.length; k++) mask[k] = 1 }
  let prev = '\n' // 上一個非空白字元（判斷 / 是除號還是正規表示式的開頭）
  for (let i = 0; i < src.length; i++) {
    const c = src[i]
    if (c === '"' || c === "'" || c === '`') { const e = skipString(src, i); fill(i, e); i = e; prev = c; continue }
    if (c === '/' && src[i + 1] === '/') { const e = src.indexOf('\n', i); const to = e < 0 ? src.length - 1 : e - 1; fill(i, to); i = to; continue }
    if (c === '/' && src[i + 1] === '*') { const e = src.indexOf('*/', i + 2); const to = e < 0 ? src.length - 1 : e + 1; fill(i, to); i = to; continue }
    if (c === '/' && '([,=:!&|?{};\n'.includes(prev)) {
      let j = i + 1
      for (let inClass = false; j < src.length && src[j] !== '\n'; j++) {
        if (src[j] === '\\') j++
        else if (src[j] === '[') inClass = true
        else if (src[j] === ']') inClass = false
        else if (src[j] === '/' && !inClass) break
      }
      fill(i, j); i = j; prev = '/'; continue
    }
    if (!/\s/.test(c)) prev = c
  }
  return mask
}

// 回傳 [{ line, text }]：每一個把元素交給斷言比對的位置（行號從 1 起算）
export function scanDomAsserts(src) {
  const out = []
  const mask = insideLiterals(src)
  for (const m of src.matchAll(COMPARES)) {
    if (mask[m.index]) continue
    const read = readArgs(src, m.index + m[0].length - 1, mask)
    if (!read) continue
    if (read.args.slice(0, 2).some(isElementExpr)) {
      const line = src.slice(0, m.index).split('\n').length
      out.push({ line, text: src.slice(m.index, read.end + 1).replace(/\s+/g, ' ').slice(0, 120) })
    }
  }
  return out
}
