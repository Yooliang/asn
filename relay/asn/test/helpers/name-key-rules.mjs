// 名字當鍵守門（#2479）的規則 R1～R8。每條規則是純函式：給「去掉註解的程式碼」，回傳命中的位置清單。
// 規則目的：認人一律拿夥伴代號比對、當鍵；名字只在核准的入口換成代號。
import { rustShape } from './hint-registry-scan.mjs'

const at = (code, re) => [...code.matchAll(re)].map(m => m.index)

// ── R1：same_name( 呼叫（宣告那一行不算）──
const R1 = /(?<!\bfn\s+)\bsame_name\s*\(/g

// ── R2：拿名字比對 ──
const NAMES = '(?:name|agent|window|partner|new_name|old_name|newName|oldName|window_name|windowName|to_agent|from_agent|current_name)'
// 比對前後允許的「不改變它是名字」的呼叫；.len() 之類不在內，比的就不是名字了
const KEEP = '(?:\\??\\.(?:as_str|as_deref|as_ref|trim|to_lowercase|to_string|clone|toLowerCase|toUpperCase|normalize)\\([^()\\n]*\\))*'
const OP = '(?<![<>=!])(===|!==|==|!=)'
// 左邊是名字：x.name ==、agent !==、x["window"] ==
const R2_LEFT = new RegExp(`(?<![\\w$])${NAMES}(?![\\w$])(?:["']\\s*\\])?(?:\\(\\))?${KEEP}\\s*${OP}`, 'dg')
// 右邊是名字：== name、!= w.name、== Some(name)
const R2_RIGHT = new RegExp(`${OP}\\s*(?:Some\\(\\s*)?(?:[&*]\\s*)*(?:[A-Za-z_$][\\w$]*(?:\\(\\))?\\??\\.)*${NAMES}(?![\\w$])(?:\\(\\))?${KEEP}(?![ \\t]*(?:[(\\[]|\\??\\.|::))`, 'dg')
const FILE_EXT = '(?:exe|dll|rs|json|jsonl|md|mjs|js|ts|toml|ps1|sh|log|txt|yml|html|css|png|sql|kt|py)'
// 另一邊是這些就不是「拿名字找人」：空值、真假值、帶副檔名的字面（程序名、檔名）
const NOT_A_PERSON_AFTER = new RegExp(`^\\s*(?:Some\\(\\s*)?(?:""|''|null\\b|undefined\\b|None\\b|true\\b|false\\b|(["'\`])(?:(?!\\1)[^\\n])*\\.${FILE_EXT}\\1)`)
const NOT_A_PERSON_BEFORE = new RegExp(`(?:\\btypeof\\s+[\\w$.?\\[\\]()'"]*|(["'\`])[^"'\`\\n]*\\.${FILE_EXT}\\1)\\s*$`)

function findR2(code) {
  const hits = new Set()
  for (const re of [R2_LEFT, R2_RIGHT]) {
    for (const m of code.matchAll(re)) {
      const [opStart, opEnd] = m.indices[1]
      const before = code.slice(code.lastIndexOf('\n', opStart) + 1, opStart)
      const after = code.slice(opEnd, opEnd + 200)
      if (!NOT_A_PERSON_BEFORE.test(before) && !NOT_A_PERSON_AFTER.test(after)) hits.add(opStart)
    }
  }
  return [...hits].sort((a, b) => a - b)
}

// ── R3：用名字找東西的函式與表 ──
const R3 = [
  /\b\w+_named\s*(?:::<[^>\n]*>)?\s*\(/g,
  /(?<!["'`])\b\w*by_name\b(?!["'`])/g,
  /\bpick_\w*\s*(?:<[^>\n]*>)?\([^)\n]*\bname\b/g,
  /\b[a-z$_][\w$]*(?:Named|ByName)\s*\(/g,
  /\bpick[A-Z]\w*\s*\([^)\n]*\b(?:name|\w+Name)\b/g,
]
const findR3 = code => [...new Set(R3.flatMap(re => at(code, re)))].sort((a, b) => a - b)

// ── R4：以字串當鍵的表（bridge、launch、cli）──
const R4 = /\b(?:HashMap|BTreeMap|HashSet|BTreeSet)\s*(?:::)?\s*<\s*(?:\(\s*)?(?:std::string::)?String\b/g

// ── R5：參數用字串收夥伴名字 ──
const R5_RUST = /(?<![\w.:])(?:name|partner|target|window|agent)\s*:\s*(?:&\s*(?:'\w+\s+)?(?:mut\s+)?)?(?:Option\s*<\s*(?:&\s*(?:'\w+\s+)?)?)?(?:str|String)\b/g
const R5_KOTLIN = /(?<![\w.])(?:name|partner|target|window|agent)\s*:\s*String\b/g

// 從 from 起找參數列的左括號（跳過泛型 <…> 裡的括號），回傳 [開, 關] 位置；沒有就 null
function paramRange(shape, from) {
  let angle = 0
  let i = from
  for (; i < shape.length; i++) {
    const c = shape[i]
    if (c === '(' && angle === 0) break
    if (c === '<') angle++
    else if (c === '>' && shape[i - 1] !== '-') angle--
    else if (c === '{' || c === ';') return null
  }
  let depth = 0
  for (let j = i; j < shape.length; j++) {
    if (shape[j] === '(') depth++
    else if (shape[j] === ')' && --depth === 0) return [i, j]
  }
  return null
}
const within = (shape, start, end, re) => at(shape.slice(start, end), re).map(i => i + start)

function findR5Rust(code) {
  const shape = rustShape(code)   // 字串內容清掉：字串裡的假函式簽名不算
  const hits = new Set()
  for (const m of shape.matchAll(/\bfn\s+(?:r#)?\w+/g)) {
    const range = paramRange(shape, m.index + m[0].length)
    if (range) for (const i of within(shape, range[0], range[1], R5_RUST)) hits.add(i)
  }
  // 閉包參數 |name: &str|
  for (const m of shape.matchAll(/\|[^|{}\n;]*:[^|{}\n;]*\|/g)) for (const i of within(shape, m.index, m.index + m[0].length, R5_RUST)) hits.add(i)
  return [...hits].sort((a, b) => a - b)
}
function findR5Kotlin(code) {
  const hits = new Set()
  for (const m of code.matchAll(/\bfun\b[^({=\n]*(?=\()/g)) {
    const range = paramRange(code, m.index + m[0].length)
    if (range) for (const i of within(code, range[0], range[1], R5_KOTLIN)) hits.add(i)
  }
  return [...hits].sort((a, b) => a - b)
}

// ── R6：前端用名字組鍵 ──
const R6 = [
  /(?<![\w$])n:\$\{[^{}\n]*\}\//g,
  /\$\{[^{}\n]*\}~\$\{/g,
  /\$\{[^{}\n]*node[^{}\n]*\}\$\{SEP\}\$\{/g,
]
// friendId(…) 的參數裡有 agent／name（含 newName 這類）就算；參數裡再包幾層括號都看得到
const nameArg = /\b\w*(?:[Aa]gent|[Nn]ame)\b/
const friendIdByName = code => at(code, /\bfriendId\(/g).filter(i => {
  const range = paramRange(code, i + 'friendId'.length)
  return range && nameArg.test(code.slice(range[0], range[1]))
})
const findR6 = code => [...new Set([...friendIdByName(code), ...R6.flatMap(re => at(code, re))])].sort((a, b) => a - b)

// ── R7：後台（切點之後的 migration、Edge 函式）用名字認人 ──
const R7 = /\bp_(?:name|agent|window_name)\b|\b(?:current_name|to_agent)[ \t]*=(?![=>])/g

/** 入口函式在 SQL 檔裡的範圍（create … function 名字( … $$ 本體 $$），裡面的比對放行 */
export function sqlFunctionRanges(code, names) {
  return names.flatMap(name => {
    const head = new RegExp(`create\\s+(?:or\\s+replace\\s+)?function\\s+${name.replace(/\./g, '\\.')}\\s*\\(`, 'gi')
    return [...code.matchAll(head)].map(m => {
      const open = /\$\w*\$/g
      open.lastIndex = m.index
      const tag = open.exec(code)
      const close = tag ? code.indexOf(tag[0], tag.index + tag[0].length) : -1
      return [m.index, close < 0 ? m.index : close + tag[0].length]
    })
  })
}

export const ADVICE = '改用代號：認人一律拿夥伴代號（partner_id）比對、當鍵；名字只在兩類入口（使用者打字、寄信位址）換成代號。' +
  '指的不是夥伴名（程序、工具、設備名）時，把欄位或變數改成講得出它是什麼的名字；not-partner.json 只准減少，程式裡的註記不能豁免。'

const isEdge = f => f.startsWith('supabase/functions/')
const isBridgeLaunchCli = f => /^relay\/asn\/src-tauri\/src\/(?:bridge|launch|cli)\//.test(f)

/** lang：rs、js（含 ts）、html、sql、kt。find 依語言分；applies 再依路徑限縮 */
export const RULES = Object.freeze([
  { id: 'R1', title: 'same_name( 呼叫', find: { rs: c => at(c, R1) } },
  { id: 'R2', title: '拿名字比對（.name ==、.agent ===、window == 這類）', find: { rs: findR2, js: findR2, html: findR2, kt: findR2 } },
  { id: 'R3', title: '用名字找東西的函式或表（*_named、by_name、pick_*(…name）', find: { rs: findR3, js: findR3, html: findR3, kt: findR3 } },
  { id: 'R4', title: '以字串當鍵的表（bridge、launch、cli）', find: { rs: c => at(c, R4) }, applies: isBridgeLaunchCli },
  { id: 'R5', title: '參數用字串收夥伴名字（name／partner／target／window／agent）', find: { rs: findR5Rust, kt: findR5Kotlin } },
  { id: 'R6', title: '前端用名字組鍵', find: { js: findR6, html: findR6 } },
  { id: 'R7', title: '後台用名字認人（p_name／p_agent／p_window_name、current_name =、to_agent =）', find: { sql: c => at(c, R7), js: c => at(c, R7) }, applies: (f, lang) => lang === 'sql' || isEdge(f) },
])
export const RULE_IDS = RULES.map(r => r.id)

/** R8：名字入口的呼叫處。jsFunctions 是資料檔裡列的畫面端入口函式名 */
export function findEntryCalls(code, lang, jsFunctions = []) {
  const names = lang === 'rs' ? ['resolve_typed', 'resolve_address'] : lang === 'js' || lang === 'html' ? jsFunctions : []
  return names.flatMap(fn => at(code, new RegExp(`(?<!\\b(?:fn|function)\\s+)(?<![\\w$])${fn}\\s*(?:::<[^>\\n]*>)?\\(`, 'g')).map(index => ({ fn, index })))
}
