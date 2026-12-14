import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = fileURLToPath(new URL('../../../', import.meta.url))
const UI = path.join(ROOT, 'app/ui')
const SKIP_DIRS = new Set(['vendor', 'node_modules'])
const MIN_FILES = 200

const CJK = String.raw`[㐀-鿿＀-￯　-〿]`
const TESTING = '(?:startsWith|endsWith|includes|match|matchAll|search|indexOf|lastIndexOf|test|exec)'
const RECEIVER = String.raw`\bbody\b[\w$?.()\[\]'" ]{0,40}`

const RULES = {
  bodyCallWithChinese: new RegExp(`${RECEIVER}\\.${TESTING}\\([^)\\n]*${CJK}`),
  chineseRegexTestsBody: new RegExp(String.raw`/(?![/*])(?:[^/\n\\]|\\.)*${CJK}(?:[^/\n\\]|\\.)*/[a-z]*\.(?:test|exec)\([^)\n]*\bbody\b`),
  bodyCallWithChineseRegex: new RegExp(`${RECEIVER}\\.(?:match|matchAll|search|replace|split)\\(\\s*/(?:[^/\\n\\\\]|\\\\.)*${CJK}`),
}

const isCommentLine =line => /^(\/\/|\/\*|\*)/.test(line.trim())

function rulesHit(line) {
  return Object.entries(RULES).filter(([, rx]) => rx.test(line)).map(([name]) => name)
}

function bodySentenceHits(text) {
  return text.split(/\r?\n/).flatMap((line, i) => {
    if (isCommentLine(line)) return []
    const rules = rulesHit(line)
    return rules.length ? [{ line: i + 1, rules, text: line.trim().slice(0, 120) }] : []
  })
}

const sourceFiles = dir => fs.readdirSync(dir, { withFileTypes: true }).flatMap(e => {
  const p = path.join(dir, e.name)
  if (e.isDirectory()) return SKIP_DIRS.has(e.name) ? [] : sourceFiles(p)
  return /\.(mjs|js)$/.test(e.name) ? [p] : []
})

const SHOULD_HIT = [
  ['bodyCallWithChinese', "if (!fromNotice || !body.startsWith('[收發室] ') || !/沒有經收發室收到/.test(body)) return null"],
  ['bodyCallWithChinese', "const n = body.match(/等了約\\s*(\\d+)\\s*分鐘/) ?? body.match(/(\\d+)\\s*分鐘內/)"],
  ['bodyCallWithChinese', "return String(m?.body ?? '').includes('沒有經收發室收到')"],
  ['bodyCallWithChinese', "const late = body.search(/沒有收到回覆/) >= 0"],
  ['bodyCallWithChinese', "if (m.body.endsWith('請忽略')) return"],
  ['chineseRegexTestsBody', "if (/沒有經收發室收到/.test(m.body)) return null"],
  ['chineseRegexTestsBody', "const ok = /^\\[收發室\\] /i.exec(String(m?.body ?? ''))"],
  ['bodyCallWithChineseRegex', "const rest = body.replace(/^\\[收發室\\] /, '')"],
  ['bodyCallWithChineseRegex', "const parts = body.split(/，|。/)"],
]

const SHOULD_PASS = [
  'if (NUDGE_RE.test(first.trim())) return true',
  "if (/格式不對/.test(message)) return '格式不對'",
  'if (body.includes(NUDGE_TAG)) return true',
  "const text = body.replace(REPLY_HEAD, '')",
  'const first = body.split(/\\r?\\n/)[0]',
  "if (/網路中斷/.test(e.message)) return",
  "log(`收到 ${body.length} 字`)",
  "const title = '沒有經收發室收到'",
]

test('規則抓得到舊寫法：以 body 為對象或引數、帶中文字面的比對，三種寫法各自都認得', () => {
  for (const [rule, line] of SHOULD_HIT) assert.ok(rulesHit(line).includes(rule), `${rule} 該認得：${line}`)
  const covered = new Set(SHOULD_HIT.map(([rule]) => rule))
  assert.deepEqual([...covered].sort(), Object.keys(RULES).sort(), '每一條規則都要有自己的正例，不然拿掉也不會紅')
})

test('規則不誤擋：比對常數、比對別的變數、錯誤訊息、只有字串或記錄文字的寫法不算', () => {
  for (const line of SHOULD_PASS) assert.deepEqual(rulesHit(line), [], `不該擋：${line}`)
})

test('註解行不算：整行註解裡寫到舊寫法不擋，同一句放進程式就擋', () => {
  const code = "if (!body.startsWith('[收發室] ')) return null"
  assert.equal(bodySentenceHits(`// ${code}`).length, 0)
  assert.equal(bodySentenceHits(`  * ${code}`).length, 0)
  assert.equal(bodySentenceHits(`/* ${code} */`).length, 0)
  assert.deepEqual(bodySentenceHits(`const a = 1\n${code}`).map(h => h.line), [2])
})

test('畫面程式（app/ui）不用信件內文的中文句型判斷這封信是什麼種類：種類只看 kind 與寄件人', () => {
  const files = sourceFiles(UI)
  assert.ok(files.length >= MIN_FILES, `守門沒讀到畫面程式（只掃到 ${files.length} 個檔）`)
  const rel = files.map(f => path.relative(ROOT, f).split(path.sep).join('/'))
  assert.ok(rel.includes('app/ui/lib/chat/text.mjs') && rel.includes('app/ui/lib/core/core.mjs'), '守門沒掃到收信的主檔')
  const found = files.flatMap(f => bodySentenceHits(fs.readFileSync(f, 'utf8')).map(h => `${path.relative(ROOT, f).split(path.sep).join('/')}:${h.line} ${h.rules.join('、')}：${h.text}`))
  assert.deepEqual(found, [], '不要拿信件內文裡的中文句子判斷種類：後台與橋要用結構化的信件類別（kind）與參數，畫面只讀欄位')
})
