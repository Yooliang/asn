import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { isRustTestFile, rustNoComments, rustShape } from '../helpers/rust-source-scan.mjs'

const REPO = fileURLToPath(new URL('../../../', import.meta.url))
const DOC = 'docs/電腦版通知內文盤點.md'
const TOPICS_DOC = 'docs/通知種類.md'
const RUST = 'app/src-tauri/src'
const CATALOG = `${RUST}/launch/screen_catalog.rs`
const read = rel => fs.readFileSync(path.join(REPO, rel), 'utf8').replace(/\r\n/g, '\n')

const EXIT_HEAD = ['檔案', '函式', '出口', '次數', '通知代碼', '讀的是誰', '內文在哪裡組', '帶哪些參數']
const SCREEN_HEAD = ['畫面代號', '讀的是誰', '帶哪些參數']
const NOT_SENT_HEAD = ['通知代碼', '為什麼電腦版沒有出口']
const NO_EXIT_HEAD = ['檔案', '實際做什麼']
const READERS = ['人', 'AI', '人或 AI', '人與 AI', '記錄', '不定']
const NO_TOPIC = '—'

const TEST_ITEM = /#\[cfg\(test\)\](?:\s*#\[[^\]]*\])*\s*(?:pub(?:\([^)]*\))?\s+)?(?:async\s+)?(?:mod|fn|impl|struct|enum|trait|const|static|use)\b/g
const NOT_ACTION = new Set(['is_notice'])
const ACTION = /"([a-z]+(?:_[a-z]+)*_(?:notice|alert)|chat_note|acct_report|device_key_publish|inbox_hold_until)"/g
const SEND = /(?:\.|::)(?:api|api_status|api_with|call|signed_\w+)\(\s*"(send|room_post)"/g
const METHODS = ['waiting_notice', 'waiting_notice_ok', 'owner_waiting_notice', 'handoff_wait_notice', 'send_back', 'send_back_kept', 'tell_timeout', 'post_room_notice_kept', 'told_window', 'tell_window', 'tell_window_pid', 'post_room', 'post_room_why', 'send_notice', 'finish_job', 'spawn_job', 'chat_note', 'chat_note_within', 'notify_owner', 'tell_user']
const METHOD = new RegExp(`(?:\\.|::)\\s*(${METHODS.join('|')})\\s*\\(`, 'g')
const FREE = /(?<!\bfn\s+)\b(send_chat_note|live::alert|window_tells\.push|post_letter|local_mail\.put)\s*\(/g
const FIELD = /\.(notify)\)\s*\(/g
const ENV_TELL = /\.(tell)\s*\(/g
const BRIDGE_LOG = /\b(ui_log::append)\s*\(/g

const blank = s => s.replace(/[^\n]/g, ' ')
function production(text) {
  let code = rustNoComments(text), shape = rustShape(text)
  for (const m of [...shape.matchAll(TEST_ITEM)]) {
    let end = m.index + m[0].length
    while (end < shape.length && shape[end] !== '{' && shape[end] !== ';') end++
    for (let depth = 0; shape[end] === '{' || depth > 0; end++) {
      if (end >= shape.length) break
      if (shape[end] === '{') depth++
      else if (shape[end] === '}' && --depth === 0) break
    }
    const cut = s => s.slice(0, m.index) + blank(s.slice(m.index, end + 1)) + s.slice(end + 1)
    code = cut(code)
    shape = cut(shape)
  }
  return { code, shape }
}

function scanExits(rel, text) {
  const { code, shape } = production(text)
  const owners = [...shape.matchAll(/\b(fn|const)\s+([\p{L}_][\p{L}\p{N}_]*)/gu)]
  const hits = []
  const collect = (re, src) => {
    for (const m of src.matchAll(re)) {
      if (NOT_ACTION.has(m[1])) continue
      const owner = owners.filter(o => o.index < m.index && (o[1] === 'fn' || !shape.slice(o.index, m.index).includes(';'))).at(-1)?.[2] ?? ''
      hits.push({ file: `${RUST}/${rel}`, fn: owner, exit: m[1], line: src.slice(0, m.index).split('\n').length })
    }
  }
  collect(ACTION, code)
  collect(SEND, code)
  collect(METHOD, shape)
  collect(FREE, shape)
  collect(FIELD, shape)
  collect(ENV_TELL, shape)
  if (rel.startsWith('bridge/')) collect(BRIDGE_LOG, shape)
  return hits
}

const rustFiles = () => fs.readdirSync(path.join(REPO, RUST), { recursive: true })
  .map(f => f.split(path.sep).join('/'))
  .filter(f => f.endsWith('.rs') && !f.split('/').includes('tests') && !isRustTestFile(path.posix.basename(f)))
  .sort()
const scanAll = () => rustFiles().flatMap(f => scanExits(f, read(`${RUST}/${f}`)))

const cellsOf = line => { const t = line.trim(); return t.length > 1 && t.startsWith('|') && t.endsWith('|') ? t.slice(1, -1).split('|').map(s => s.trim()) : null }
const bare = s => /^`([^`]+)`$/.exec(s ?? '')?.[1] ?? null
function rowsOf(md, head) {
  const lines = md.split('\n')
  const rows = []
  for (let i = 0; i < lines.length; i++) {
    if (cellsOf(lines[i])?.join('|') !== head.join('|')) continue
    for (i += 2; i < lines.length && cellsOf(lines[i]); i++) rows.push({ cells: cellsOf(lines[i]), line: i + 1 })
  }
  return rows
}
const topicsOf = cell => [...cell.matchAll(/`([a-z_]+)`/g)].map(m => m[1])
const exitRows = md => rowsOf(md, EXIT_HEAD).map(({ cells: c, line }) => ({ line, n: c.length, file: bare(c[0]), fn: bare(c[1]), exit: bare(c[2]), count: Number(c[3]), topic: c[4], reader: c[5], body: c[6], params: c[7] }))
const keyOf = r => `${r.file} 的 ${r.fn} → ${r.exit}`

function diffExits(rows, hits) {
  const errs = []
  const listed = new Map()
  for (const r of rows) {
    if (listed.has(keyOf(r))) errs.push(`${DOC} 第 ${r.line} 行：和第 ${listed.get(keyOf(r)).line} 行重複（${keyOf(r)}）`)
    listed.set(keyOf(r), r)
  }
  const found = new Map()
  for (const h of hits) found.set(keyOf(h), [...(found.get(keyOf(h)) ?? []), h.line])
  for (const [key, lines] of found) {
    const row = listed.get(key)
    if (!row) errs.push(`程式有、清單沒有：${key}（第 ${lines.join('、')} 行）。在 ${DOC} 加一列，寫明通知代碼、讀的是誰、內文在哪裡組、帶哪些參數`)
    else if (row.count !== lines.length) errs.push(`次數不對：${key} 程式有 ${lines.length} 處（第 ${lines.join('、')} 行），清單第 ${row.line} 行寫 ${row.count}。重看那一列的內文與參數再改次數`)
  }
  for (const [key, r] of listed) if (!found.has(key)) errs.push(`清單有、程式沒有：${key}（${DOC} 第 ${r.line} 行）`)
  return errs
}

const md = () => read(DOC)
const registeredTopics = () => {
  const lines = read(TOPICS_DOC).split('\n')
  const at = lines.findIndex(l => cellsOf(l)?.[0] === '種類代碼' && cellsOf(l)?.[2] === '誰寄出')
  assert.ok(at >= 0, `${TOPICS_DOC} 找不到表一`)
  const out = new Map()
  for (let i = at + 2; cellsOf(lines[i] ?? ''); i++) out.set(bare(cellsOf(lines[i])[0]), cellsOf(lines[i])[4])
  return out
}
const report = errs => assert.equal(errs.length, 0, `\n${errs.join('\n')}`)

test('#6488 清單每一列的檔案、函式都在，欄位填齊', () => {
  const rows = exitRows(md())
  assert.ok(rows.length > 60, `只讀到 ${rows.length} 列，表頭要逐字是「| ${EXIT_HEAD.join(' | ')} |」`)
  const errs = []
  for (const r of rows) {
    const at = `${DOC} 第 ${r.line} 行`
    if (r.n !== EXIT_HEAD.length) { errs.push(`${at}：要剛好 ${EXIT_HEAD.length} 欄，現在 ${r.n} 欄`); continue }
    if (!r.file || !r.fn || !r.exit) { errs.push(`${at}：檔案、函式、出口要各用一對反引號包住`); continue }
    if (!fs.existsSync(path.join(REPO, r.file))) { errs.push(`${at}：檔案不存在 ${r.file}`); continue }
    const { shape } = production(read(r.file))
    if (!new RegExp(`\\b(?:fn|const)\\s+${r.fn}\\b`).test(shape)) errs.push(`${at}：${r.file} 裡沒有 ${r.fn}`)
    if (!Number.isInteger(r.count) || r.count < 1) errs.push(`${at}：次數要是正整數`)
    if (!READERS.includes(r.reader)) errs.push(`${at}：「讀的是誰」只能填 ${READERS.join('、')}，現在是「${r.reader}」`)
    if (!r.body || !r.params) errs.push(`${at}：內文在哪裡組、帶哪些參數都要填`)
  }
  report(errs)
})

test('#6488 清單寫到的檔都在，內文欄點名的函式與常數在那一檔找得到', () => {
  const resolve = t => [t, `${RUST}/${t}`].find(f => fs.existsSync(path.join(REPO, f)))
  const missing = [...md().matchAll(/`([\w./-]+\.(?:rs|mjs))`/g)].map(m => m[1]).filter(t => !resolve(t))
  const names = exitRows(md()).flatMap(r => {
    let file = r.file
    return [...r.body.matchAll(/`([^`]+)`/g)].flatMap(([, t]) => {
      if (t.endsWith('.rs')) { file = resolve(t) ?? file; return [] }
      return [file, r.file].some(f => new RegExp(`\\b${t}\\b`).test(production(read(f)).shape) || production(read(f)).code.includes(`"${t}"`)) ? [] : [`${DOC} 第 ${r.line} 行：${file} 找不到 ${t}`]
    })
  })
  report([...missing.map(t => `${DOC}：檔案不存在 ${t}`), ...names])
})

test('#6488 程式裡每一個呼叫通知出口的地方都在清單上，次數一致', () => {
  report(diffExits(exitRows(md()), scanAll()))
})

test('#6488 新的呼叫、新的通知動作、多一次呼叫，都會被指出來', () => {
  const rel = 'bridge/core/quota.rs'
  const src = read(`${RUST}/${rel}`)
  const rows = exitRows(md()).filter(r => r.file === `${RUST}/${rel}`)
  assert.equal(diffExits(rows, scanExits(rel, src)).length, 0)
  const add = body => diffExits(rows, scanExits(rel, `${src}\nimpl Core {\n    async fn brand_new(&self) {\n        ${body}\n    }\n}\n`))
  for (const body of [
    'self.send_back(&o, "x", None, None).await;',
    'self\n            .tell_window(None, "x");',
    'self.send_back_kept(&o, "x", None, None).await;',
    'self.told_window(None, "x");',
    'crate::letter_post::post_letter(&r, way, b, &log).await;',
    'self.local_mail.put(&n, &w, to, "x", now);',
    'self.relay.api_status("brand_new_notice", json!({})).await;',
    'self.relay.api(\n            "send", None).await;',
    'crate::ui_log::append(&d, &[]);',
  ]) assert.match(add(body).join('\n'), /程式有、清單沒有：.*brand_new/, body)
  const twice = src.replace('self.send_back(&o, &text, None, Some(false)).await;', m => `${m}\n        ${m}`)
  assert.notEqual(twice, src)
  assert.match(diffExits(rows, scanExits(rel, twice)).join('\n'), /次數不對：.*quota_notify_sender → send_back/)
  assert.match(diffExits(rows, []).join('\n'), /清單有、程式沒有/)
  for (const body of ['// self.send_back(&o, "x", None, None).await;', 'let s = "self.send_back(";']) assert.equal(add(body).length, 0, body)
  assert.equal(diffExits(rows, scanExits(rel, `${src}\n#[cfg(test)]\nmod more {\n    fn t(c: &Core) { c.send_back(&o, "x", None, None); }\n}\n`)).length, 0, '測試碼不算')
})

test('#6488 通知代碼都登記在通知種類表一；使用中的每一種，不是有出口就是寫明電腦版沒有出口', () => {
  const topics = registeredTopics()
  const errs = []
  const covered = new Set()
  for (const r of exitRows(md())) {
    const codes = topicsOf(r.topic)
    if (!codes.length && r.topic !== NO_TOPIC) errs.push(`${DOC} 第 ${r.line} 行：通知代碼要用反引號包住，沒有就寫「${NO_TOPIC}」`)
    for (const c of codes) {
      if (!topics.has(c)) errs.push(`${DOC} 第 ${r.line} 行：${c} 沒有登記在 ${TOPICS_DOC} 表一`)
      covered.add(c)
    }
  }
  const notSent = rowsOf(md(), NOT_SENT_HEAD).map(({ cells }) => bare(cells[0]))
  for (const c of notSent) {
    if (!topics.has(c)) errs.push(`${c} 沒有登記在 ${TOPICS_DOC} 表一`)
    if (covered.has(c)) errs.push(`${c} 同時寫了有出口與沒有出口`)
  }
  for (const c of topics.keys()) if (!covered.has(c) && !notSent.includes(c)) errs.push(`${TOPICS_DOC} 表一的 ${c} 在 ${DOC} 沒有交代`)
  report(errs)
})

test('#6488 夥伴卡住畫面的提醒：有標題內文的畫面代號和程式一致', () => {
  const { code } = production(read(CATALOG))
  const entries = code.split('ScreenEntry {').slice(1).map(s => [/\bcode: "([a-z_]+)"/.exec(s)?.[1], /\bnotice: (Some|None)/.exec(s)?.[1]]).filter(([c]) => c)
  assert.ok(entries.length > 10 && entries.every(([, n]) => n), '讀不懂 SCREEN_CATALOG 的寫法')
  const listed = rowsOf(md(), SCREEN_HEAD).map(({ cells }) => bare(cells[0])).sort()
  assert.deepEqual(listed, entries.filter(([, n]) => n === 'Some').map(([c]) => c).sort())
})

test('#6488 寫明沒有出口的檔都在，而且真的沒有出口', () => {
  const rows = rowsOf(md(), NO_EXIT_HEAD)
  assert.ok(rows.length > 0, '找不到沒有出口的檔那張表')
  const withExit = new Set(scanAll().map(h => h.file))
  report(rows.flatMap(({ cells, line }) => {
    const file = bare(cells[0])
    if (!file || !fs.existsSync(path.join(REPO, file))) return [`${DOC} 第 ${line} 行：檔案不存在 ${cells[0]}`]
    return withExit.has(file) ? [`${DOC} 第 ${line} 行：${file} 現在有通知出口，要改登記到上面的表`] : []
  }))
})
