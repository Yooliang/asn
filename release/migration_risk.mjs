const TOKEN = /--[^\n]*|\/\*[\s\S]*?\*\/|'(?:[^']|'')*'|\$([A-Za-z_]*)\$[\s\S]*?\$\1\$/g

const uncommented = sql => sql.replace(/--[^\n]*|\/\*[\s\S]*?\*\//g, ' ')

const SCHEDULE_CALL = /\bcron\s*\.\s*schedule(_in_database)?\s*\([^;]*$/i
const scheduledText = (before, token) => token.startsWith("'") && SCHEDULE_CALL.test(before) ? ` ${token.slice(1, -1).replaceAll("''", "'")} ` : ' '

function executable(sql) {
  let out = ''
  let at = 0
  for (const hit of sql.matchAll(TOKEN)) {
    out += sql.slice(at, hit.index)
    at = hit.index + hit[0].length
    if (hit[1] === undefined) out += scheduledText(out, hit[0])
    else if (/\bas\s*$/i.test(out)) out += ' '
    else out += ` ${uncommented(hit[0].slice(hit[1].length + 2, -(hit[1].length + 2)))} `
  }
  return out + sql.slice(at)
}

const SKIPPED_STATEMENT = /^\s*(grant|revoke|create\s+(or\s+replace\s+)?(constraint\s+)?trigger)\b/i

const RULES = [
  ['刪掉資料表或型別', /\bdrop\s+(table|schema|database|materialized\s+view|type|domain|extension)\b/i],
  ['清空資料表', /\btruncate\b/i],
  ['刪資料列', /\bdelete\s+from\b/i],
  ['刪欄位', /\balter\s+table\b[\s\S]*\bdrop\s+(?!constraint\b|default\b|not\s+null\b|identity\b|expression\b)/i],
  ['改欄位型別', /\balter\s+(column\s+)?"?\w+"?\s+(set\s+data\s+)?type\b/i],
  ['整欄改寫資料', /^\s*update\b(?![\s\S]*\bwhere\b)/i],
]

export function destructiveParts(sql) {
  const statements = executable(String(sql)).split(';').filter(s => !SKIPPED_STATEMENT.test(s))
  return RULES.filter(([, rule]) => statements.some(s => rule.test(s))).map(([label]) => label)
}
