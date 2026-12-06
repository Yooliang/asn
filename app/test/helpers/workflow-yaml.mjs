// 發版與官網部署守門共用的 YAML 解析器（#2782）：只支援 .github/workflows/*.yml 與 .github/actions 實際用到的語法，不引入 yaml 套件。
// 支援：區塊式 mapping／sequence（含 `key:` 底下同縮排的清單、`- key: v` 簡寫）、純量（純文字、單引號、雙引號，單行）、
//   `|` 區塊純量（clip／strip／keep、縮排指示符）、單行的 flow 清單 `[a, 'b']` 與 flow 對照 `{ k: v }`（只收純量，用 flowKeys 記下是哪個 key 用了，由守門決定准不准；
//   實際用到的是 wezterm-build.yml 矩陣裡的 `- { image: …, label: … }`）、整行註解與行尾註解（「空白＋#」之後）。
// 一律失敗關閉（丟 WorkflowYamlError，帶檔名與行號，不略過、不猜）：錨點／別名／標籤、合併鍵 <<、多文件與 --- ... %、巢狀 flow 與跨行的 flow、
//   `>` 摺疊純量、跨行的引號字串、跨行的純文字純量、縮排用 tab、重複的 key、雙引號裡 \x \u 這類跳脫、純文字裡的「: 」。
// 純量一律回傳字串（引號只影響怎麼讀，不影響型別）；空值回 null；mapping 回一般物件、sequence 回陣列。
const MAX_DEPTH = 40

export class WorkflowYamlError extends Error {
  constructor(label, line, reason) {
    super(`YAML 解析失敗（${label}，第 ${line} 行）：${reason}；這個守門不支援就一律失敗，請改成區塊寫法或先擴充解析器`)
    this.name = 'WorkflowYamlError'
    this.label = label
    this.line = line
    this.reason = reason
  }
}

const isSeq = text => text === '-' || text.startsWith('- ')
const KEY_PLAIN = /^([A-Za-z0-9_][A-Za-z0-9_.\-/]*)[ ]*:(?:[ ]+(.*)|)$/
const KEY_SQ = /^'((?:[^']|'')*)'[ ]*:(?:[ ]+(.*)|)$/
const KEY_DQ = /^"((?:[^"\\]|\\.)*)"[ ]*:(?:[ ]+(.*)|)$/
const unSingle = s => s.replace(/''/g, "'")
const ESC = { '\\': '\\', '"': '"', n: '\n', t: '\t', '/': '/', ' ': ' ' }

function tokenize(raw) {
  const text = String(raw).replace(/^﻿/, '').replace(/\r\n/g, '\n')
  return text.split('\n').map((s, i) => {
    const indent = /^ */.exec(s)[0].length
    const rest = s.slice(indent).trimEnd()
    const kind = rest === '' ? 'blank' : rest.startsWith('#') ? 'comment' : 'text'
    return { no: i + 1, indent, text: rest, raw: s, kind, tab: kind === 'text' && rest.startsWith('\t') }
  })
}

/** 解析 workflow 原文；回 { doc, flowKeys }，不支援的寫法一律丟 WorkflowYamlError */
export function parseWorkflowYaml(raw, label = 'workflow') {
  const lines = tokenize(raw)
  const flowKeys = []
  let p = 0
  const fail = (line, reason) => { throw new WorkflowYamlError(label, line?.no ?? lines.length, reason) }
  const cur = () => {
    while (p < lines.length && (lines[p].kind === 'blank' || lines[p].kind === 'comment')) p++
    const L = p < lines.length ? lines[p] : null
    if (L?.tab) fail(L, '縮排含 tab')
    if (L && L.indent === 0 && /^(---|\.\.\.|%)/.test(L.text)) fail(L, '不支援文件標記（---、...）、多文件與 % 指令')
    return L
  }

  /** 單引號或雙引號字串（單行）；後面只准空白或「空白＋#」註解 */
  function quoted(L, s) {
    const q = s[0]
    let i = 1
    let out = ''
    for (; i < s.length; i++) {
      const c = s[i]
      if (q === "'") {
        if (c === "'") { if (s[i + 1] === "'") { out += "'"; i++; continue } break }
        out += c
      } else {
        if (c === '"') break
        if (c === '\\') {
          const e = ESC[s[i + 1]]
          if (e === undefined) fail(L, `雙引號字串裡不支援的跳脫寫法 \\${s[i + 1] ?? ''}`)
          out += e; i++; continue
        }
        out += c
      }
    }
    if (i >= s.length) fail(L, '引號字串沒有在同一行結束（跨行的引號字串不支援）')
    const tail = s.slice(i + 1)
    if (tail.trim() !== '' && !/^\s+#/.test(tail)) fail(L, `引號字串後面還有多的內容：${tail.trim().slice(0, 30)}`)
    return out
  }

  function plain(L, s) {
    const at = s.search(/\s#/)
    const v = (at < 0 ? s : s.slice(0, at)).trimEnd()
    if (/^[%@`,\]}]/.test(v) || /^[?-]\s/.test(v)) fail(L, `純文字不能用 ${v[0]} 開頭`)
    if (/:(\s|$)/.test(v)) fail(L, '純文字裡有「: 」（要當字串請加引號）')
    return v
  }

  /** 單行 flow 集合 `[a, 'b']` 或 `{ k: v }`：裡面只收純量（純文字或引號字串），不收巢狀；用了就把 key 記進 flowKeys */
  function flow(L, s, key) {
    const open = s[0]
    const close = open === '[' ? ']' : '}'
    let q = null
    let end = -1
    const parts = []
    let buf = ''
    for (let i = 1; i < s.length && end < 0; i++) {
      const c = s[i]
      if (q) { buf += c; if (c === q) q = null; continue }
      if (c === "'" || c === '"') { q = c; buf += c; continue }
      if (c === '[' || c === '{') fail(L, `巢狀的 flow 寫法不支援（${key}）`)
      if (c === close) { end = i; continue }
      if (c === ',') { parts.push(buf); buf = ''; continue }
      buf += c
    }
    if (end < 0) fail(L, `flow-style 的 ${key}: 沒有在同一行結束（跨行的 ${open} ${close} 不支援）`)
    const tail = s.slice(end + 1)
    if (tail.trim() !== '' && !/^\s+#/.test(tail)) fail(L, `flow 寫法後面還有多的內容：${tail.trim().slice(0, 30)}`)
    if (buf.trim() !== '' || parts.length) parts.push(buf)
    const scalar = t => (t[0] === "'" || t[0] === '"' ? quoted(L, t) : plain(L, t))
    const items = parts.map((x, i) => {
      const t = x.trim()
      if (t === '') { if (i === parts.length - 1 && i > 0) return null; fail(L, `flow 寫法有空項目（${key}）`) }
      if (open === '[') return scalar(t)
      const kv = /^((?:'[^']*'|"[^"]*"|[^\s:'"]+))\s*:(?:\s+(.*))?$/.exec(t)
      if (!kv) fail(L, `flow 的 mapping 項目不是「key: 值」：${t.slice(0, 30)}`)
      return [kv[1][0] === "'" || kv[1][0] === '"' ? quoted(L, kv[1]) : kv[1], kv[2] === undefined || kv[2] === '' ? null : scalar(kv[2].trim())]
    }).filter(x => x !== null)
    flowKeys.push(key)
    if (open === '[') return items
    const obj = {}
    for (const [k, v] of items) {
      if (k === '__proto__' || Object.hasOwn(obj, k)) fail(L, `重複或不支援的 key：${k}`)
      obj[k] = v
    }
    return obj
  }

  /** 同一行的值（不含區塊純量）：引號字串、單行 flow、純文字 */
  function inline(L, s, key) {
    if (s[0] === '&' || s[0] === '*' || s[0] === '!') fail(L, `不支援錨點、別名或標籤（${key}）`)
    if (s[0] === '>') fail(L, `不支援摺疊純量 >（${key}）`)
    if (s[0] === '[' || s[0] === '{') return flow(L, s, key)
    if (s[0] === "'" || s[0] === '"') return quoted(L, s)
    return plain(L, s)
  }

  /** `|` 區塊純量；mapIndent 是這個 key 所在的縮排。內容從 p 開始讀，原樣保留（不剝註解） */
  function block(L, header, mapIndent, key) {
    const m = /^\|(?:([1-9])([+-])?|([+-])([1-9])?)?\s*(?:#.*)?$/.exec(header)
    if (!m) fail(L, `不認得的區塊純量標頭：${header.slice(0, 20)}`)
    const chomp = m[2] ?? m[3] ?? ''
    const explicit = m[1] ?? m[4]
    let contentIndent = explicit ? mapIndent + Number(explicit) : null
    const body = []
    let q = p
    while (q < lines.length) {
      const B = lines[q]
      if (B.kind === 'blank') { body.push(''); q++; continue }
      if (contentIndent === null) { if (B.indent <= mapIndent) break; contentIndent = B.indent }
      if (B.indent < contentIndent) break
      body.push(B.raw.slice(contentIndent))
      q++
    }
    p = q
    let end = body.length
    while (end > 0 && body[end - 1] === '') end--
    const kept = chomp === '+' ? body : body.slice(0, end)
    if (kept.length === 0) return ''
    return kept.join('\n') + (chomp === '-' ? '' : '\n')
  }

  function splitKey(text) {
    const m = KEY_PLAIN.exec(text) ?? KEY_SQ.exec(text) ?? KEY_DQ.exec(text)
    if (!m) return null
    const key = text[0] === "'" ? unSingle(m[1]) : text[0] === '"' ? m[1].replace(/\\(.)/g, (_, c) => ESC[c] ?? c) : m[1]
    return { key, rest: (m[2] ?? '').trim() }
  }

  function node(depth) {
    if (depth > MAX_DEPTH) fail(cur(), '巢狀太深')
    const L = cur()
    if (!L) return null
    if (isSeq(L.text)) return seq(L.indent, depth)
    if (splitKey(L.text)) return map(L.indent, depth)
    return fail(L, '不認得的行（不是「key: 值」，也不是「- 項目」）')
  }

  function map(indent, depth) {
    const obj = {}
    for (;;) {
      const L = cur()
      if (!L || L.indent < indent) break
      if (L.indent > indent) fail(L, '縮排和上一個 key 對不上（或是不支援的跨行純文字）')
      if (isSeq(L.text)) fail(L, '清單項目夾在 key 之間')
      const kv = splitKey(L.text)
      if (!kv) fail(L, '不認得的行（不是「key: 值」）')
      if (kv.key === '<<' || kv.key === '__proto__') fail(L, `不支援的 key：${kv.key}`)
      if (Object.hasOwn(obj, kv.key)) fail(L, `重複的 key：${kv.key}`)
      p++
      const s = kv.rest
      if (s === '' || s.startsWith('#')) {
        const N = cur()
        if (N && N.indent > indent) obj[kv.key] = node(depth + 1)
        else if (N && N.indent === indent && isSeq(N.text)) obj[kv.key] = seq(indent, depth + 1)
        else obj[kv.key] = null
      } else if (s[0] === '|') obj[kv.key] = block(L, s, indent, kv.key)
      else obj[kv.key] = inline(L, s, kv.key)
    }
    return obj
  }

  function seq(indent, depth) {
    const arr = []
    for (;;) {
      const L = cur()
      if (!L || L.indent < indent) break
      if (L.indent > indent) fail(L, '縮排和上一個項目對不上')
      if (!isSeq(L.text)) break
      const after = L.text.slice(1)
      const sp = /^ */.exec(after)[0].length
      const inner = after.slice(sp)
      if (inner === '' || inner.startsWith('#')) {
        p++
        const N = cur()
        arr.push(N && N.indent > indent ? node(depth + 1) : null)
        continue
      }
      if (isSeq(inner) || inner[0] === '[') fail(L, '不支援清單裡直接接清單')
      if (inner[0] === '|') fail(L, '不支援清單項目直接用區塊純量')
      if (splitKey(inner)) {
        lines[p] = { ...L, indent: indent + 1 + sp, text: inner }
        arr.push(map(indent + 1 + sp, depth + 1))
        continue
      }
      p++
      arr.push(inline(L, inner, '（清單項目）'))
    }
    return arr
  }

  const first = cur()
  if (!first) return { doc: null, flowKeys }
  if (first.indent !== 0) fail(first, '第一行不能縮排')
  const doc = node(0)
  const extra = cur()
  if (extra) fail(extra, '多餘的內容（縮排對不上，或是不支援的多文件寫法）')
  return { doc, flowKeys }
}
