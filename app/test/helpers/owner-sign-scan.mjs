import path from 'node:path'

const isIdStart = c => /[A-Za-z_]/.test(c)
const isIdChar = c => /[A-Za-z0-9_]/.test(c)
const pv = (toks, i, v) => toks[i]?.t === 'p' && toks[i].v === v
const inAny = (ranges, i) => ranges.some(([a, b]) => a <= i && i < b)

function decodeEscape(src, j) {
  const e = src[j + 1]
  if (e === 'x' && /^[0-9A-Fa-f]{2}$/.test(src.slice(j + 2, j + 4))) return [String.fromCharCode(parseInt(src.slice(j + 2, j + 4), 16)), j + 4]
  if (e === 'u' && src[j + 2] === '{') {
    const end = src.indexOf('}', j + 3)
    const hex = end > j ? src.slice(j + 3, end).replace(/_/g, '') : ''
    const cp = parseInt(hex, 16)
    if (/^[0-9A-Fa-f]+$/.test(hex) && cp <= 0x10ffff && !(cp >= 0xd800 && cp <= 0xdfff)) return [String.fromCodePoint(cp), end + 1]
  }
  if (e === '\n' || e === '\r') {
    let k = j + 1
    while (k < src.length && ' \t\n\r'.includes(src[k])) k++
    return ['', k]
  }
  return [{ n: '\n', t: '\t', r: '\r', 0: '\0' }[e] ?? e ?? '', j + 2]
}

export function tokenize(src) {
  const toks = []
  const n = src.length
  let i = 0
  while (i < n) {
    const c = src[i]
    if (c === ' ' || c === '\t' || c === '\n' || c === '\r') { i++; continue }
    if (c === '/' && src[i + 1] === '/') { while (i < n && src[i] !== '\n') i++; continue }
    if (c === '/' && src[i + 1] === '*') {
      let depth = 1
      i += 2
      while (i < n && depth) {
        if (src[i] === '/' && src[i + 1] === '*') { depth++; i += 2 }
        else if (src[i] === '*' && src[i + 1] === '/') { depth--; i += 2 }
        else i++
      }
      continue
    }
    const prevOk = i === 0 || !isIdChar(src[i - 1])
    if (prevOk && (c === 'r' || c === 'b' || c === 'c')) {
      let j = i
      if (src[j] !== 'r') j++
      if (src[j] === 'r') {
        let k = j + 1
        while (src[k] === '#') k++
        if (src[k] === '"') {
          const hashes = k - j - 1
          const end = src.indexOf('"' + '#'.repeat(hashes), k + 1)
          toks.push({ t: 'str', v: src.slice(k + 1, end < 0 ? n : end) })
          i = end < 0 ? n : end + 1 + hashes
          continue
        }
      }
      if (c !== 'r' && src[j] === '"') i = j
      else if (c === 'b' && src[j] === "'") i = j
    }
    if (src[i] === '"') {
      let j = i + 1
      let v = ''
      while (j < n && src[j] !== '"') {
        if (src[j] === '\\') { const [d, next] = decodeEscape(src, j); v += d; j = next }
        else { v += src[j]; j++ }
      }
      toks.push({ t: 'str', v })
      i = j + 1
      continue
    }
    if (src[i] === "'") {
      if (src[i + 1] === '\\') {
        const [v, next] = decodeEscape(src, i + 1)
        toks.push({ t: 'str', v })
        i = src[next] === "'" ? next + 1 : next
        continue
      }
      const ch = src.codePointAt(i + 1)
      const after = i + 1 + (ch > 0xffff ? 2 : 1)
      if (src[after] === "'") { toks.push({ t: 'str', v: src.slice(i + 1, after) }); i = after + 1; continue }
      let j = i + 1
      while (j < n && isIdChar(src[j])) j++
      toks.push({ t: 'life', v: src.slice(i, j) })
      i = j
      continue
    }
    if (c === 'r' && src[i + 1] === '#' && isIdStart(src[i + 2] || '')) {
      let j = i + 2
      while (j < n && isIdChar(src[j])) j++
      toks.push({ t: 'id', v: src.slice(i + 2, j) })
      i = j
      continue
    }
    if (isIdStart(c)) {
      let j = i + 1
      while (j < n && isIdChar(src[j])) j++
      toks.push({ t: 'id', v: src.slice(i, j) })
      i = j
      continue
    }
    if (/[0-9]/.test(c)) {
      let j = i + 1
      while (j < n && (isIdChar(src[j]) || (src[j] === '.' && /[0-9]/.test(src[j + 1] || '')))) j++
      toks.push({ t: 'num', v: src.slice(i, j) })
      i = j
      continue
    }
    const two = src.slice(i, i + 2)
    if (['::', '->', '=>', '==', '!=', '>=', '<=', '&&', '||', '+=', '-=', '*=', '/=', '..', '<<', '>>'].includes(two)) { toks.push({ t: 'p', v: two }); i += 2; continue }
    toks.push({ t: 'p', v: c })
    i++
  }
  return toks
}

function cfgMustTest(toks) {
  let pos = 0
  const parse = () => {
    const t = toks[pos]
    if (!t) return false
    if (t.t === 'id' && ['all', 'any', 'not'].includes(t.v) && pv(toks, pos + 1, '(')) {
      const kind = t.v
      pos += 2
      const kids = []
      while (pos < toks.length && !pv(toks, pos, ')')) {
        if (pv(toks, pos, ',')) { pos++; continue }
        kids.push(parse())
      }
      pos++
      if (kind === 'all') return kids.some(Boolean)
      if (kind === 'any') return kids.length > 0 && kids.every(Boolean)
      return false
    }
    let isTest = t.t === 'id' && t.v === 'test'
    pos++
    if (pv(toks, pos, '=')) { pos += 2; isTest = false }
    return isTest
  }
  return parse()
}

export function matchTok(toks, i, open, close) {
  let d = 0
  for (let k = i; k < toks.length; k++) {
    if (pv(toks, k, open)) d++
    if (pv(toks, k, close)) { d--; if (!d) return k + 1 }
  }
  return toks.length
}

function attrGroups(toks, i) {
  const groups = []
  let j = i
  while (pv(toks, j, '#')) {
    const bracket = pv(toks, j + 1, '!') ? j + 2 : j + 1
    if (!pv(toks, bracket, '[')) break
    const end = matchTok(toks, bracket, '[', ']')
    groups.push(toks.slice(bracket + 1, end - 1))
    j = end
  }
  return { groups, next: j }
}
const isCfgTest = g => g[0]?.t === 'id' && g[0].v === 'cfg' && pv(g, 1, '(') && cfgMustTest(g.slice(2, -1))
const pathAttr = g => (g[0]?.t === 'id' && g[0].v === 'path' && pv(g, 1, '=') && g[2]?.t === 'str' ? g[2].v : null)

function macroRanges(toks) {
  const rules = []
  const inv = []
  const closeOf = { '(': ')', '[': ']', '{': '}' }
  for (let i = 0; i + 2 < toks.length; i++) {
    if (toks[i].t !== 'id' || !pv(toks, i + 1, '!')) continue
    if (toks[i].v === 'macro_rules') {
      let j = i + 2
      if (toks[j]?.t === 'id') j++
      if (toks[j]?.t === 'p' && closeOf[toks[j].v]) {
        const end = matchTok(toks, j, toks[j].v, closeOf[toks[j].v])
        rules.push([i, end])
        i = end - 1
      }
    } else if (toks[i].v !== 'include' && toks[i + 2]?.t === 'p' && closeOf[toks[i + 2].v]) {
      inv.push([i, matchTok(toks, i + 2, toks[i + 2].v, closeOf[toks[i + 2].v])])
    }
  }
  return { rules, inv }
}

function itemEnd(toks, from) {
  let i = from
  while (pv(toks, i, '#') && pv(toks, i + 1, '[')) i = attrGroups(toks, i).next
  let j = i
  if (toks[j]?.t === 'id' && toks[j].v === 'pub') { j++; if (pv(toks, j, '(')) j = matchTok(toks, j, '(', ')') }
  const kw = toks[j]?.t === 'id' ? toks[j].v : null
  const second = toks[j + 1]?.t === 'id' ? toks[j + 1].v : null
  const isItem = ['fn', 'const', 'static', 'struct', 'enum', 'trait', 'impl', 'mod', 'use', 'type', 'unsafe', 'extern', 'async', 'macro_rules', 'union'].includes(kw)
  const onlySemi = kw === 'use' || kw === 'static' || (kw === 'const' && !['fn', 'unsafe', 'async', 'extern'].includes(second))
  let paren = 0
  let brack = 0
  for (let k = i; k < toks.length; k++) {
    if (toks[k].t !== 'p') continue
    const v = toks[k].v
    if (v === '(') paren++
    else if (v === '[') brack++
    else if ((v === ')' || v === ']') && !paren && !brack) return k
    else if (v === ')') paren--
    else if (v === ']') brack--
    else if (v === '}' && !paren && !brack) return k
    else if (v === '{' && !paren && !brack) {
      const e = matchTok(toks, k, '{', '}')
      if (isItem && !onlySemi) return e
      if (!isItem) return pv(toks, e, ';') || pv(toks, e, ',') ? e + 1 : e
      k = e - 1
    } else if (v === ';' && !paren && !brack) return k + 1
    else if (v === ',' && !paren && !brack && !isItem) return k + 1
  }
  return toks.length
}

export function stripTestItems(toks) {
  const { rules, inv } = macroRanges(toks)
  const ranges = []
  const drop = new Set()
  let innerPrefixEnd = 0
  while (pv(toks, innerPrefixEnd, '#') && pv(toks, innerPrefixEnd + 1, '!') && pv(toks, innerPrefixEnd + 2, '[')) {
    innerPrefixEnd = attrGroups(toks, innerPrefixEnd).next
  }
  for (let i = 0; i < toks.length; i++) {
    if (pv(toks, i, '#') && pv(toks, i + 1, '!') && pv(toks, i + 2, '[')) {
      const { groups, next } = attrGroups(toks, i)
      if (groups.some(isCfgTest) && !inAny(rules, i) && !inAny(inv, i)) {
        if (i < innerPrefixEnd) {
          ranges.push([0, toks.length])
          for (let k = 0; k < toks.length; k++) drop.add(k)
          break
        }
        if (pv(toks, i - 1, '{')) {
          const end = matchTok(toks, i - 1, '{', '}') - 1
          ranges.push([i, end])
          for (let k = i; k < end; k++) drop.add(k)
          i = end - 1
          continue
        }
      }
      i = next - 1
      continue
    }
    if (!pv(toks, i, '#') || !pv(toks, i + 1, '[')) continue
    const { groups, next } = attrGroups(toks, i)
    if (!groups.some(isCfgTest) || inAny(rules, i) || inAny(inv, i)) { i = next - 1; continue }
    const end = itemEnd(toks, next)
    ranges.push([i, end])
    for (let k = i; k < end; k++) drop.add(k)
    i = end - 1
  }
  return { toks: toks.filter((_, k) => !drop.has(k)), ranges }
}

function resolveMod(sources, fromRel, prefix, name, p) {
  const dir = path.posix.dirname(fromRel)
  const stem = path.posix.basename(fromRel, '.rs')
  const base = ['mod', 'lib', 'main'].includes(stem) ? dir : path.posix.join(dir, stem)
  const cands = p
    ? [prefix.length ? path.posix.join(base, ...prefix, p) : path.posix.join(dir, p)]
    : [path.posix.join(base, ...prefix, name + '.rs'), path.posix.join(base, ...prefix, name, 'mod.rs')]
  return cands.map(c => path.posix.normalize(c)).find(c => sources.has(c)) || null
}

export function collectEdges(sources, tokenized) {
  const edges = []
  const unresolved = []
  for (const [name, toks] of tokenized) {
    const { ranges } = stripTestItems(toks)
    const { rules, inv } = macroRanges(toks)
    const outerCfg = i => ranges.some(([a, b]) => a < i && i < b && !inAny(rules, a) && !inAny(inv, a))
    const stack = []
    let depth = 0
    for (let i = 0; i < toks.length; i++) {
      if (pv(toks, i, '{')) depth++
      if (pv(toks, i, '}')) { depth--; while (stack.length && stack[stack.length - 1].depth > depth) stack.pop() }
      let groups = []
      let j = i
      if (pv(toks, i, '#') && pv(toks, i + 1, '[')) { const a = attrGroups(toks, i); groups = a.groups; j = a.next }
      let k = j
      if (toks[k]?.t === 'id' && toks[k].v === 'pub') { k++; if (pv(toks, k, '(')) k = matchTok(toks, k, '(', ')') }
      const isMod = toks[k]?.t === 'id' && toks[k].v === 'mod' && toks[k + 1]?.t === 'id' && (pv(toks, k + 2, ';') || pv(toks, k + 2, '{'))
      if (isMod) {
        const outer = stack.some(s => s.cfgTest) || outerCfg(i)
        const inMacro = inAny(inv, k) && !outer
        const cfgTest = (groups.some(isCfgTest) || outer) && !inMacro
        const p = groups.map(pathAttr).find(Boolean)
        if (pv(toks, k + 2, ';')) {
          const target = resolveMod(sources, name, stack.map(s => s.name), toks[k + 1].v, p)
          if (target && !inAny(rules, k)) edges.push({ from: name, target, cfg: cfgTest })
          else if (!target && (p || stack.some(s => s.viaPath))) unresolved.push({ from: name, cfg: cfgTest, what: p ? `#[path = "${p}"] mod ${toks[k + 1].v}` : `mod ${toks[k + 1].v}（上層 #[path] 指引）` })
        } else {
          stack.push({ name: p || toks[k + 1].v, cfgTest, depth: depth + 1, viaPath: Boolean(p) })
        }
        i = k + 2
        if (pv(toks, k + 2, '{')) depth++
      } else if (j !== i) {
        i = j - 1
      }
    }
    for (let i = 0; i + 3 < toks.length; i++) {
      if (toks[i].t !== 'id' || toks[i].v !== 'include' || !pv(toks, i + 1, '!') || !pv(toks, i + 2, '(') || toks[i + 3].t !== 'str') continue
      const target = path.posix.normalize(path.posix.join(path.posix.dirname(name), toks[i + 3].v.replace(/\\/g, '/')))
      if (sources.has(target)) { if (!inAny(rules, i)) edges.push({ from: name, target, cfg: outerCfg(i) }) }
      else unresolved.push({ from: name, cfg: outerCfg(i), what: `include!("${toks[i + 3].v}")` })
    }
  }
  return { edges, unresolved }
}

export function testOnlyFiles(sources, edges) {
  const testReach = new Set()
  let changed = true
  while (changed) {
    changed = false
    for (const e of edges) {
      if ((e.cfg || testReach.has(e.from)) && !testReach.has(e.target)) { testReach.add(e.target); changed = true }
    }
    for (const t of [...testReach]) {
      const stem = path.posix.basename(t, '.rs')
      const sub = stem === 'mod' ? path.posix.dirname(t) : path.posix.join(path.posix.dirname(t), stem)
      for (const key of sources.keys()) {
        if (key.startsWith(sub + '/') && !testReach.has(key)) { testReach.add(key); changed = true }
      }
    }
  }
  const prodReach = new Set([...sources.keys()].filter(k => k === 'lib.rs' || k === 'main.rs' || /^bin\/[^/]+\.rs$/.test(k) || /^bin\/[^/]+\/main\.rs$/.test(k)))
  changed = true
  while (changed) {
    changed = false
    for (const e of edges) {
      if (!e.cfg && (!testReach.has(e.from) || prodReach.has(e.from)) && !prodReach.has(e.target)) { prodReach.add(e.target); changed = true }
    }
  }
  return new Set([...testReach].filter(t => !prodReach.has(t)))
}

function splitArgs(toks, open) {
  const args = []
  let cur = []
  let depth = 0
  for (let k = open + 1; k < toks.length; k++) {
    if (toks[k].t === 'p') {
      const v = toks[k].v
      if (['(', '[', '{'].includes(v)) depth++
      if ([')', ']', '}'].includes(v)) {
        if (!depth) { if (cur.length || args.length) args.push(cur); return args }
        depth--
      }
      if (v === ',' && !depth) { args.push(cur); cur = []; continue }
    }
    cur.push(toks[k])
  }
  if (cur.length) args.push(cur)
  return args
}

const normalizeAction = s => s.replace(/[\t\r\n]/g, '').split(/[#&]/)[0].replace(/%([0-9A-Fa-f]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16)))
const argText = arg => (arg || []).map(x => (x.t === 'str' ? '"' + x.v + '"' : x.v)).join('')
const tokShape = (t, edge) => (t ? (t.t === 'str' ? '"' + t.v + '"' : t.v) : edge)

function actionShape(arg) {
  let a = arg || []
  while (pv(a, 0, '&') || (a[0]?.t === 'id' && a[0].v === 'mut')) a = a.slice(1)
  while (pv(a, 0, '(') && matchTok(a, 0, '(', ')') === a.length) a = a.slice(1, -1)
  if (a.length === 1 && a[0].t === 'str') return { lit: normalizeAction(a[0].v) }
  if (a[0]?.t === 'id' && a[0].v === 'format' && pv(a, 1, '!') && pv(a, 2, '(') && a[3]?.t === 'str') {
    return { shape: 'format:' + normalizeAction(a[3].v.split('{')[0]) }
  }
  const ids = []
  let k = 0
  while (a[k]?.t === 'id') { ids.push(a[k].v); if (pv(a, k + 1, '::')) k += 2; else break }
  if (ids.length && k === a.length - 1) return { shape: 'var:' + ids[ids.length - 1] }
  if (ids.length && pv(a, k + 1, '(')) return { shape: 'call:' + ids[ids.length - 1] }
  return { shape: 'other:' + a.slice(0, 3).map(t => t.v).join(' ') }
}

const FAMILY = ['api', 'api_with', 'api_status', 'api_bytes', 'api_signed', 'api_inner', 'api_resend', 'signed_optional', 'signed_required']

export function scanProd(sources, signed, allow) {
  const tokenized = new Map([...sources].map(([name, src]) => [name, tokenize(src)]))
  const { edges, unresolved } = collectEdges(sources, tokenized)
  const testOnly = testOnlyFiles(sources, edges)
  const bad = []
  for (const u of unresolved) {
    if (!u.cfg && !testOnly.has(u.from)) bad.push(`${u.from}：${u.what} 解析後不在掃描樹內，守門掃不到那個檔`)
  }
  const actual = { defs: new Map(), others: new Map(), nonlit: new Map(), signedLit: new Map(), optionalPairs: new Map(), confined: new Map() }
  const bump = (map, key) => map.set(key, (map.get(key) || 0) + 1)
  for (const [name, rawToks] of tokenized) {
    if (testOnly.has(name)) continue
    const { toks } = stripTestItems(rawToks)
    for (let i = 0; i < toks.length; i++) {
      const t = toks[i]
      if (t.t !== 'id' || !FAMILY.includes(t.v)) continue
      const prev = toks[i - 1]
      if (prev?.t === 'id' && prev.v === 'fn') { bump(actual.defs, `${name}:${t.v}`); continue }
      if (!pv(toks, i + 1, '(')) { bump(actual.others, `${name}:${t.v}:${tokShape(toks[i - 1], 'START')}>${tokShape(toks[i + 1], 'END')}`); continue }
      const args = splitArgs(toks, i + 1)
      const ufcs = pv(toks, i - 1, '::')
      const { lit, shape } = actionShape(ufcs ? args[1] : args[0])
      if (t.v === 'api_signed' || t.v === 'api_inner') { bump(actual.confined, `${name}:${t.v}`); continue }
      if (t.v === 'signed_optional' || t.v === 'api_resend') {
        const token = argText(args[ufcs ? 3 : 2])
        if (lit !== undefined) bump(actual.optionalPairs, `${name}:${lit}:${token}`)
        else bump(actual.nonlit, `${name}:${t.v}:${shape}:${token}`)
        continue
      }
      if (t.v === 'signed_required') {
        if (lit === undefined) bump(actual.nonlit, `${name}:${t.v}:${shape}`)
        continue
      }
      if (lit !== undefined && signed.has(lit)) {
        bump(actual.signedLit, `${name}:${t.v}:${lit}:${argText(args[args.length - 1])}`)
      } else if (lit === undefined) {
        if (shape.startsWith('format:') && signed.has(shape.slice(7))) bad.push(`${name}：${t.v} 用 format! 拼出要簽章的動作 ${shape.slice(7)}，沒帶簽章`)
        else bump(actual.nonlit, `${name}:${t.v}:${shape}`)
      }
    }
  }
  const labels = {
    defs: '同名函式定義只准登記的那幾處',
    others: 'api 家族名字非呼叫提及（別名、變數、欄位）只准登記的那幾處（檔案:名字:前一個 token>後一個 token），別名引用守門看不出動作',
    nonlit: '非字面動作只准登記的那幾處（檔案:方法:形狀），新的非字面呼叫要先讓審查者看過再登記',
    signedLit: '用沒簽章的呼叫打要簽章的動作只准登記的那幾處（檔案:方法:動作:最後一個參數），同行寫 token 字樣不算帶簽章',
    optionalPairs: 'signed_optional／api_resend 降級配對（檔案:動作:token 參數原文）次數要和登記完全一致，多一支少一支、token 換寫法都紅',
    confined: 'api_signed／api_inner 呼叫只准登記的那幾處',
  }
  for (const key of Object.keys(labels)) {
    const want = allow[key]
    const got = actual[key]
    for (const [k, n] of got) {
      if (!want.has(k)) bad.push(`${labels[key]}：多出 ${k}（${n} 次）`)
      else if (want.get(k) !== n) bad.push(`${labels[key]}：${k} 登記 ${want.get(k)} 次、實際 ${n} 次`)
    }
    for (const k of want.keys()) if (!got.has(k)) bad.push(`${labels[key]}：登記的 ${k} 已經不存在，請拿掉登記`)
  }
  return { bad, testOnly }
}
