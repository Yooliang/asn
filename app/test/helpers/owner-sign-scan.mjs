import path from 'node:path'

const isIdStart = c => /[A-Za-z_]/.test(c)
const isIdChar = c => /[A-Za-z0-9_]/.test(c)

function tokenize(src) {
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
        if (src[j] === '\\') { const e = src[j + 1]; v += e === 'n' ? '\n' : e === 't' ? '\t' : e === 'r' ? '\r' : e; j += 2 }
        else { v += src[j]; j++ }
      }
      toks.push({ t: 'str', v })
      i = j + 1
      continue
    }
    if (src[i] === "'") {
      if (src[i + 1] === '\\') {
        let j = i + 2
        while (j < n && src[j] !== "'") j++
        toks.push({ t: 'str', v: src.slice(i + 1, j) })
        i = Math.min(j + 1, n)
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
    if (t.t === 'id' && ['all', 'any', 'not'].includes(t.v) && toks[pos + 1]?.v === '(') {
      const kind = t.v
      pos += 2
      const kids = []
      while (pos < toks.length && toks[pos].v !== ')') {
        if (toks[pos].v === ',') { pos++; continue }
        kids.push(parse())
      }
      pos++
      if (kind === 'all') return kids.some(Boolean)
      if (kind === 'any') return kids.length > 0 && kids.every(Boolean)
      return false
    }
    let isTest = t.t === 'id' && t.v === 'test'
    pos++
    if (toks[pos]?.v === '=') { pos += 2; isTest = false }
    return isTest
  }
  return parse()
}

function attrGroups(toks, i) {
  const groups = []
  let j = i
  while (toks[j]?.v === '#' && toks[j + 1]?.v === '[') {
    let depth = 0
    let k = j + 1
    while (k < toks.length) {
      if (toks[k].v === '[') depth++
      if (toks[k].v === ']') { depth--; if (!depth) break }
      k++
    }
    groups.push(toks.slice(j + 2, k))
    j = k + 1
  }
  return { groups, next: j }
}
const isCfgTest = g => g[0]?.v === 'cfg' && g[1]?.v === '(' && cfgMustTest(g.slice(2, -1))
const pathAttr = g => (g[0]?.v === 'path' && g[1]?.v === '=' && g[2]?.t === 'str' ? g[2].v : null)

function matchTok(toks, i, open, close) {
  let d = 0
  for (let k = i; k < toks.length; k++) {
    if (toks[k].v === open) d++
    if (toks[k].v === close) { d--; if (!d) return k + 1 }
  }
  return toks.length
}

function itemEnd(toks, from) {
  let i = from
  while (toks[i]?.v === '#' && toks[i + 1]?.v === '[') i = attrGroups(toks, i).next
  let j = i
  if (toks[j]?.v === 'pub') { j++; if (toks[j]?.v === '(') j = matchTok(toks, j, '(', ')') }
  const kw = toks[j]?.v
  const second = toks[j + 1]?.v
  const isItem = ['fn', 'const', 'static', 'struct', 'enum', 'trait', 'impl', 'mod', 'use', 'type', 'unsafe', 'extern', 'async', 'macro_rules', 'union'].includes(kw)
  const onlySemi = kw === 'use' || kw === 'static' || (kw === 'const' && !['fn', 'unsafe', 'async', 'extern'].includes(second))
  let paren = 0
  let brack = 0
  for (let k = i; k < toks.length; k++) {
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
      if (!isItem) return [';', ','].includes(toks[e]?.v) ? e + 1 : e
      k = e - 1
    } else if (v === ';' && !paren && !brack) return k + 1
    else if (v === ',' && !paren && !brack && !isItem) return k + 1
  }
  return toks.length
}

function stripTestItems(toks) {
  const ranges = []
  const drop = new Set()
  for (let i = 0; i < toks.length; i++) {
    if (toks[i].v !== '#') continue
    const inner = toks[i + 1]?.v === '!'
    const start = inner ? i + 1 : i
    if (toks[start + 1]?.v !== '[') continue
    const { groups, next } = attrGroups(toks, start)
    if (!groups.some(isCfgTest)) { i = next - 1; continue }
    if (inner) {
      ranges.push([i, toks.length])
      for (let k = i; k < toks.length; k++) drop.add(k)
      break
    }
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
    ? [path.posix.join(dir, p), path.posix.join(base, p), path.posix.join(base, ...prefix, p)]
    : [path.posix.join(base, ...prefix, name + '.rs'), path.posix.join(base, ...prefix, name, 'mod.rs')]
  return cands.map(c => path.posix.normalize(c)).find(c => sources.has(c)) || null
}

function testOnlyFiles(sources, tokenized) {
  const testRanges = new Map([...tokenized].map(([name, toks]) => [name, stripTestItems(toks).ranges]))
  const testOnly = new Set()
  const decls = []
  for (const [name, toks] of tokenized) {
    const stack = []
    let depth = 0
    for (let i = 0; i < toks.length; i++) {
      const v = toks[i].v
      if (v === '{') depth++
      if (v === '}') { depth--; while (stack.length && stack[stack.length - 1].depth > depth) stack.pop() }
      let groups = []
      let j = i
      if (v === '#' && toks[i + 1]?.v === '[') { const a = attrGroups(toks, i); groups = a.groups; j = a.next }
      let k = j
      if (toks[k]?.v === 'pub') { k++; if (toks[k]?.v === '(') k = matchTok(toks, k, '(', ')') }
      if (toks[k]?.v === 'mod' && toks[k + 1]?.t === 'id' && (toks[k + 2]?.v === ';' || toks[k + 2]?.v === '{')) {
        const cfgTest = groups.some(isCfgTest) || stack.some(s => s.cfgTest)
        if (toks[k + 2].v === ';') {
          const p = groups.map(pathAttr).find(Boolean)
          const target = resolveMod(sources, name, stack.map(s => s.name), toks[k + 1].v, p)
          if (target) decls.push({ from: name, target, cfgTest })
        } else {
          stack.push({ name: toks[k + 1].v, cfgTest, depth: depth + 1 })
        }
        i = k + 2
        if (toks[k + 2].v === '{') depth++
      } else if (j !== i) {
        i = j - 1
      }
    }
  }
  let changed = true
  while (changed) {
    changed = false
    for (const d of decls) {
      if ((d.cfgTest || testOnly.has(d.from)) && !testOnly.has(d.target)) { testOnly.add(d.target); changed = true }
    }
    for (const t of [...testOnly]) {
      const stem = path.posix.basename(t, '.rs')
      const sub = stem === 'mod' ? path.posix.dirname(t) : path.posix.join(path.posix.dirname(t), stem)
      for (const key of sources.keys()) {
        if (key.startsWith(sub + '/') && !testOnly.has(key)) { testOnly.add(key); changed = true }
      }
    }
    for (const [name, toks] of tokenized) {
      const ranges = testRanges.get(name)
      for (let i = 0; i + 3 < toks.length; i++) {
        if (toks[i].v !== 'include' || toks[i + 1].v !== '!' || toks[i + 2].v !== '(' || toks[i + 3].t !== 'str') continue
        if (!testOnly.has(name) && !ranges.some(([a, b]) => a <= i && i < b)) continue
        const target = path.posix.normalize(path.posix.join(path.posix.dirname(name), toks[i + 3].v.replace(/\\/g, '/')))
        if (sources.has(target) && !testOnly.has(target)) { testOnly.add(target); changed = true }
      }
    }
  }
  return testOnly
}

function splitArgs(toks, open) {
  const args = []
  let cur = []
  let depth = 0
  for (let k = open + 1; k < toks.length; k++) {
    const v = toks[k].v
    if (['(', '[', '{'].includes(v)) depth++
    if ([')', ']', '}'].includes(v)) {
      if (!depth) { if (cur.length || args.length) args.push(cur); return args }
      depth--
    }
    if (v === ',' && !depth) { args.push(cur); cur = []; continue }
    cur.push(toks[k])
  }
  if (cur.length) args.push(cur)
  return args
}

function actionShape(arg) {
  let a = arg || []
  while (a[0]?.v === '&' || a[0]?.v === 'mut') a = a.slice(1)
  while (a[0]?.v === '(' && matchTok(a, 0, '(', ')') === a.length) a = a.slice(1, -1)
  if (a.length === 1 && a[0].t === 'str') return { lit: a[0].v.split('&')[0] }
  if (a[0]?.v === 'format' && a[1]?.v === '!' && a[2]?.v === '(' && a[3]?.t === 'str') {
    return { shape: 'format:' + a[3].v.split('{')[0].split('&')[0] }
  }
  const ids = []
  let k = 0
  while (a[k]?.t === 'id') { ids.push(a[k].v); if (a[k + 1]?.v === '::') k += 2; else break }
  if (ids.length && k === a.length - 1) return { shape: 'var:' + ids[ids.length - 1] }
  if (ids.length && a[k + 1]?.v === '(') return { shape: 'call:' + ids[ids.length - 1] }
  return { shape: 'other:' + a.slice(0, 3).map(t => t.v).join(' ') }
}

const FAMILY = ['api', 'api_with', 'api_status', 'api_bytes', 'api_signed', 'api_inner', 'signed_optional', 'signed_required']
const UNSIGNED = ['api', 'api_with', 'api_status', 'api_bytes']

export function scanProd(sources, signed, allow) {
  const tokenized = new Map([...sources].map(([name, src]) => [name, tokenize(src)]))
  const testOnly = testOnlyFiles(sources, tokenized)
  const bad = []
  const actual = { defs: new Map(), others: new Map(), nonlit: new Map(), signedLit: new Map(), optionalPairs: new Map(), confined: new Map() }
  const bump = (map, key) => map.set(key, (map.get(key) || 0) + 1)
  for (const [name, rawToks] of tokenized) {
    if (testOnly.has(name)) continue
    const { toks } = stripTestItems(rawToks)
    for (let i = 0; i < toks.length; i++) {
      const t = toks[i]
      if (t.t !== 'id' || !FAMILY.includes(t.v)) continue
      const prev = toks[i - 1]?.v
      const next = toks[i + 1]?.v
      if (prev === 'fn') { bump(actual.defs, `${name}:${t.v}`); continue }
      if (next !== '(') { bump(actual.others, `${name}:${t.v}`); continue }
      const args = splitArgs(toks, i + 1)
      const actionArg = prev === '::' ? args[1] : args[0]
      const { lit, shape } = actionShape(actionArg)
      if (t.v === 'api_signed' || t.v === 'api_inner') { bump(actual.confined, `${name}:${t.v}`); continue }
      if (t.v === 'signed_optional') {
        if (lit) bump(actual.optionalPairs, `${name}:${lit}`)
        else bump(actual.nonlit, `${name}:${t.v}:${shape}`)
        continue
      }
      if (t.v === 'signed_required') {
        if (!lit) bump(actual.nonlit, `${name}:${t.v}:${shape}`)
        continue
      }
      if (lit && signed.has(lit)) {
        const last = (args[args.length - 1] || []).map(x => (x.t === 'str' ? '"' + x.v + '"' : x.v)).join('')
        bump(actual.signedLit, `${name}:${t.v}:${lit}:${last}`)
      } else if (!lit) {
        if (shape.startsWith('format:') && signed.has(shape.slice(7))) bad.push(`${name}：${t.v} 用 format! 拼出要簽章的動作 ${shape.slice(7)}，沒帶簽章`)
        else bump(actual.nonlit, `${name}:${t.v}:${shape}`)
      }
    }
  }
  const labels = {
    defs: '同名函式定義只准登記的那幾處',
    others: 'api 家族名字非呼叫提及（別名、變數、欄位）只准登記的那幾處，別名引用守門看不出動作',
    nonlit: '非字面動作只准登記的那幾處（檔案:方法:形狀），新的非字面呼叫要先讓審查者看過再登記',
    signedLit: '用沒簽章的呼叫打要簽章的動作只准登記的那幾處（檔案:方法:動作:最後一個參數），同行寫 token 字樣不算帶簽章',
    optionalPairs: 'signed_optional 降級配對（檔案:動作）次數要和登記完全一致，多一支少一支都紅',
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

