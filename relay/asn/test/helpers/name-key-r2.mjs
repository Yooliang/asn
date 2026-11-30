// 名字當鍵守門（#2479）的 R2：拿名字比對（==、===、!=、!==、eq_ignore_ascii_case、equals）。
// 寫死排除的幾類（指的不是夥伴名）：空值與真假值、帶副檔名的字面、typeof、錯誤類別名、目錄項目名、畫面端的全域 window。
import { NAME_WORD } from './name-key-words.mjs'

// 比對前後允許的「不改變它是名字」的呼叫；.len() 之類不在內，比的就不是名字了
const KEEP = '(?:\\??\\.(?:as_str|as_deref|as_ref|trim|to_lowercase|to_string|clone|toLowerCase|toUpperCase|normalize)\\([^()\\n]*\\))*'
// op 群＝回報的位置
const OP = '(?<op>(?<![<>=!])(?:===|!==|==|!=))'
const CALL = '(?<op>\\??\\.(?:eq_ignore_ascii_case|equals)\\s*\\()'
// 名字寫在比對前面：x.name、agent、x["window"]
const NAME_BEFORE = `(?<![\\w$])(?<word>${NAME_WORD})(?![\\w$])(?:["']\\s*\\])?(?:\\(\\))?${KEEP}\\s*`
// 名字寫在比對後面：name、w.name、Some(name)
const NAME_AFTER = `\\s*(?:Some\\(\\s*)?(?:[&*]\\s*)*(?:[A-Za-z_$][\\w$]*(?:\\(\\))?\\??\\.)*(?<word>${NAME_WORD})(?![\\w$])(?:\\(\\))?${KEEP}(?![ \\t]*(?:[(\\[]|\\??\\.|::))`
const PATTERNS = [`${NAME_BEFORE}${OP}`, `${OP}${NAME_AFTER}`, `${NAME_BEFORE}${CALL}`, `${CALL}${NAME_AFTER}`].map(p => new RegExp(p, 'dg'))

const FILE_EXT = '(?:exe|dll|rs|json|jsonl|md|mjs|js|ts|toml|ps1|sh|log|txt|yml|html|css|png|sql|kt|py)'
const fileLiteral = q => `(?<${q}>["'\`])(?:(?!\\k<${q}>)[^\\n])*\\.${FILE_EXT}\\k<${q}>`
const errorLiteral = q => `(?<${q}>["'\`])[A-Z]\\w*Error\\k<${q}>`
// 另一邊是這些就不是「拿名字找人」：空值、真假值、帶副檔名的字面、錯誤類別名
const NOT_A_PERSON_AFTER = new RegExp(`^\\s*(?:Some\\(\\s*)?(?:""|''|null\\b|undefined\\b|None\\b|true\\b|false\\b|${fileLiteral('f')}|${errorLiteral('e')})`)
const NOT_A_PERSON_BEFORE = [/\btypeof\s+[\w$.?\[\]()'"]*\s*$/, new RegExp(`${fileLiteral('f')}\\s*$`), new RegExp(`${errorLiteral('e')}\\s*$`)]

// ── 目錄項目名 ──
const FILE_NAME_LEFT = /\.file_name\(\)(?:\.\w+\([^()\n]*\))*\s*$/
const FILE_NAME_RIGHT = /^\s*(?:Some\(\s*)?(?:[&*]\s*)*(?:[\w$]+\.)*file_name\(\)/
// 同一行裡確定是目錄項目的變數：呼叫了 isDirectory／isFile，或是讀目錄結果的回呼參數
const DIRENT = [/(?<![\w$.])([\w$]+)\??\.(?:isDirectory|isFile|isSymbolicLink)\(/g, /\breaddir(?:Sync)?\s*\(.*?(?<![\w$.])([\w$]+)\s*=>/g]
function isDirEntry(line, before, after) {
  if (FILE_NAME_LEFT.test(before) || FILE_NAME_RIGHT.test(after)) return true
  const entries = DIRENT.flatMap(re => [...line.matchAll(re)].map(m => m[1].replace(/\$/g, '\\$')))
  return entries.some(v => new RegExp(`(?<![\\w$.])${v}\\??\\.name[\\s)]*$`).test(before) || new RegExp(`^\\s*${v}\\??\\.name(?![\\w$])`).test(after))
}

// ── 畫面端的全域 window：前面沒有 .、引號的 window，以及 window.name ──
const bareAt = (code, i) => !/[.\w$"']/.test(code[i - 1] ?? ' ')
const isGlobalWindow = (code, start, word) => (word === 'window' && bareAt(code, start)) ||
  (word === 'name' && code.slice(start - 7, start) === 'window.' && bareAt(code, start - 7))

function isPersonCompare(code, m, dom) {
  const [start, end] = m.indices.groups.op
  if (dom && isGlobalWindow(code, m.indices.groups.word[0], m.groups.word)) return false
  const lineStart = code.lastIndexOf('\n', start) + 1
  const lineEnd = code.indexOf('\n', end)
  const before = code.slice(lineStart, start)
  const after = code.slice(end, end + 200)
  if (NOT_A_PERSON_AFTER.test(after) || NOT_A_PERSON_BEFORE.some(re => re.test(before))) return false
  return !isDirEntry(code.slice(lineStart, lineEnd < 0 ? code.length : lineEnd), before, after)
}

/** dom：畫面端（js、html），要排除全域 window */
export function findR2(code, { dom = false } = {}) {
  const hits = new Set()
  for (const re of PATTERNS) {
    for (const m of code.matchAll(re)) if (isPersonCompare(code, m, dom)) hits.add(m.indices.groups.op[0])
  }
  return [...hits].sort((a, b) => a - b)
}
