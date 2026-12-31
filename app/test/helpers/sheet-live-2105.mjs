const entityChar = n => String.fromCodePoint(n === 0 || n > 0x10FFFF || (n >= 0xD800 && n <= 0xDFFF) ? 0xFFFD : n)
const NAMED_ENTITIES = { sol: '/', Tab: '\t', NewLine: '\n', colon: ':', amp: '&', AMP: '&', lt: '<', LT: '<', gt: '>', GT: '>', quot: '"', QUOT: '"', apos: "'", period: '.', bsol: '\\', hyphen: '-', num: '#', quest: '?', percnt: '%' }
export const decodeEntities = text => text.replace(/&#(?:x|X)([0-9a-fA-F]+);?|&#(\d+);?|&(sol|Tab|NewLine|colon|amp|AMP|lt|LT|gt|GT|quot|QUOT|apos|period|bsol|hyphen|num|quest|percnt);/g,
  (_, hex, dec, named) => named ? NAMED_ENTITIES[named] : entityChar(hex ? parseInt(hex, 16) : Number(dec)))
const RAW_TEXT = new Set(['script', 'style', 'textarea', 'title', 'xmp', 'iframe', 'noembed', 'noframes', 'noscript'])
const BREAKOUT = new Set(['b', 'big', 'blockquote', 'body', 'br', 'center', 'code', 'dd', 'div', 'dl', 'dt', 'em', 'embed', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'head', 'hr', 'i', 'img', 'li', 'listing', 'menu', 'meta', 'nobr', 'ol', 'p', 'pre', 'ruby', 's', 'small', 'span', 'strong', 'strike', 'sub', 'sup', 'table', 'tt', 'u', 'ul', 'var'])
const INTEGRATION = new Set(['foreignobject', 'desc', 'title', 'mi', 'mo', 'mn', 'ms', 'mtext', 'annotation-xml'])
const tagAttrs = (html, wantTag) => {
  const found = [], stack = []
  const foreignNow = () => { for (let i = stack.length - 1; i >= 0; i--) { if (stack[i] === 'svg' || stack[i] === 'math') return stack[i]; if (INTEGRATION.has(stack[i]) || stack[i] === 'template' || stack[i] === 'select' || stack[i] === 'frameset') return '' } return '' }
  const suppressed = () => { for (let i = stack.length - 1; i >= 0; i--) { if (INTEGRATION.has(stack[i])) return false; if (['svg', 'math', 'template', 'select', 'frameset'].includes(stack[i])) return true } return false }
  const skipRaw = (tag, from) => {
    if (tag !== 'script') { const close = new RegExp(`</${tag}(?=[ \t\n\f\r/>])`, 'gi'); close.lastIndex = from; const m = close.exec(html); return m ? parseTag(m.index, true)?.end ?? html.length : html.length }
    let state = 0
    const token = /<!--|<script(?=[ \t\n\f\r/>])|<\/script(?=[ \t\n\f\r/>])|-->/gi
    token.lastIndex = from
    for (let m = token.exec(html); m; m = token.exec(html)) {
      const text = m[0].toLowerCase()
      if (text === '<!--') { if (state === 0) state = 1 }
      else if (text === '-->') { if (state > 0) state = 0 }
      else if (text === '<script') { if (state === 1) state = 2 }
      else if (state === 2) state = 1
      else return parseTag(m.index, true)?.end ?? html.length
    }
    return html.length
  }
  const parseTag = (lt, closing) => {
    let i = lt + (closing ? 2 : 1)
    const nameMatch = /^[a-zA-Z][^ \t\n\f\r/>]*/.exec(html.slice(i))
    if (!nameMatch) return null
    const tag = nameMatch[0].toLowerCase(), attrs = {}
    i += nameMatch[0].length
    const skipWs = () => { while (i < html.length && ' \t\n\f\r'.includes(html[i])) i++ }
    while (i < html.length) {
      skipWs()
      if (html[i] === '>') return { tag, attrs, selfClosing: false, end: i + 1 }
      if (html[i] === '/') { if (html[i + 1] === '>') return { tag, attrs, selfClosing: true, end: i + 2 }; i++; continue }
      const attrMatch = /^(?:=[^ \t\n\f\r/>=]*|[^ \t\n\f\r/>=]+)/.exec(html.slice(i))
      if (!attrMatch) { i++; continue }
      const attr = attrMatch[0].toLowerCase()
      i += attrMatch[0].length
      skipWs()
      let value = ''
      if (html[i] === '=') {
        i++; skipWs()
        const quote = html[i]
        if (quote === '"' || quote === "'") { const close = html.indexOf(quote, i + 1); if (close < 0) return null; value = html.slice(i + 1, close); i = close + 1 }
        else { const valueMatch = /^[^ \t\n\f\r>]*/.exec(html.slice(i)); value = valueMatch[0]; i += valueMatch[0].length }
      }
      if (!(attr in attrs)) attrs[attr] = decodeEntities(value)
    }
    return null
  }
  let at = 0
  while (at < html.length) {
    const lt = html.indexOf('<', at)
    if (lt < 0) break
    if (html.startsWith('<!--', lt)) {
      const abrupt = html.startsWith('<!-->', lt) ? 5 : html.startsWith('<!--->', lt) ? 6 : 0
      if (abrupt) { at = lt + abrupt; continue }
      const close = /--!?>/.exec(html.slice(lt + 4))
      at = close ? lt + 4 + close.index + close[0].length : html.length
      continue
    }
    const foreign = foreignNow()
    if (foreign && html.startsWith('<![CDATA[', lt)) { const close = html.indexOf(']]>', lt + 9); at = close < 0 ? html.length : close + 3; continue }
    const next = html[lt + 1] ?? ''
    if (/^<!doctype(?=[ \t\n\f\r>])/i.test(html.slice(lt, lt + 16))) {
      let i = lt + 9, quote = '', subset = 0
      for (; i < html.length; i++) { const ch = html[i]; if (quote) { if (ch === quote) quote = '' } else if (ch === '"' || ch === "'") quote = ch; else if (ch === '[') subset++; else if (ch === ']') subset = Math.max(0, subset - 1); else if (ch === '>' && subset === 0) break }
      at = i < html.length ? i + 1 : html.length
      continue
    }
    if (next === '!' || next === '?' || (next === '/' && !/[a-zA-Z]/.test(html[lt + 2] ?? ''))) { const gt = html.indexOf('>', lt); at = gt < 0 ? html.length : gt + 1; continue }
    if (!/[a-zA-Z/]/.test(next)) { at = lt + 1; continue }
    const parsed = parseTag(lt, next === '/')
    if (!parsed) break
    at = parsed.end
    if (next === '/') { const idx = stack.lastIndexOf(parsed.tag); if (idx >= 0 && !stack.slice(idx + 1).includes('template')) stack.length = idx; continue }
    if (foreign && (BREAKOUT.has(parsed.tag) || (parsed.tag === 'font' && ('color' in parsed.attrs || 'face' in parsed.attrs || 'size' in parsed.attrs)))) {
      while (stack.length && (stack[stack.length - 1] === 'svg' || stack[stack.length - 1] === 'math')) stack.pop()
      continue
    }
    if (foreign && INTEGRATION.has(parsed.tag) && !parsed.selfClosing &&
      ((foreign === 'svg' && ['foreignobject', 'desc', 'title'].includes(parsed.tag)) ||
        (foreign === 'math' && (['mi', 'mo', 'mn', 'ms', 'mtext'].includes(parsed.tag) ||
          (parsed.tag === 'annotation-xml' && /^(?:text\/html|application\/xhtml\+xml)$/i.test(parsed.attrs.encoding ?? '')))))) { stack.push(parsed.tag); continue }
    if (parsed.tag === 'plaintext' && !foreign && !stack.includes('select') && !stack.includes('frameset')) break
    if (['input', 'keygen', 'textarea'].includes(parsed.tag) && stack.includes('select') && !stack.slice(stack.lastIndexOf('select') + 1).includes('template')) stack.length = stack.lastIndexOf('select')
    if (RAW_TEXT.has(parsed.tag) && !foreign) { at = skipRaw(parsed.tag, at); continue }
    if (parsed.tag === 'template' || ((parsed.tag === 'svg' || parsed.tag === 'math') && !parsed.selfClosing) || (parsed.tag === 'frameset' && !foreign)) { stack.push(parsed.tag); continue }
    if (['input', 'keygen', 'textarea'].includes(parsed.tag) && stack.includes('select') && !stack.slice(stack.lastIndexOf('select') + 1).includes('template')) stack.length = stack.lastIndexOf('select')
    if (parsed.tag === 'select' && !foreign) { const idx = stack.lastIndexOf('select'); if (idx >= 0) stack.length = idx; else stack.push('select'); continue }
    if (parsed.tag === wantTag && !suppressed()) found.push({ attrs: parsed.attrs, at: lt })
  }
  return found
}
const resolveHref = (pg, href) => {
  const clean = href.replace(/%2f/gi, '/').replace(/%5c/gi, '\\').replace(/[\t\n\r]/g, '').replace(/^[\0-\x20]+|[\0-\x20]+$/g, '').replace(/\\/g, '/').split(/[?#]/)[0]
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(clean) || clean.startsWith('//')) return '\0' + clean
  const parts = clean.startsWith('/') ? [] : pg.split('/').slice(0, -1)
  for (const rawSeg of clean.split('/')) {
    const seg = rawSeg.replace(/%([0-9a-f]{2})/gi, (m, h) => { const c = String.fromCharCode(parseInt(h, 16)); return /[A-Za-z0-9\-._~]/.test(c) ? c : m })
    if (seg === '..') parts.pop()
    else if (seg && seg !== '.') parts.push(seg)
  }
  return parts.join('/') + (/(?:^|\/)(?:\.\.?)?$/.test(clean) && clean ? '/' : '')
}
export const sheetLive = (pg, html, want) => {
  const bases = tagAttrs(html, 'base')
  return tagAttrs(html, 'link').some(({ attrs: a, at }) => {
    const base = bases.find(b => b.at < at && 'href' in b.attrs)?.attrs.href.replace(/[\t\n\r]/g, '').replace(/^[\0-\x20]+|[\0-\x20]+$/g, '')
    const from = base === undefined || base === '' || /^[?#]/.test(base) ? pg : resolveHref(pg, base.endsWith('/') ? base + 'index.html' : base)
    return !from.startsWith('\0') && resolveHref(from, a.href ?? '') === want && /(?:^|[ \t\n\f\r])stylesheet(?:[ \t\n\f\r]|$)/i.test(a.rel ?? '') && !/(?:^|[ \t\n\f\r])alternate(?:[ \t\n\f\r]|$)/i.test(a.rel ?? '') && !('disabled' in a) && !('integrity' in a) && (a.type === undefined || /^[ \t\n\f\r]*(?:text\/css)?[ \t\n\f\r]*$/i.test(a.type)) && (a.media === undefined || /^[ \t\n\f\r]*$/.test(a.media) || a.media.split(',').some(rawQ => { const q = rawQ.replace(/^[ \t\n\f\r]+|[ \t\n\f\r]+$/g, '').toLowerCase(); const t = /^(only|not)?[ \t\n\f\r]*([a-z-]+)$/.exec(q); return t ? (t[1] === 'not' ? t[2] !== 'screen' && t[2] !== 'all' : t[2] === 'all' || t[2] === 'screen') : false }))
  })
}

export const makeReferencesSheet = (decodeRefs, stripHtmlComments, decodePct, sheetName, want, extraVariants = []) => {
  const pattern = new RegExp(sheetName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i')
  return (page, html) => [html, stripHtmlComments(html, s => s), ...extraVariants.map(v => v(html))].some(h => pattern.test(decodeRefs(h).replace(/\\/g, '/').replace(/['"`+$\s{}]/g, ''))) || sheetLive(page, decodePct(html).replace(/\smedia\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '').replace(/\sdisabled(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]*))?(?=[\s/>])/gi, ''), want)
}
const sheetRefVariants = (stripHtmlComments, stripCssComments, stripJsComments, text, js) => [text, stripHtmlComments(text, stripCssComments), stripCssComments(text), ...(js ? [stripJsComments(text)] : []), text.replace(/&#0*10;?|&#x0*a;?/gi, '\n').replace(/\/\/[^\n\r]*/g, ' '), text.replace(/%0[ad]/gi, '\n').replace(/\/\/[^\n\r]*/g, ' ')]
const sheetNamePattern = sheetName => new RegExp(sheetName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i')
export const makeVariantSheetRef = (decodeRefs, stripHtmlComments, stripCssComments, stripJsComments, decodePct, sheetName, want) => {
  const pattern = sheetNamePattern(sheetName)
  return (page, html) => sheetRefVariants(stripHtmlComments, stripCssComments, stripJsComments, html, false).some(h => pattern.test(decodeRefs(h).replace(/\\/g, '/').replace(/['"`+$\s{}]/g, ''))) || sheetLive(page, decodePct(html).replace(/\smedia\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '').replace(/\sdisabled(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]*))?(?=[\s/>])/gi, ''), want)
}
export const makeVariantSheetMention = (decodeRefs, stripHtmlComments, stripCssComments, stripJsComments, sheetName) => {
  const pattern = sheetNamePattern(sheetName)
  return text => sheetRefVariants(stripHtmlComments, stripCssComments, stripJsComments, text, true).some(t => pattern.test(decodeRefs(t).replace(/['"`+$\s{}]/g, '')))
}
export const makeRawReferencesSheet = (decodeRefs, decodePct, sheetName, want) => {
  const pattern = new RegExp(sheetName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i')
  return (page, html) => pattern.test(decodeRefs(html).replace(/\\/g, '/').replace(/['"`+$\s{}]/g, '')) || sheetLive(page, decodePct(html).replace(/\smedia\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '').replace(/\sdisabled(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]*))?(?=[\s/>])/gi, ''), want)
}
