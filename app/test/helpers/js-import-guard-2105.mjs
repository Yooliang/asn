const REGEX_KEYWORDS = new Set(['return', 'typeof', 'case', 'in', 'new', 'delete', 'void', 'instanceof', 'yield', 'await', 'else', 'do', 'throw', 'default', 'break', 'continue', 'debugger', 'extends'])
const CONTROL = new Set(['if', 'while', 'for', 'switch', 'with', 'catch'])
const MODIFIERS = new Set(['static', 'get', 'set', 'async', 'accessor', '*'])
const MULTI = ['>>>=', '...', '===', '!==', '**=', '<<=', '>>=', '&&=', '||=', '??=', '>>>', '=>', '==', '!=', '<=', '>=', '&&', '||', '??', '?.', '++', '--', '+=', '-=', '*=', '/=', '%=', '**', '<<', '>>', '&=', '|=', '^=']
const LINE_TERMINATOR = /[\n\r\u2028\u2029]/
const isNameChar = c => /[\w$]/.test(c) || (c.charCodeAt(0) >= 128 && !/\s/.test(c))
const decodeName = raw => raw.replace(/\\u\{([0-9a-fA-F]+)\}|\\u([0-9a-fA-F]{4})/g, (m, braced, plain) => {
  const cp = parseInt(braced ?? plain, 16)
  return cp > 0x10ffff ? ' ' : String.fromCodePoint(cp)
})
export const lexJs = source => {
  const blank = text => text.replace(/[^\n\r\u2028\u2029]/g, ' ')
  const countLines = text => (text.match(/\r\n|[\n\r\u2028\u2029]/g) || []).length
  const lineEnd = from => { let k = from; while (k < source.length && !LINE_TERMINATOR.test(source[k])) k++; return k }
  const tokens = [], comments = [], stack = [{ kind: 'root', ternary: 0 }]
  const pendingFunctions = [], pendingClasses = [], declarations = []
  let out = '', i = 0, line = 0, newlineBefore = false, prev = null, prevPrev = null
  const top = () => stack[stack.length - 1]
  const nearestBrace = () => { for (let k = stack.length - 1; k >= 0; k--) if (!['paren', 'bracket', 'template'].includes(stack[k].kind)) return stack[k]; return stack[0] }
  const push = (kind, value, cat, extra = {}) => {
    const token = { kind, value, cat, line, newlineBefore, ...extra }
    tokens.push(token); prevPrev = prev; prev = token; newlineBefore = false
    while (declarations.length && declarations[declarations.length - 1].depth > stack.length) declarations.pop()
    const decl = declarations[declarations.length - 1]
    if (decl && decl.depth === stack.length && token !== decl.keyword) {
      if (value === ';') declarations.pop()
      else if (decl.stage === 'name' && kind === 'name') { decl.stage = 'afterName'; decl.nameToken = token }
      else if (decl.stage === 'name' && (value === '{' || value === '[')) decl.stage = 'pattern'
      else if (decl.stage === 'pattern' && (value === '}' || value === ']')) decl.stage = 'afterPattern'
      else if (value === '=' && (decl.stage === 'afterName' || decl.stage === 'afterPattern')) decl.stage = 'init'
      else if (value === ',' && (decl.stage === 'init' || decl.stage === 'afterName')) decl.stage = 'name'
    }
    return token
  }
  const peek = from => {
    let j = from
    for (;;) {
      while (j < source.length && /\s/.test(source[j])) j++
      if (source.startsWith('//', j)) { j = lineEnd(j); continue }
      if (source.startsWith('/*', j)) { const end = source.indexOf('*/', j + 2); j = end < 0 ? source.length : end + 2; continue }
      break
    }
    if (j >= source.length) return ''
    if (/[A-Za-z_$]/.test(source[j]) || source.charCodeAt(j) >= 128) {
      let k = j
      while (k < source.length && isNameChar(source[k])) k++
      return decodeName(source.slice(j, k))
    }
    return source[j]
  }
  const matchingBack = end => {
    const pairs = { ']': '[', ')': '(', '}': '{' }, stackBack = [pairs[tokens[end].value]]
    for (let k = end - 1; k >= 0; k--) {
      const v = tokens[k].value
      if (pairs[v]) stackBack.push(pairs[v])
      else if (v === '${' && stackBack[stackBack.length - 1] === '{') { stackBack.pop(); if (!stackBack.length) return k }
      else if (v === stackBack[stackBack.length - 1]) { stackBack.pop(); if (!stackBack.length) return k }
      else if (tokens[k].kind === 'templateEnd') stackBack.push('templateStart')
      else if (tokens[k].kind === 'templateStart' && stackBack[stackBack.length - 1] === 'templateStart') { stackBack.pop(); if (!stackBack.length) return k }
    }
    return -1
  }
  const isMethodParen = () => {
    const brace = nearestBrace()
    if (brace.kind !== 'object' && brace.kind !== 'class') return false
    let keyStart = tokens.length - 1
    if (keyStart < 0) return false
    const key = tokens[keyStart]
    if (key.value === ']') keyStart = matchingBack(keyStart)
    else if (key.kind === 'templateEnd') {
      let depth = 1; keyStart--
      while (keyStart >= 0 && depth > 0) {
        if (tokens[keyStart].kind === 'templateEnd') depth++
        else if (tokens[keyStart].kind === 'templateStart') depth--
        if (depth > 0) keyStart--
      }
    } else if (key.kind !== 'name' && key.kind !== 'string' && key.kind !== 'number') return false
    if (keyStart < 0) return false
    let j = keyStart - 1
    if (tokens[j]?.value === '#') j--
    while (j >= 0 && MODIFIERS.has(tokens[j].value) && tokens[j].kind !== 'string') j--
    const before = tokens[j]?.value
    const head = tokens[j + 1]
    const ambiguous = head && (head.value === '*' || head.value === '[' || head.kind === 'templateStart')
    if (before === '{' || before === ',' || before === ';') return true
    if (before === '}') return ambiguous ? 'maybe' : true
    if (brace.kind !== 'class' || !head?.newlineBefore) return false
    const prevToken = tokens[j]
    const valueEnding = prevToken && (['name', 'string', 'number', 'regex', 'templateEnd'].includes(prevToken.kind) || [']', ')', '++', '--'].includes(prevToken.value))
    if (!valueEnding) return false
    return ambiguous ? 'maybe' : true
  }
  const stmtPosition = token => !token || token.cat === 'stmt' || [';', 'else', 'do', 'export', 'default'].includes(token.value) || (token.value === '{' && ['block', 'switch', 'function', 'method', 'arrow', 'templateExpr'].includes(token.braceKind)) || (token.value === ':' && token.colonKind === 'label')
  const stmtPositionAt = index => stmtPosition(tokens[index]) || (tokens[index]?.kind === 'string' && ['from', 'import'].includes(tokens[index - 1]?.value))
  if (source.startsWith('#!')) {
    const stop = lineEnd(0)
    comments.push([0, stop])
    out += blank(source.slice(0, stop)); i = stop
  }
  while (i < source.length) {
    const frame = top(), ch = source[i]
    if (frame.kind === 'template') {
      if (ch === '\\') { const seg = source.slice(i, i + 2); out += blank(seg); line += countLines(seg); i += 2 }
      else if (ch === '`') { out += ch; i++; stack.pop(); push('templateEnd', '`', 'value') }
      else if (ch === '$' && source[i + 1] === '{') { out += '${'; i += 2; stack.push({ kind: 'templateExpr', ternary: 0, afterCat: 'value' }); push('punct', '${', 'op') }
      else { out += blank(ch); if (LINE_TERMINATOR.test(ch) && (ch !== '\n' || source[i - 1] !== '\r')) line++; i++ }
      continue
    }
    if (/\s/.test(ch) || ch === '\uFEFF') {
      out += ch; i++
      if (LINE_TERMINATOR.test(ch)) { newlineBefore = true; if (ch !== '\n' || source[i - 2] !== '\r') line++ }
      continue
    }
    if (source.startsWith('//', i) || source.startsWith('/*', i)) {
      const lineComment = source.startsWith('//', i)
      const end = lineComment ? lineEnd(i) : source.indexOf('*/', i + 2)
      const stop = lineComment ? end : end < 0 ? source.length : end + 2
      const seg = source.slice(i, stop)
      comments.push([i, stop])
      out += blank(seg); line += countLines(seg)
      if (LINE_TERMINATOR.test(seg)) newlineBefore = true
      i = stop; continue
    }
    if (ch === '"' || ch === "'") {
      let j = i + 1
      while (j < source.length && source[j] !== ch && source[j] !== '\n' && source[j] !== '\r') j += source[j] === '\\' ? (source[j + 1] === '\r' && source[j + 2] === '\n' ? 3 : 2) : 1
      const closed = source[j] === ch
      const seg = source.slice(i, closed ? j + 1 : j)
      out += ch + blank(seg.slice(1, closed ? -1 : undefined)) + (closed ? ch : '')
      line += countLines(seg); i = closed ? j + 1 : j
      push('string', '', 'value'); continue
    }
    if (ch === '`') { out += ch; i++; stack.push({ kind: 'template', ternary: 0 }); push('templateStart', '`', 'op'); continue }
    if (ch === '/') {
      const decl = declarations[declarations.length - 1]
      const specifier = prev?.kind === 'string' && (prevPrev?.value === 'from' || prevPrev?.value === 'import')
      const breakLabel = prev?.kind === 'name' && (prevPrev?.value === 'break' || prevPrev?.value === 'continue') && !prev.newlineBefore
      const declName = decl && decl.depth === stack.length && decl.stage === 'afterName' && decl.nameToken === prev
      const forOf = prev?.value === 'of' && frame.kind === 'paren' && frame.keyword === 'for'
      const regexAllowed = !prev || prev.cat === 'stmt' || prev.cat === 'op' || specifier || breakLabel || declName || forOf
      if (regexAllowed) {
        let j = i + 1, inClass = false
        while (j < source.length && !LINE_TERMINATOR.test(source[j])) {
          if (source[j] === '\\') j += 2
          else if (source[j] === '[') { inClass = true; j++ }
          else if (source[j] === ']') { inClass = false; j++ }
          else if (source[j] === '/' && !inClass) break
          else j++
        }
        if (source[j] === '/') {
          let k = j + 1
          while (k < source.length && /[A-Za-z]/.test(source[k])) k++
          out += '/' + blank(source.slice(i + 1, j)) + '/' + source.slice(j + 1, k); i = k
          push('regex', '', 'value'); continue
        }
      }
      if (source[i + 1] === '=') { out += '/='; i += 2; push('punct', '/=', 'op') }
      else { out += ch; i++; push('punct', '/', 'op') }
      continue
    }
    if (ch === '{') {
      let kind, afterCat = 'value'
      const pendingClass = pendingClasses[pendingClasses.length - 1]
      if (prev?.parenFunction) { kind = 'function'; afterCat = prev.parenFunction.decl ? 'stmt' : 'value'; pendingFunctions.pop() }
      else if (prev?.parenMethod) kind = 'method'
      else if (prev?.value === ')') { kind = prev.parenKeyword === 'switch' ? 'switch' : 'block'; afterCat = 'stmt' }
      else if (prev?.value === '=>') kind = 'arrow'
      else if (pendingClass && pendingClass.depth === stack.length && !['=', '(', ',', '[', ':', '?', '...', 'return', 'throw', 'case', 'typeof', 'void', 'delete', 'in', 'of', 'instanceof', 'yield', 'await', '!', '~', '+', '-', '*', '/', '%', '&', '|', '^', '<', '>'].includes(prev?.value)) {
        kind = 'class'; afterCat = pendingClass.decl ? 'stmt' : 'value'; pendingClasses.pop()
      } else if (prev?.value === ':') { kind = prev.colonKind === 'ternary' || nearestBrace().kind === 'object' ? 'object' : 'block'; afterCat = kind === 'block' ? 'stmt' : 'value' }
      else if (!prev || [';', '{', '}', 'else', 'do', 'try', 'finally', 'catch'].includes(prev.value)) { kind = 'block'; afterCat = 'stmt' }
      else if (['const', 'let', 'var'].includes(prev.value)) kind = 'object'
      else if (prev.value === 'import' || prev.value === 'export') { kind = prev.value; afterCat = prev.value === 'export' ? 'stmt' : 'value' }
      else if (prev.value === 'static' && nearestBrace().kind === 'class') { kind = 'block'; afterCat = 'stmt' }
      else if (prev.value === 'default' && prevPrev?.value === 'export') kind = 'object'
      else if (prev.cat === 'value') { kind = 'block'; afterCat = 'stmt' }
      else kind = 'object'
      stack.push({ kind, ternary: 0, afterCat }); out += ch; i++
      push('punct', '{', 'op', { braceKind: kind }); continue
    }
    if (ch === '}') {
      let braceKind = 'block', afterCat = 'stmt'
      if (frame.kind === 'templateExpr') { braceKind = 'templateExpr'; afterCat = 'value'; stack.pop() }
      else {
        for (let k = stack.length - 1; k > 0; k--) {
          const popped = stack.pop()
          if (!['paren', 'bracket', 'template'].includes(popped.kind)) { braceKind = popped.kind; afterCat = popped.afterCat ?? 'stmt'; break }
        }
      }
      out += ch; i++; push('punct', '}', afterCat, { braceKind }); continue
    }
    if (ch === '(') {
      const method = isMethodParen()
      const controlName = prev?.kind === 'name' && CONTROL.has(prev.value) && prevPrev?.value !== '.' && !method
      const forAwait = prev?.value === 'await' && prevPrev?.value === 'for'
      const pendingFn = pendingFunctions[pendingFunctions.length - 1]
      const functionRef = pendingFn && pendingFn.stage === 'params' && pendingFn.depth === stack.length && ['function', '*'].includes(prev?.value) || (pendingFn && pendingFn.stage === 'params' && pendingFn.depth === stack.length && prev?.kind === 'name' && prevPrev?.value === 'function') || (pendingFn && pendingFn.stage === 'params' && pendingFn.depth === stack.length && prev?.kind === 'name' && prevPrev?.value === '*') ? pendingFn : null
      if (functionRef) functionRef.stage = 'inParams'
      const frame = { kind: 'paren', ternary: 0, control: controlName || forAwait, keyword: controlName ? prev.value : forAwait ? 'for' : null, method: method === true, maybeMethod: method === 'maybe', functionRef, openToken: null }
      stack.push(frame)
      out += ch; i++; frame.openToken = push('punct', '(', 'op', { method: method === true, control: controlName || forAwait }); continue
    }
    if (ch === ')') {
      let paren = null
      for (let k = stack.length - 1; k > 0; k--) { const popped = stack.pop(); if (popped.kind === 'paren') { paren = popped; break } }
      if (paren?.functionRef) paren.functionRef.stage = 'body'
      if (paren?.maybeMethod && peek(i + 1) === '{') { paren.method = true; if (paren.openToken) paren.openToken.method = true }
      out += ch; i++
      push('punct', ')', paren?.control ? 'stmt' : 'value', { parenMethod: !!paren?.method, parenKeyword: paren?.keyword ?? null, parenFunction: paren?.functionRef ?? null })
      continue
    }
    if (ch === '[') { stack.push({ kind: 'bracket', ternary: 0 }); out += ch; i++; push('punct', '[', 'op'); continue }
    if (ch === ']') {
      for (let k = stack.length - 1; k > 0; k--) { if (stack.pop().kind === 'bracket') break }
      out += ch; i++; push('punct', ']', 'value'); continue
    }
    if (ch === '#' && /[A-Za-z_$]/.test(source[i + 1] ?? '')) {
      let j = i + 1
      while (j < source.length && isNameChar(source[j])) j++
      out += source.slice(i, j); const raw = source.slice(i, j); i = j
      push('name', decodeName(raw), 'value'); continue
    }
    if (/[A-Za-z_$]/.test(ch) || ch.charCodeAt(0) >= 128 || (ch === '\\' && source[i + 1] === 'u')) {
      let j = i
      while (j < source.length) {
        const c = source[j]
        if (isNameChar(c)) j++
        else if (c === '\\' && source[j + 1] === 'u') {
          if (source[j + 2] === '{') { const close = source.indexOf('}', j + 3); j = close < 0 ? source.length : close + 1 }
          else j += 6
        } else break
      }
      const raw = source.slice(i, j), value = decodeName(raw), next = peek(j)
      out += raw; i = j
      const property = prev?.value === '.' || prev?.value === '?.'
      const brace = nearestBrace()
      const keyContext = (brace.kind === 'object' || brace.kind === 'class') && ['{', ',', ';', '}', 'static', 'get', 'set', 'async', 'accessor', '*'].includes(prev?.value)
      const cat = !property && REGEX_KEYWORDS.has(value) ? 'op' : 'value'
      const token = push('name', value, cat)
      if (!property && !(keyContext && (next === '(' || next === ':'))) {
        if (value === 'function' && (next === '(' || next === '*' || /^[A-Za-z_$]/.test(next) || next.charCodeAt(0) >= 128)) {
          const effectiveIndex = prevPrev?.value === 'async' ? tokens.length - 3 : tokens.length - 2
          pendingFunctions.push({ decl: stmtPositionAt(effectiveIndex), depth: stack.length, stage: 'params' })
        } else if (value === 'class' && (next === '{' || next === 'extends' || /^[A-Za-z_$]/.test(next) || next.charCodeAt(0) >= 128)) {
          pendingClasses.push({ decl: stmtPositionAt(tokens.length - 2), depth: stack.length })
        } else if (['const', 'let', 'var'].includes(value) && (next === '{' || next === '[' || /^[A-Za-z_$]/.test(next) || next.charCodeAt(0) >= 128) && (stmtPositionAt(tokens.length - 2) || prevPrev?.value === '(')) {
          const decl = { depth: stack.length, stage: 'name', keyword: token, nameToken: null }
          declarations.push(decl)
        }
      }
      continue
    }
    if (/[0-9]/.test(ch) || (ch === '.' && /[0-9]/.test(source[i + 1] ?? ''))) {
      let j = i
      while (j < source.length && /[\w.]/.test(source[j])) j++
      out += source.slice(i, j); i = j; push('number', '', 'value'); continue
    }
    const multi = MULTI.find(m => source.startsWith(m, i) && !(m === '?.' && /[0-9]/.test(source[i + 2] ?? '')))
    const punct = multi ?? ch
    out += punct; i += punct.length
    let cat = 'op', extra = {}
    if (punct === ';') cat = 'stmt'
    else if (punct === '.' || punct === '?.' || punct === '#') cat = 'member'
    else if (punct === '++' || punct === '--') cat = prev?.cat === 'value' && !newlineBefore ? 'value' : 'op'
    else if (punct === '?') top().ternary++
    else if (punct === ':') {
      let colonKind = 'label'
      if (top().ternary > 0) { top().ternary--; colonKind = 'ternary' }
      else if (nearestBrace().kind === 'object') colonKind = 'object'
      extra = { colonKind }
    }
    push('punct', punct, cat, extra)
  }
  return { masked: out, tokens, comments }
}
export const stripJsComments = source => {
  const { comments } = lexJs(source)
  if (!comments.length) return source
  const parts = []
  let last = 0
  for (const [start, stop] of comments) { parts.push(source.slice(last, start), source.slice(start, stop).replace(/[^\n\r\u2028\u2029]/g, ' ')); last = stop }
  parts.push(source.slice(last))
  return parts.join('')
}
const ATTR_ENTITIES = { quot: '"', QUOT: '"', apos: "'", amp: '&', AMP: '&', lt: '<', LT: '<', gt: '>', GT: '>', grave: '`', DiacriticalGrave: '`', sol: '/', ast: '*', midast: '*', bsol: '\\', NewLine: '\n', Tab: '\t' }
const decodeAttrEntities = text => text.replace(/&(?:#([0-9]+);?|#[xX]([0-9a-fA-F]+);?|(quot|QUOT|amp|AMP|lt|LT|gt|GT)(?:;|(?![A-Za-z0-9=]))|(apos|grave|DiacriticalGrave|sol|ast|midast|bsol|NewLine|Tab);)/g, (m, dec, hex, legacy, named) => legacy || named ? ATTR_ENTITIES[legacy ?? named] : String.fromCodePoint(Math.min(parseInt(dec ?? hex, dec ? 10 : 16), 0x10ffff)))
export const stripHtmlComments = (text, maskCss = s => s) => {
  const commentEnd = /--!?>/g
  const onAttrs = tag => tag.replace(/(?<=[\s/"'])([a-zA-Z_:][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/g, (m, name, dq, sq, uq) => {
    const value = decodeAttrEntities(dq ?? sq ?? uq), quote = dq !== undefined ? '"' : sq !== undefined ? "'" : ''
    if (/^on\w+$/i.test(name)) return name + '=' + quote + stripJsComments(value) + quote
    if (/^style$/i.test(name)) return name + '=' + quote + maskCss(value) + quote
    if (/^srcdoc$/i.test(name)) return name + '="' + stripHtmlComments(value, maskCss).replace(/"/g, '&quot;') + '"'
    const jsUrl = /^([\s\u0000-\u0020]*javascript:)([\s\S]*)$/i.exec(value)
    if (jsUrl) return name + '=' + quote + jsUrl[1] + stripJsComments(jsUrl[2]) + quote
    return m
  })
  const tagEnd = start => { let quote = '', prev = ''; for (let j = start; j < text.length; j++) { const c = text[j]; if (quote) { if (c === quote) { quote = ''; prev = c } } else if ((c === '"' || c === "'") && prev === '=') quote = c; else if (c === '>') return j + 1; else if (!/\s/.test(c)) prev = c } return text.length }
  const parts = []
  let i = 0
  while (i < text.length) {
    const lt = text.indexOf('<', i)
    if (lt < 0) { parts.push(text.slice(i)); break }
    parts.push(text.slice(i, lt))
    if (text.startsWith('<!-->', lt)) { parts.push(' '); i = lt + 5; continue }
    if (text.startsWith('<!--->', lt)) { parts.push(' '); i = lt + 6; continue }
    if (text.startsWith('<!--', lt)) {
      commentEnd.lastIndex = lt + 4
      const found = commentEnd.exec(text)
      if (!found) { parts.push(' '); break }
      parts.push(' '); i = found.index + found[0].length; continue
    }
    const end = tagEnd(lt), tag = text.slice(lt, end), raw = /^<(script|style)(?=[\s/>])/i.exec(tag), inert = /^<(textarea|title|xmp|iframe|noembed|noframes)(?=[\s/>])/i.exec(tag)
    if (raw) {
      const isScript = raw[1].toLowerCase() === 'script'
      let found = null
      if (isScript) {
        const scan = /<!-->|<!--->|<!--|<script(?=[\s/>])|<\/script(?:[\s/](?:[^>"']|"[^"]*"|'[^']*')*)?>|-->/gi
        scan.lastIndex = end
        let state = 'data', m
        while ((m = scan.exec(text))) {
          const tok = m[0].toLowerCase()
          if (tok === '<!--') { if (state === 'data') state = 'escaped' }
          else if (tok.startsWith('<script')) { if (state === 'escaped') state = 'double' }
          else if (tok.startsWith('</script')) { if (state === 'double') state = 'escaped'; else { found = { index: m.index, 0: m[0] }; break } }
          else if (state !== 'data') state = 'data'
        }
      } else {
        const close = new RegExp('</' + raw[1] + '(?:[\\s/](?:[^>"\']|"[^"]*"|\'[^\']*\')*)?>', 'ig'); close.lastIndex = end
        found = close.exec(text)
      }
      const contentEnd = found ? found.index : text.length
      parts.push(onAttrs(tag), isScript ? stripJsComments(text.slice(end, contentEnd)) : maskCss(text.slice(end, contentEnd)), found ? found[0] : '')
      i = found ? contentEnd + found[0].length : text.length; continue
    }
    if (inert && !/\/\s*>$/.test(tag)) {
      const close = new RegExp('</' + inert[1] + '(?:[\\s/](?:[^>"\']|"[^"]*"|\'[^\']*\')*)?>', 'ig'); close.lastIndex = end
      const found = close.exec(text), contentEnd = found ? found.index : text.length
      parts.push(onAttrs(tag), text.slice(end, contentEnd), found ? found[0] : '')
      i = found ? contentEnd + found[0].length : text.length; continue
    }
    parts.push(onAttrs(tag)); i = end
  }
  return parts.join('')
}
export const stripCodeComments = (text, maskCss) => /^\s*</.test(text) ? stripHtmlComments(text, maskCss) : stripJsComments(text)
export const cssUnescape = text => text.replace(/\\([0-9a-fA-F]{1,6}[ \t\n\r\f]?|.)/g, (_, esc) => /^[0-9a-fA-F]/.test(esc) ? String.fromCodePoint(parseInt(esc, 16)) : esc)
export const cssEscapeDecode = text => text.replace(/\\([0-9a-fA-F]{1,6})(?:\r\n|[ \t\n\r\f])?/g, (_, h) => String.fromCodePoint(Math.min(parseInt(h, 16), 0x10ffff))).replace(/\\([\s\S])/g, '$1')
export const cssUnescapeStrict = text => text.replace(/\\(?:(\r\n|[\r\n\f])|([0-9a-fA-F]{1,6})(?:\r\n|[ \t\n\r\f])?|([\s\S]))/g, (_, continuation, hex, escaped) => {
  const codePoint = hex ? parseInt(hex, 16) : 0
  return continuation ? '' : !hex ? escaped : codePoint === 0 || codePoint > 0x10ffff || (codePoint >= 0xd800 && codePoint <= 0xdfff) ? '\uFFFD' : String.fromCodePoint(codePoint) })
export const boundNames = tokens => {
  const bound = new Set(), value = i => tokens[i]?.value, kind = i => tokens[i]?.kind
  const matching = start => {
    const pairs = { '(': ')', '[': ']', '{': '}', '${': '}' }, stack = [pairs[value(start)]]
    for (let i = start + 1; i < tokens.length; i++) {
      if (pairs[value(i)]) stack.push(pairs[value(i)])
      else if (value(i) === stack[stack.length - 1]) { stack.pop(); if (stack.length === 0) return i }
    }
    return tokens.length
  }
  const skipExpr = (i, stops) => {
    let depth = 0
    while (i < tokens.length) {
      const v = value(i)
      if (depth === 0 && stops.includes(v)) break
      if (v === '(' || v === '[' || v === '{' || v === '${') depth++
      else if (v === ')' || v === ']' || v === '}') { if (depth === 0) break; depth-- }
      i++
    }
    return i
  }
  const skipMember = i => { while (value(i) === '.' || value(i) === '?.' || value(i) === '[') i = value(i) === '[' ? matching(i) + 1 : value(i + 1) === '[' ? matching(i + 1) + 1 : i + 2; return i }
  const pattern = i => {
    if (value(i) === '...') return pattern(i + 1)
    if (kind(i) === 'name') { if (['.', '?.', '['].includes(value(i + 1))) return skipMember(i + 1); bound.add(value(i)); return i + 1 }
    if (value(i) === '{' || value(i) === '[') {
      const close = value(i) === '{' ? '}' : ']'
      i++
      while (i < tokens.length && value(i) !== close) {
        if (value(i) === ',') { i++; continue }
        if (close === ']') i = pattern(i)
        else if (value(i) === '...') i = pattern(i + 1)
        else if (value(i) === '[') { i = matching(i) + 1; if (value(i) === ':') i = pattern(i + 1) }
        else if (kind(i) === 'name' || kind(i) === 'string' || kind(i) === 'number') {
          const key = value(i), keyKind = kind(i); i++
          if (value(i) === ':') i = pattern(i + 1)
          else if (keyKind === 'name' && ['.', '?.', '['].includes(value(i))) i = skipMember(i)
          else if (keyKind === 'name') bound.add(key)
        } else i++
        if (value(i) === '=') i = skipExpr(i + 1, [',', close])
      }
      return i + 1
    }
    return i + 1
  }
  const params = open => { let i = open + 1; while (i < tokens.length && value(i) !== ')') { if (value(i) === ',') { i++; continue } i = pattern(i); if (value(i) === '=') i = skipExpr(i + 1, [',', ')']) } }
  const declarators = start => { let i = start; while (i < tokens.length) { i = pattern(i); if (value(i) === '=') i = skipExpr(i + 1, [',', ';']); if (value(i) === ',') { i++; continue } break } }
  const importBindings = start => {
    let i = start
    if (value(i) === '(' || value(i) === '.') return
    if (kind(i) === 'name') { bound.add(value(i)); i++; if (value(i) === ',') i++ }
    if (value(i) === '*') { if (value(i + 1) === 'as' && kind(i + 2) === 'name') bound.add(value(i + 2)) }
    else if (value(i) === '{') {
      i++
      while (i < tokens.length && value(i) !== '}') {
        if (value(i) === ',') { i++; continue }
        if (kind(i) === 'name' || kind(i) === 'string') {
          const key = value(i), keyKind = kind(i); i++
          if (value(i) === 'as') { if (kind(i + 1) === 'name') bound.add(value(i + 1)); i += 2 }
          else if (keyKind === 'name') bound.add(key)
        } else i++
      }
    }
  }
  const assignPrev = new Set([undefined, '(', '[', ';', '{', '}', ',', '=', '=>', ':', '?', 'return', 'yield', 'await', 'throw', 'case', 'typeof', 'void', 'delete', 'in', 'of', 'instanceof', '&&', '||', '??', '!', '...', 'default', '${', '+=', '-=', '*=', '/=', '%=', '**=', '<<=', '>>=', '>>>=', '&=', '|=', '^=', '&&=', '||=', '??='])
  const braceStack = []
  for (let i = 0; i < tokens.length; i++) {
    const v = value(i), prevValue = value(i - 1)
    if (v === '{' || v === '${') braceStack.push(tokens[i].braceKind ?? 'block')
    else if (v === '}') braceStack.pop()
    if (kind(i) === 'name') {
      const property = prevValue === '.' || prevValue === '?.'
      const methodName = value(i + 1) === '(' && tokens[i + 1]?.method
      const keyName = value(i + 1) === ':' && (braceStack[braceStack.length - 1] === 'object' || braceStack[braceStack.length - 1] === 'class')
      if (property || methodName || keyName) continue
      if (v === 'const' || v === 'let' || v === 'var') { if (kind(i + 1) === 'name' || value(i + 1) === '{' || value(i + 1) === '[') declarators(i + 1) }
      else if (v === 'function') {
        let j = i + 1
        if (value(j) === '*') j++
        if (kind(j) === 'name') { bound.add(value(j)); j++ }
        if (value(j) === '(') params(j)
      } else if (v === 'class') { if (kind(i + 1) === 'name' && value(i + 1) !== 'extends') bound.add(value(i + 1)) }
      else if (v === 'catch') { if (prevValue === '}' && value(i + 1) === '(') pattern(i + 2) }
      else if (v === 'import') importBindings(i + 1)
      else if (v === 'using') {
        const awaitUsing = prevValue === 'await' && [';', '{', '}', '(', ':', 'export', undefined].includes(value(i - 2))
        const plainUsing = [';', '{', '}', '(', ':', 'export', undefined].includes(prevValue)
        if ((awaitUsing || plainUsing) && kind(i + 1) === 'name' && (value(i + 2) === '=' || value(i + 2) === 'of')) declarators(i + 1)
      } else if (value(i + 1) === '=>') bound.add(v)
      const postfixInc = ['++', '--'].includes(prevValue) && (['number', 'string', 'regex', 'templateEnd', 'name'].includes(kind(i - 2)) || [')', ']'].includes(value(i - 2)))
      if (!(braceStack[braceStack.length - 1] === 'class' && (postfixInc || ['{', ';', '}', 'static', 'accessor', ')', ']'].includes(prevValue) || ['number', 'string', 'regex', 'templateEnd', 'name'].includes(kind(i - 1)))) && (['=', '+=', '-=', '*=', '/=', '%=', '**=', '<<=', '>>=', '>>>=', '&=', '|=', '^=', '&&=', '||=', '??=', '++', '--'].includes(value(i + 1)) || (['++', '--'].includes(prevValue) && !postfixInc) || (prevValue === '(' && ['of', 'in'].includes(value(i + 1)) && (value(i - 2) === 'for' || (value(i - 2) === 'await' && value(i - 3) === 'for'))))) bound.add(v)
    } else if (v === '(') { if (tokens[i].method || value(matching(i) + 1) === '=>') params(i) }
    else if (v === '{' || v === '[') {
      const next = value(matching(i) + 1)
      if ((next === '=' && (assignPrev.has(prevValue) || tokens[i - 1]?.cat === 'stmt' || ['else', 'do'].includes(prevValue) || (prevValue === '*' && value(i - 2) === 'yield'))) || ((next === 'of' || next === 'in') && prevValue === '(')) pattern(i)
    }
  }
  return bound
}
export const stripLineComments = text => text.replace(/(https?|ftp|file|blob|data):\/\//gi, '$1:\u0001\u0001').replace(/(^|[^\/:])\/\/[^\n\r\u2028\u2029]*/g, '$1')

export const boundText = (source, pattern, exact) => { const at = lexJs(source).masked.search(pattern); return at >= 0 && source.slice(at).startsWith(exact) }
const BANNED_USES = [/(?:^|\n)const BANNED_NAMES$/, /\bfor \(const [A-Za-z_$][\w$]* of BANNED_NAMES$/, /\bmakeImportViolations\(EXACT_IMPORTS, BANNED_NAMES$/, /[{,] BANNED_NAMES$/]
const BANNED_AFTER = [/^ = /, /^\)/, /^(?:\)|, OWN_DEFS\))/, /^: /]
const BANNED_KEYS = new Set(['Object', 'freeze', 'constructor', '__proto__', 'prototype', 'globalThis', 'global', 'Reflect', 'setPrototypeOf', 'defineProperty', 'defineProperties'])
const unescapeJs = text => text.replace(/\\(?:x([0-9a-fA-F]{2})|u\{([0-9a-fA-F]+)\}|u([0-9a-fA-F]{4})|(\r\n|[\s\S]))/g, (_, x, u1, u2, c) => x || u1 || u2 ? String.fromCodePoint(parseInt(x || u1 || u2, 16)) : /[\r\n\u2028\u2029]/.test(c) ? '' : c)
const subscriptsTouch = (source, masked) => {
  for (const key of masked.matchAll(/(['"`])([ \r\n\u2028\u2029]*)\1(?=[\s)\]]*:)/g)) { const text = source.substr(key.index + 1, key[2].length); if (BANNED_KEYS.has(unescapeJs(text))) return true }
  for (const open of masked.matchAll(/(?<=[\w$)\]}'"`]\s*|\?\.\s*)\[/g)) {
    const head = masked.slice(0, open.index)
    if (/(?<![\w$.])(?:in|return|typeof|case|void|delete|yield|await|instanceof|new|else|do)\s*$/.test(head) || /\bfor\s*\(\s*(?:const|let|var)\s+(?:[\w$]+|\[[\w$\s,]*\]|\{[\w$\s,:]*\})\s+of\s*$/.test(head)) continue
    let depth = 0, end = open.index
    for (; end < masked.length; end++) { if (masked[end] === '[') depth++; else if (masked[end] === ']' && --depth === 0) break }
    for (const q of masked.slice(open.index, end).matchAll(/(['"`])([ \r\n\u2028\u2029]*)\1/g)) {
      const text = source.substr(open.index + q.index + 1, q[2].length)
      if (text.includes('\\') || BANNED_KEYS.has(text)) return true
    }
  }
  return false
}
export const bannedLineOf = source => {
  const lines = source.split(/\r\n|[\n\r\u2028\u2029]/), masked = lexJs(source).masked
  const maskedLines = masked.split(/\r\n|[\n\r\u2028\u2029]/), flat = maskedLines.join('\n')
  if (flat.includes('\\') || /(?<![\w$])Object(?![\w$])(?!\.(?:freeze|keys|entries|fromEntries|isFrozen)\()/.test(flat) || /(?<![\w$])(?:globalThis|constructor|Reflect|__proto__|prototype|setPrototypeOf|defineProperty|defineProperties|global)(?![\w$])/.test(flat) || /(?<!(?<![\w$.])Object\.)(?<![\w$])freeze(?![\w$])/.test(flat)) return -1
  if (subscriptsTouch(source, masked)) return -1
  for (const m of flat.matchAll(/(?<![\w$])BANNED_NAMES(?![\w$])/g)) {
    const before = flat.slice(0, m.index + m[0].length), after = flat.slice(m.index + m[0].length)
    if (!BANNED_USES.some((re, k) => re.test(before) && BANNED_AFTER[k].test(after))) return -1
  }
  const at = maskedLines.flatMap((line, k) => line.startsWith('const BANNED_NAMES = ') ? [k] : [])
  if (at.length !== 1) return -1
  const start = maskedLines.slice(0, at[0]).reduce((n, line) => n + line.length + 1, 0), opened = flat.slice(0, start)
  if ((opened.match(/[([{]/g) ?? []).length !== (opened.match(/[)\]}]/g) ?? []).length) return -1
  if (!maskedLines[at[0]].endsWith(';') && /^\s*(?:[.([`+\-*/%?:,=<>&|^!~]|in(?:stanceof)?(?![\w$]))/.test(flat.slice(start + maskedLines[at[0]].length))) return -1
  const m = /^const BANNED_NAMES = (Object\.freeze\()?\[((?:'[A-Za-z_$][\w$]*'(?:, '[A-Za-z_$][\w$]*')*)?)\](\))?;?$/.exec(lines[at[0]])
  if (!m || !m[1] !== !m[3] || maskedLines[at[0]] !== lines[at[0]].replace(/'[^']*'/g, q => "'" + ' '.repeat(q.length - 2) + "'")) return -1
  return at[0]
}
export const bannedNamesOf = source => {
  const at = bannedLineOf(source)
  if (at < 0) return null
  const list = /\[(.*)\]/.exec(source.split(/\r\n|[\n\r\u2028\u2029]/)[at])[1]
  return list ? list.split(', ').map(q => q.slice(1, -1)) : []
}

export const makeImportViolations = (exactImports, bannedNames, ownDefs = {}) => source => {
  const { masked, tokens } = lexJs(source)
  const maskedLines = masked.split(/\r\n|[\n\r\u2028\u2029]/), sourceLines = source.split(/\r\n|[\n\r\u2028\u2029]/)
  const skeleton = line => line.replace(/'[^']*'/, m => "'" + ' '.repeat(m.length - 2) + "'")
  const exactLines = new Set()
  maskedLines.forEach((line, idx) => { if (exactImports.some(exact => skeleton(exact) === line && sourceLines[idx] === exact)) exactLines.add(idx) })
  const violations = exactImports.filter(exact => !maskedLines.some((line, idx) => skeleton(exact) === line && sourceLines[idx] === exact)).map(exact => 'missing exact import: ' + exact)
  const filteredTokens = tokens.filter(token => !exactLines.has(token.line))
  const bound = boundNames(filteredTokens)
  const ownLineOf = k => sourceLines.findIndex(line => line.startsWith(ownDefs[k]))
  const ownTokenIdx = new Set(Object.keys(ownDefs).map(k => filteredTokens.findIndex(token => token.line === ownLineOf(k) && token.kind === 'name' && token.value === k)).filter(idx => idx >= 0))
  const secondBound = boundNames(filteredTokens.filter((_, idx) => !ownTokenIdx.has(idx)))
  let maskedNoOwn = masked
  for (const k of Object.keys(ownDefs)) maskedNoOwn = maskedNoOwn.replace(lexJs(ownDefs[k]).masked, '')
  const reassigned = k => new RegExp('(?<![\\w$.])' + k + '\\s*(?:\\+\\+|--|(?:\\*\\*|&&|\\|\\||\\?\\?|[+\\-*/%&|^])?=(?![=>]))|(?<![\\w$.])(?:\\+\\+|--)\\s*' + k + '(?![\\w$])').test(maskedNoOwn)
  for (const name of bannedNames) {
    if (!bound.has(name)) continue
    const own = ownDefs[name]
    if (own && sourceLines.filter(line => line.startsWith(own)).length === 1 && !secondBound.has(name) && !reassigned(name)) continue
    violations.push('local redefinition: ' + name)
  }
  return violations
}
