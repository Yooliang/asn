// 名字當鍵守門（#2479）的規則 R1～R8。每條規則是純函式：給「去掉註解的程式碼」，回傳命中的位置清單。
// 規則目的：認人一律拿夥伴代號比對、當鍵；名字只在核准的入口換成代號。
// 名字詞表在 name-key-words.mjs（各規則共用）；R2 在 name-key-r2.mjs。
import { rustShape } from './hint-registry-scan.mjs'
import { NAME_WORD } from './name-key-words.mjs'
import { findR2 } from './name-key-r2.mjs'
import { paramRange } from './name-key-parens.mjs'

const at = (code, re) => [...code.matchAll(re)].map(m => m.index)
const unique = list => [...new Set(list)].sort((a, b) => a - b)

// ── R1：same_name( 呼叫（宣告那一行不算）──
const R1 = /(?<!\bfn\s+)\bsame_name\s*\(/g

// ── R3：用名字找東西的函式與表 ──
const R3 = [
  /\b\w+_named\s*(?:::<[^>\n]*>)?\s*\(/g,
  /(?<!["'`])\b\w*by_name\b(?!["'`])/g,
  /\bpick_\w*\s*(?:<[^>\n]*>)?\([^)\n]*\bname\b/g,
  /\b[a-z$_][\w$]*(?:Named|ByName)\s*\(/g,
  /\bpick[A-Z]\w*\s*\([^)\n]*\b(?:name|\w+Name)\b/g,
]
const findR3 = code => unique(R3.flatMap(re => at(code, re)))

// ── R4：以字串當鍵的表（bridge、launch、cli）──
const R4 = /\b(?:HashMap|BTreeMap|HashSet|BTreeSet)\s*(?:::)?\s*<\s*(?:\(\s*)?(?:std::string::)?String\b/g

// ── R5：參數用字串收夥伴名字 ──
const REF = "(?:&\\s*(?:'\\w+\\s+)?(?:mut\\s+)?)?"
const TEXT = '(?:std::string::)?(?:str|String)\\b'
const RUST_TEXT = [
  TEXT,
  `impl\\s+(?:Into|AsRef)\\s*<\\s*${REF}(?:str|String)\\s*>`,
  `(?:std::(?:sync|rc|boxed)::)?(?:Arc|Rc|Box)\\s*<\\s*(?:str|String)\\s*>`,
  `(?:std::borrow::)?Cow\\s*<\\s*'\\w+\\s*,\\s*str\\s*>`,
].join('|')
const R5_RUST = new RegExp(`(?<![\\w.:])${NAME_WORD}\\s*:\\s*${REF}(?:Option\\s*<\\s*${REF})?(?:${RUST_TEXT})`, 'g')
const R5_KOTLIN = new RegExp(`(?<![\\w.])${NAME_WORD}\\s*:\\s*String\\b`, 'g')

const within = (shape, start, end, re) => at(shape.slice(start, end), re).map(i => i + start)

function findR5Rust(code) {
  const shape = rustShape(code)   // 字串內容清掉：字串裡的假函式簽名不算
  const hits = []
  for (const m of shape.matchAll(/\bfn\s+(?:r#)?\w+/g)) {
    const range = paramRange(shape, m.index + m[0].length)
    if (range) hits.push(...within(shape, range[0], range[1], R5_RUST))
  }
  // 閉包參數 |name: &str|
  for (const m of shape.matchAll(/\|[^|{}\n;]*:[^|{}\n;]*\|/g)) hits.push(...within(shape, m.index, m.index + m[0].length, R5_RUST))
  return unique(hits)
}
function findR5Kotlin(code) {
  const hits = []
  for (const m of code.matchAll(/\bfun\b[^({=\n]*(?=\()/g)) {
    const range = paramRange(code, m.index + m[0].length)
    if (range) hits.push(...within(code, range[0], range[1], R5_KOTLIN))
  }
  return unique(hits)
}

// ── R6：前端用名字組鍵 ──
// 名字類的字：詞表，加上 ownerAgent、newName 這類結尾
const PERSON = `(?<![\\w$])(?:${NAME_WORD}|\\w*(?:Agent|Name))(?![\\w$])`
const R6 = [
  /(?<![\w$])n:(\$\{[^{}\n]*\})\//dg,
  /(\$\{[^{}\n]*\})~\$\{/dg,
  /(\$\{[^{}\n]*node[^{}\n]*\})\$\{SEP\}\$\{/dg,
  // 「節點/名字」組鍵
  new RegExp(`(\\$\\{[^{}\\n]*(?:node|Node|NODE)[^{}\\n]*\\})\\/\\$\\{[^{}\\n]*${PERSON}[^{}\\n]*\\}`, 'dg'),
]
// friendId(…) 的參數裡有名字類的字就算；參數裡再包幾層括號都看得到
const nameArg = new RegExp(PERSON)
const friendIdByName = code => at(code, /\bfriendId\(/g).filter(i => {
  const range = paramRange(code, i + 'friendId'.length)
  return range && nameArg.test(code.slice(range[0], range[1]))
})
// 位置一律取第一個 ${：同一個樣板被兩個樣式比中只算一次
const findR6 = code => unique([...friendIdByName(code), ...R6.flatMap(re => [...code.matchAll(re)].map(m => m.indices[1][0]))])

// ── R7：後台（切點之後或 base 沒有的 migration、Edge 函式）用名字認人 ──
const R7 = [
  /\bp_(?:name|agent|window_name|window|to_agent|from_agent|new_name|target)\b/g,
  /\b(?:current_name|to_agent)[ \t]*=(?![=>])/g,
  /\blower\(\s*(?:\w+\.)*(?:name|current_name)\s*\)\s*=(?![=>])/gi,
  /\.eq\(\s*(["'`])(?:current_name|to_agent)\1/g,
]
export const findR7 = code => unique(R7.flatMap(re => at(code, re)))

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
  '指的不是夥伴名（程序、工具、設備名）時，把欄位或變數改成講得出它是什麼的名字；not-partner.json 只准減少，程式裡的註記不能豁免。\n' +
  '可以登記放行的兩種情形（格式寫在各檔的 note）：後台函式重定義或呼叫既有函式 → test/name-key-baseline/redefine.json；' +
  '搬檔、拆檔 → test/name-key-baseline/moves.json，並手動把新路徑寫進區塊基準、舊路徑改小。'

const isEdge = f => f.startsWith('supabase/functions/')
const isBridgeLaunchCli = f => /^relay\/asn\/src-tauri\/src\/(?:bridge|launch|cli)\//.test(f)
const findR2Ui = code => findR2(code, { dom: true })

/** lang：rs、js（含 ts）、html、sql、kt。find 依語言分；applies 再依路徑限縮 */
export const RULES = Object.freeze([
  { id: 'R1', title: 'same_name( 呼叫', find: { rs: c => at(c, R1) } },
  { id: 'R2', title: '拿名字比對（.name ==、.agent ===、eq_ignore_ascii_case 這類）', find: { rs: findR2, js: findR2Ui, html: findR2Ui, kt: findR2 } },
  { id: 'R3', title: '用名字找東西的函式或表（*_named、by_name、pick_*(…name）', find: { rs: findR3, js: findR3, html: findR3, kt: findR3 } },
  { id: 'R4', title: '以字串當鍵的表（bridge、launch、cli）', find: { rs: c => at(c, R4) }, applies: isBridgeLaunchCli },
  { id: 'R5', title: '參數用字串收夥伴名字（name、agent、target、*_name、*_agent 這類）', find: { rs: findR5Rust, kt: findR5Kotlin } },
  { id: 'R6', title: '前端用名字組鍵', find: { js: findR6, html: findR6 } },
  { id: 'R7', title: '後台用名字認人（p_name／p_agent／p_target 這類參數、current_name =、to_agent =、lower(name) =）', find: { sql: findR7, js: findR7 }, applies: (f, lang) => lang === 'sql' || isEdge(f) },
])
export const RULE_IDS = RULES.map(r => r.id)

/** R8：名字入口的呼叫處。jsFunctions 是資料檔裡列的畫面端入口函式名 */
export function findEntryCalls(code, lang, jsFunctions = []) {
  const names = lang === 'rs' ? ['resolve_typed', 'resolve_address'] : lang === 'js' || lang === 'html' ? jsFunctions : []
  return names.flatMap(fn => at(code, new RegExp(`(?<!\\b(?:fn|function)\\s+)(?<![\\w$])${fn}\\s*(?:::<[^>\\n]*>)?\\(`, 'g')).map(index => ({ fn, index })))
}
