// 名字當鍵守門（#2479）的括號配對工具。

/** 從 open（左括號的位置）找配對的右括號位置；沒收尾回 -1 */
export function closingParen(code, open) {
  let depth = 0
  for (let j = open; j < code.length; j++) {
    if (code[j] === '(') depth++
    else if (code[j] === ')' && --depth === 0) return j
  }
  return -1
}

/** 往回找包住 from 的左括號位置；沒有回 -1 */
export function enclosingParen(code, from) {
  let depth = 0
  for (let j = from - 1; j >= 0; j--) {
    if (code[j] === ')') depth++
    else if (code[j] === '(') {
      if (depth === 0) return j
      depth--
    }
  }
  return -1
}

/** open 到 index 之間，到 index 為止還沒收尾（包住 index）的左大括號位置，由外到內 */
export function enclosingBraces(code, open, index) {
  const stack = []
  for (let j = open + 1; j < index; j++) {
    if (code[j] === '{') stack.push(j)
    else if (code[j] === '}') stack.pop()
  }
  return stack
}

/** 從 from 起找參數列的左括號（跳過泛型 <…> 裡的括號），回傳 [開, 關] 位置；沒有就 null */
export function paramRange(shape, from) {
  let angle = 0
  let i = from
  for (; i < shape.length; i++) {
    const c = shape[i]
    if (c === '(' && angle === 0) break
    if (c === '<') angle++
    else if (c === '>' && shape[i - 1] !== '-') angle--
    else if (c === '{' || c === ';') return null
  }
  const close = closingParen(shape, i)
  return close < 0 ? null : [i, close]
}
