const CODE_HEAD = /^\s*\[(?=[^\]]{1,80}\])([a-z][a-z0-9_]*:[a-z][a-z0-9_]*)\]/

const jsonEnd = s => {
  let depth = 0
  let quoted = false
  for (let i = 0; i < s.length; i++) {
    const c = s[i]
    if (quoted) {
      if (c === '\\') i++
      else if (c === '"') quoted = false
    } else if (c === '"') quoted = true
    else if (c === '{') depth++
    else if (c === '}' && --depth === 0) return i + 1
  }
  return 0
}

const splitParams = s => {
  const end = s.startsWith('{') ? jsonEnd(s) : 0
  if (!end) return { text: s }
  try { return { params: JSON.parse(s.slice(0, end)), text: s.slice(end) } } catch { return { text: s } }
}

export const splitCode = s => {
  const raw = String(s ?? '')
  const head = CODE_HEAD.exec(raw)
  if (!head) return { text: raw }
  const { params, text } = splitParams(raw.slice(head[0].length))
  return { code: head[1], params, text: text.trimStart() }
}

export const stripCode = s => splitCode(s).text
