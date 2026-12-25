import { lexJs } from './js-import-guard-2105.mjs'

const BANNED_USES = [/(?:^|\n)const BANNED_NAMES$/, /\bfor \(const [A-Za-z_$][\w$]* of BANNED_NAMES$/, /\bmakeImportViolations\(EXACT_IMPORTS, BANNED_NAMES$/, /[{,] BANNED_NAMES$/]
const BANNED_AFTER = [/^ = /, /^\)/, /^(?:\)|, OWN_DEFS\))/, /^: /]
const BANNED_KEYS = new Set(['Object', 'freeze', 'constructor', '__proto__', 'prototype', 'globalThis', 'global', 'Reflect', 'setPrototypeOf', 'defineProperty', 'defineProperties'])
const unescapeJs = text => text.replace(/\\(?:x([0-9a-fA-F]{2})|u\{([0-9a-fA-F]+)\}|u([0-9a-fA-F]{4})|(\r\n|[\s\S]))/g, (_, x, u1, u2, c) => x || u1 || u2 ? String.fromCodePoint(parseInt(x || u1 || u2, 16)) : /[\r\n\u2028\u2029]/.test(c) ? '' : c)
const subscriptsTouch = (source, masked) => {
  for (const key of masked.matchAll(/(['"`])([ \r\n\u2028\u2029]*)\1(?=[\s)\]]*:)/g)) { const text = source.substr(key.index + 1, key[2].length); if (BANNED_KEYS.has(unescapeJs(text))) return true }
  for (const open of masked.matchAll(/(?<=[\w$)\]}'"`]\s*|\?\.\s*)\[/g)) {
    const head = masked.slice(0, open.index)
    if (/(?<![\w$.])(?:in|return|typeof|case|void|delete|yield|await|instanceof|new|else|do)\s*$/.test(head) || /\bfor\s*\(\s*(?:const|let|var)\s+(?:[\w$]+|\[[\w$\s,]*\]|\{[\w$\s,:]*\})\s+of\s*$/.test(head)) continue
    let depth = 0, end = open.index
    for (; end < masked.length; end++) { if (masked[end] === '[') depth++; else if (masked[end] === ']' && --depth === 0) break }
    for (const q of masked.slice(open.index, end).matchAll(/(['"`])([ \r\n\u2028\u2029]*)\1/g)) {
      const text = source.substr(open.index + q.index + 1, q[2].length)
      if (text.includes('\\') || BANNED_KEYS.has(text)) return true
    }
  }
  return false
}
export const bannedLineOf = source => {
  const lines = source.split(/\r\n|[\n\r\u2028\u2029]/), masked = lexJs(source).masked
  const maskedLines = masked.split(/\r\n|[\n\r\u2028\u2029]/), flat = maskedLines.join('\n')
  if (flat.includes('\\') || /(?<![\w$])Object(?![\w$])(?!\.(?:freeze|keys|entries|fromEntries|isFrozen)\()/.test(flat) || /(?<![\w$])(?:globalThis|constructor|Reflect|__proto__|prototype|setPrototypeOf|defineProperty|defineProperties|global)(?![\w$])/.test(flat) || /(?<!(?<![\w$.])Object\.)(?<![\w$])freeze(?![\w$])/.test(flat)) return -1
  if (subscriptsTouch(source, masked)) return -1
  for (const m of flat.matchAll(/(?<![\w$])BANNED_NAMES(?![\w$])/g)) {
    const before = flat.slice(0, m.index + m[0].length), after = flat.slice(m.index + m[0].length)
    if (!BANNED_USES.some((re, k) => re.test(before) && BANNED_AFTER[k].test(after))) return -1
  }
  const at = maskedLines.flatMap((line, k) => line.startsWith('const BANNED_NAMES = ') ? [k] : [])
  if (at.length !== 1) return -1
  const start = maskedLines.slice(0, at[0]).reduce((n, line) => n + line.length + 1, 0), opened = flat.slice(0, start)
  if ((opened.match(/[([{]/g) ?? []).length !== (opened.match(/[)\]}]/g) ?? []).length) return -1
  if (!maskedLines[at[0]].endsWith(';') && /^\s*(?:[.([`+\-*/%?:,=<>&|^!~]|in(?:stanceof)?(?![\w$]))/.test(flat.slice(start + maskedLines[at[0]].length))) return -1
  const m = /^const BANNED_NAMES = (Object\.freeze\()?\[((?:'[A-Za-z_$][\w$]*'(?:, '[A-Za-z_$][\w$]*')*)?)\](\))?;?$/.exec(lines[at[0]])
  if (!m || !m[1] !== !m[3] || maskedLines[at[0]] !== lines[at[0]].replace(/'[^']*'/g, q => "'" + ' '.repeat(q.length - 2) + "'")) return -1
  return at[0]
}
export const bannedNamesOf = source => {
  const at = bannedLineOf(source)
  if (at < 0) return null
  const list = /\[(.*)\]/.exec(source.split(/\r\n|[\n\r\u2028\u2029]/)[at])[1]
  return list ? list.split(', ').map(q => q.slice(1, -1)) : []
}
