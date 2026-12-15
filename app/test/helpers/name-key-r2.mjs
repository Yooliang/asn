// 名字當鍵守門（#2479）的 R2：拿名字比對（==、===、!=、!==、eq_ignore_ascii_case、equals）。
// 寫死排除的幾類（指的不是夥伴名）：空值與真假值、帶副檔名的字面、typeof、錯誤類別名、目錄項目名、
// 瀏覽器事件的 target 對 currentTarget（js、html）、畫面與官網資料夾裡的全域 window。
// 另外整個檔不掃 R2 的：R2_NON_PARTNER_FILES（workflow 守門測試檔，#2769）。
import { NAME_WORD } from './name-key-words.mjs'

// 只處理 workflow 的 job 名稱與 GitHub 事件名稱（jobs 的鍵就叫 name、github.event_name）、不處理夥伴名的測試檔：
// R2 不掃它們（只排 R2，其他規則照掃）。#2766、#2767 的誤判都出在這類檔；用樣式涵蓋，新的 workflow 守門測試自動適用。
// 不做識別字排除：job 變數就叫 name，詞表又被 R2、R3、R5、R6、R7 共用，排了會漏掉真的夥伴名。
export const R2_NON_PARTNER_FILES = Object.freeze([
  /^app\/test\/(?:[^/]+\/)*[^/]*workflow-guard[^/]*\.test\.mjs$/,
  /^app\/test\/rust\/release-rehearsal-guard\.test\.mjs$/,
])
export const isR2NonPartnerFile = file => R2_NON_PARTNER_FILES.some(re => re.test(file))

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

// ── 瀏覽器事件：同一個事件物件的 target 和 currentTarget 互比 ──
const EVENT_LEFT = /(?<![\w$.])([\w$]+)\??\.(target|currentTarget)\s*$/
function isEventSelfCompare(before, after) {
  const left = EVENT_LEFT.exec(before)
  if (!left) return false
  const other = left[2] === 'target' ? 'currentTarget' : 'target'
  return new RegExp(`^\\s*${left[1].replace(/\$/g, '\\$')}\\??\\.${other}(?![\\w$]|\\s*(?:\\??\\.|[(\\[]))`).test(after)
}

// ── 畫面與官網的全域 window：前面沒有 .、引號的 window，以及 window.name ──
const PAGE_ROOTS = Object.freeze(['app/ui/', 'site_official/'])
/** 這個檔裡的 window 是不是瀏覽器的全域物件 */
export const isPageFile = file => PAGE_ROOTS.some(root => file.startsWith(root))
const bareAt = (code, i) => !/[.\w$"']/.test(code[i - 1] ?? ' ')
const isGlobalWindow = (code, start, word) => (word === 'window' && bareAt(code, start)) ||
  (word === 'name' && code.slice(start - 7, start) === 'window.' && bareAt(code, start - 7))

function isPersonCompare(code, m, { dom, page }) {
  const [start, end] = m.indices.groups.op
  if (page && isGlobalWindow(code, m.indices.groups.word[0], m.groups.word)) return false
  const lineStart = code.lastIndexOf('\n', start) + 1
  const lineEnd = code.indexOf('\n', end)
  const before = code.slice(lineStart, start)
  const after = code.slice(end, end + 200)
  if (NOT_A_PERSON_AFTER.test(after) || NOT_A_PERSON_BEFORE.some(re => re.test(before))) return false
  if (dom && isEventSelfCompare(before, after)) return false
  return !isDirEntry(code.slice(lineStart, lineEnd < 0 ? code.length : lineEnd), before, after)
}

/** dom：js、html（排除事件的 target 對 currentTarget）；page：畫面與官網資料夾（排除全域 window） */
export function findR2(code, { dom = false, page = false } = {}) {
  const hits = new Set()
  for (const re of PATTERNS) {
    for (const m of code.matchAll(re)) if (isPersonCompare(code, m, { dom, page })) hits.add(m.indices.groups.op[0])
  }
  return [...hits].sort((a, b) => a - b)
}
