import { createHash } from 'node:crypto'
import { maskCommentsAndStrings } from './token-spacing-relogin-drawer-scan-2105.mjs'
import { scanFont } from './token-font-scan-2105.mjs'
import { cssEscapeDecode, cssUnescape } from './js-import-guard-2105.mjs'

const NAMED_HTML_REFS = Object.freeze({ AMP: '&', amp: '&', 'AMP;': '&', 'amp;': '&', 'apos;': "'", 'ast;': '*', 'bsol;': '\\', 'colon;': ':', 'comma;': ',', 'commat;': '@', 'DiacriticalGrave;': '`', 'dollar;': '$', 'equals;': '=', 'excl;': '!', 'fjlig;': 'fj', 'grave;': '`', GT: '>', gt: '>', 'GT;': '>', 'gt;': '>', 'Hat;': '^', 'hyphen;': '-', 'lbrace;': '{', 'lbrack;': '[', 'lcub;': '{', 'lowbar;': '_', 'lpar;': '(', 'lsqb;': '[', LT: '<', lt: '<', 'LT;': '<', 'lt;': '<', 'midast;': '*', 'NewLine;': '\n', 'num;': '#', 'percnt;': '%', 'period;': '.', 'plus;': '+', 'quest;': '?', QUOT: '"', quot: '"', 'QUOT;': '"', 'quot;': '"', 'rbrace;': '}', 'rbrack;': ']', 'rcub;': '}', 'rpar;': ')', 'rsqb;': ']', 'semi;': ';', 'sol;': '/', 'Tab;': '\t', 'UnderBar;': '_', 'verbar;': '|', 'vert;': '|', 'VerticalLine;': '|' })
export const decodeHtmlRefs = text => text.replace(new RegExp('&(?:#[xX]([0-9a-fA-F]+);?|#(\\d+);?|(' + Object.keys(NAMED_HTML_REFS).sort((a, b) => b.length - a.length).join('|') + '))', 'g'), (_, hex, dec, named) => named ? NAMED_HTML_REFS[named] : ((n => n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : '\uFFFD')(parseInt(hex ?? dec, hex ? 16 : 10)))).replace(/%([0-9a-fA-F]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16)))
export const decodeCssEscapes = text => text.replace(/\\([0-9a-fA-F]{1,6}(?:\r\n|[ \t\n\r\f])?|[^\n\r\f])/g, (_, esc) => { const n = /^[0-9a-fA-F]/.test(esc) ? parseInt(esc, 16) : 0; return n ? (n <= 0x10FFFF ? String.fromCodePoint(n) : '\uFFFD') : esc })
export const htmlScanText = html => decodeCssEscapes(decodeHtmlRefs(html)
  .replace(/\\u\{([0-9a-fA-F]+)\}|\\u([0-9a-fA-F]{4})|\\x([0-9a-fA-F]{2})/g, (_, a, b, c) => String.fromCodePoint(parseInt(a ?? b ?? c, 16)))
  .replace(/\\([0-7]{2,3})/g, (_, oct) => String.fromCharCode(parseInt(oct, 8))))
export const normalizeJsConcat = text => {
  let out = text.replace(/\\\r?\n/g, '')
  for (let prev = ''; prev !== out;) {
    prev = out
    out = out.replace(/\+\s*\/\/[^\n]*\n\s*/g, '+').replace(/(['"`])\s*\/\/[^\n]*\n\s*\+/g, '$1+')
      .replace(/['"`]\s*(?:\/\*[\s\S]*?\*\/\s*)?\+\s*(?:\/\*[\s\S]*?\*\/\s*)?['"`]/g, '')
      .replace(/['"`]\s*\)\s*\+\s*\(\s*['"`]/g, '')
      .replace(/['"`]\s*\.\s*concat\s*\(\s*['"`]/g, '')
      .replace(/['"`]\s*;\s*(?:[\w$]+|['"`]([^'"`]*)['"`])\s*\+=\s*['"`]/g, (_, content) => content ?? '')
      .replace(/([^\s'"+)\]}])\+\s*['"`]/g, '$1')
      .replace(/\$\{\s*['"`]/g, '').replace(/['"`]\s*\}/g, '')
  }
  return out
}
const percentDecode = text => text.replace(/%([0-9a-fA-F]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16)))
const evalStringExprs = text => {
  let out = text
  for (let prev = ''; prev !== out;) {
    prev = out
    const vars = {}
    for (const m of out.matchAll(/(?:const|let|var)\s+([\w$]+)\s*=\s*(['"`])((?:(?!\2).)*)\2/g)) vars[m[1]] = m[3]
    for (const m of out.matchAll(/(?:const|let|var)\s+\[\s*([\w$\s,]+)\]\s*=\s*\[([^\]]*)\]/g)) {
      const names = m[1].split(',').map(s => s.trim()).filter(Boolean)
      const values = [...m[2].matchAll(/(['"`])((?:(?!\1).)*)\1/g)].map(x => x[2])
      names.forEach((name, i) => { if (values[i] !== undefined) vars[name] = values[i] })
    }
    for (const m of out.matchAll(/(?:const|let|var)\s+\{\s*([\w$\s,:]+)\}\s*=\s*\{([^}]*)\}/g)) {
      const props = {}
      for (const p of m[2].matchAll(/([\w$]+)\s*:\s*(['"`])((?:(?!\2).)*)\2/g)) props[p[1]] = p[3]
      for (const part of m[1].split(',').map(s => s.trim()).filter(Boolean)) {
        const [key, alias] = part.split(':').map(s => s.trim())
        if (props[key] !== undefined) vars[alias ?? key] = props[key]
      }
    }
    for (const m of out.matchAll(/(?:const|let|var)\s+([\w$]+)\s*=\s*\{([^}]*)\}/g)) {
      for (const p of m[2].matchAll(/([\w$]+)\s*:\s*(['"`])((?:(?!\2).)*)\2/g)) {
        out = out.replace(new RegExp('\\b' + m[1].replace(/\$/g, '\\$') + '\\s*(?:\\.\\s*' + p[1] + '\\b|\\[\\s*[\'"`]' + p[1] + '[\'"`]\\s*\\])', 'g'), "'" + p[3] + "'")
      }
    }
    for (const [name, value] of Object.entries(vars)) out = out.replace(new RegExp('\\b' + name.replace(/\$/g, '\\$') + '\\b', 'g'), "'" + value + "'")
    out = out
      .replace(/String\.from(?:CharCode|CodePoint)\(([\w\s,]+)\)/g, (m, args) => { const codes = args.split(',').map(s => parseInt(s.trim())); return codes.every(n => Number.isInteger(n) && n >= 0 && n <= 0x10FFFF) ? "'" + String.fromCodePoint(...codes) + "'" : m })
      .replace(/\batob\(\s*(['"`])([A-Za-z0-9+/=]+)\1\s*\)/g, (_, q, b64) => "'" + Buffer.from(b64, 'base64').toString('utf8') + "'")
      .replace(/\bdecodeURIComponent\(\s*(['"`])((?:(?!\1).)*)\1\s*\)/g, (m, q, s) => { try { return "'" + decodeURIComponent(s) + "'" } catch { return m } })
      .replace(/\[([^\]]*)\]\s*\.\s*join\(\s*(['"`])([^'"`]*)\2\s*\)/g, (m, inner, q, sep) => {
        const parts = [...inner.matchAll(/(['"`])((?:(?!\1).)*)\1/g)].map(x => x[2])
        return parts.length && inner.replace(/(['"`])((?:(?!\1).)*)\1/g, '').replace(/[\s,]/g, '') === '' ? "'" + parts.join(sep) + "'" : m
      })
      .replace(/(?:\[\s*\.\.\.\s*)?(['"`])((?:(?!\1).)*)\1\s*(?:\]\s*)?\.\s*(?:split\(\s*(['"`])\3\s*\)\s*\.\s*)?reverse\(\s*\)\s*\.\s*join\(\s*(['"`])\4\s*\)/g, (_, q, s) => "'" + [...s].reverse().join('') + "'")
      .replace(/(['"`])((?:(?!\1).)*)\1\s*\.\s*replace\(\s*(['"`])((?:(?!\3).)*)\3\s*,\s*(['"`])((?:(?!\5).)*)\5\s*\)/g, (_, q, s, q2, from, q3, to) => "'" + s.replace(from, to) + "'")
      .replace(/(['"`])((?:(?!\1).)*)\1\s*\.\s*replace\(\s*\/((?:\\.|[^/])+)\/([a-z]*)\s*,\s*(['"`])((?:(?!\5).)*)\5\s*\)/g, (m, q, s, src, flags, q2, to) => { try { return "'" + s.replace(new RegExp(src, flags), to) + "'" } catch { return m } })
      .replace(/(['"`])((?:(?!\1).)*)\1\s*\[\s*(\d+)\s*\]/g, (_, q, s, i) => "'" + (s[Number(i)] ?? '') + "'")
      .replace(/(['"`])((?:(?!\1).)*)\1\s*\.\s*(?:slice|substring)\(\s*(-?\d+)\s*(?:,\s*(-?\d+)\s*)?\)/g, (_, q, s, a, b) => "'" + s.slice(Number(a), b === undefined ? undefined : Number(b)) + "'")
      .replace(/(['"`])((?:(?!\1).)*)\1\s*\.\s*(?:charAt|at)\(\s*(-?\d+)\s*\)/g, (_, q, s, i) => "'" + (s.at(Number(i)) ?? '') + "'")
      .replace(/(['"`])((?:(?!\1).)*)\1\s*\.\s*concat\s*\(\s*\.\.\.\s*\[\s*(['"`])((?:(?!\3).)*)\3\s*\]\s*\)/g, (_, q, s, q2, t) => "'" + s + t + "'")
      .replace(/(['"`])((?:(?!\1).)*)\1\s*\.\s*pad(?:End|Start)\(\s*(\d+)\s*,\s*(['"`])((?:(?!\4).)*)\4\s*\)/g, (m, q, s, n, q2, pad) => "'" + (m.includes('padEnd') ? s.padEnd(Number(n), pad) : s.padStart(Number(n), pad)) + "'")
      .replace(/\(\s*\(\s*\)\s*=>\s*(['"`])((?:(?!\1).)*)\1\s*\)\s*\(\s*\)/g, (_, q, s) => "'" + s + "'")
      .replace(/\(\s*function\s*\(\s*\)\s*\{\s*return\s*(['"`])((?:(?!\1).)*)\1\s*;?\s*\}\s*\)\s*\(\s*\)/g, (_, q, s) => "'" + s + "'")
      .replace(/\?\s*(['"`])((?:(?!\1).)*)\1\s*:\s*(['"`])((?:(?!\3).)*)\3\s*\)\s*\+\s*(['"`])((?:(?!\5).)*)\5/g, (_, q, a, q2, b, q3, suf) => "'" + a + suf + "' '" + b + suf + "'")
      .replace(/\?\s*(['"`])((?:(?!\1).)*)\1\s*:\s*(['"`])((?:(?!\3).)*)\3/g, (_, q, a, q2, b) => "'" + a + "' '" + b + "'")
      .replace(/(?<![\w$])\(\s*(['"`][^'"`]*['"`])\s*\)/g, '$1')
    out = normalizeJsConcat(out)
  }
  return out
}
export const referencesSheet = (html, base) => {
  let text = normalizeJsConcat(evalStringExprs(htmlScanText(html)))
  for (let prev = ''; prev !== text;) { prev = text; text = text.replace(/['"`]\s*,\s*['"`]/g, '') }
  return new RegExp(base + "(?:\\.css|['`]\\s*\\+\\s*['`]\\.?css)", 'i')
    .test(text.replace(/[\t\n\r]/g, '').replace(/%([0-9a-fA-F]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16))))
}
export const redefinesToken = html => {
  const text = normalizeJsConcat(evalStringExprs(percentDecode(htmlScanText(html))))
  return /--(?:fs-[1-4]|sp-[1-5])(?:[ \t\n\r\f'"]|\/\*[\s\S]*?\*\/)*:|@property(?:[ \t\n\r\f]|\/\*[\s\S]*?\*\/)+--(?:fs-[1-4]|sp-[1-5])(?![\w\u0080-\uFFFF-])|setProperty['"`\]]*\s*(?:\.\s*(?:bind|call|apply)\b|\(\s*['"`]?--(?:fs-[1-4]|sp-[1-5])['"`\s,])|\(\s*['"`]--(?:fs-[1-4]|sp-[1-5])['"`]\s*,/.test(text)
}
export const pageFontOverride = html => {
  const text = normalizeJsConcat(evalStringExprs(percentDecode(htmlScanText(html))))
  return /<style(?=[\s/>])|font-size\s*(?:\/\*[\s\S]*?\*\/\s*)?[:=]|mathsize\s*=|(?:^|[;"'\s])font\s*:|zoom\s*:|(?:^|[;"'\s])scale\s*:|transform\s*:[^;}]*scale\s*\(|setProperty['"`\]]*\s*(?:\.\s*(?:bind|call|apply)\b|\(\s*['"`]?(?:--(?:fs-[1-4]|sp-[1-5])|font(?:-size)?)['"`\s,])|fontSize['"`\]]*\s*[:=]|cssText['"`\]]*\s*[:=]|Object\.assign\s*\([^)]*style|Reflect\.(?:set|get|apply)\b|toggleAttribute\s*\(|deleteRule\s*\(|replaceWith\s*\(|setAttribute\s*\(\s*['"`](?:style|disabled|href|media)['"`]|\.style\s*=(?!=)|disabled['"`\]]*\s*=\s*(?:true|!0|!!|1(?![\d.]))|\.(?:href|media)\s*=(?!=)|\[\s*['"`](?:href|media|disabled|style)['"`]\s*\]\s*=|adoptedStyleSheets|insertRule|replaceSync|createElement(?:NS)?\s*\([^)]*['"`](?:style|link)['"`]|innerHTML\s*\+?=|document\.write\s*\(|\.remove\s*\(|removeChild\s*\(|java\s*script\s*:|attributeName\s*=\s*['"]?(?:font-size|font)\b/i.test(text)
}
const attrValue = (tag, name) => {
  const m = new RegExp('(?:^|\\s)' + name + '\\s*=\\s*(?:"([^"]*)"|\'([^\']*)\'|([^\\s>]+))', 'i').exec(tag)
  return m ? (m[1] ?? m[2] ?? m[3]) : null
}
export const pageInventory = html => {
  const text = htmlScanText(html)
  const links = [...text.matchAll(/<link(?=[\s/>])[^>]*>/gi)].map(m => attrValue(m[0], 'href'))
  const scriptTags = [...text.matchAll(/<script(?=[\s/>])([^>]*)>([\s\S]*?)<\/script\s*>/gi)]
  const scriptOpens = [...text.matchAll(/<script(?=[\s/>])/gi)].length
  return {
    links,
    scripts: scriptTags.map(m => attrValue(m[0].slice(0, m[0].indexOf('>') + 1), 'src')),
    styles: [...text.matchAll(/<style(?=[\s/>])/gi)].length,
    inlineScripts: scriptTags.filter(m => attrValue(m[0].slice(0, m[0].indexOf('>') + 1), 'src') === null || m[2].trim() !== '').length + (scriptOpens - scriptTags.length),
    events: [...text.matchAll(/[\s/](on[a-z]+)\s*=/gi)].filter(m => m[1].toLowerCase() !== 'only').length,
    styleAttrs: [...text.matchAll(/[\s/]style\s*=/gi)].length,
    metas: [...text.matchAll(/<meta(?=[\s/>])[^>]*>/gi)].map(m => [attrValue(m[0], 'name') ?? attrValue(m[0], 'http-equiv') ?? attrValue(m[0], 'charset'), attrValue(m[0], 'content')]),
    fontTags: [...text.matchAll(/<(font|big|small|sub|sup|h[1-6]|code|pre|tt)(?=[\s/>])/gi)].map(m => m[1].toLowerCase()),
    attrsDigest: createHash('sha256').update(JSON.stringify([...text.matchAll(/[\s/](:?class|:?id)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi)].map(m => [m[1].toLowerCase(), m[2] ?? m[3] ?? m[4]]))).digest('hex'),
  }
}
export const ruleBindings = css => {
  const out = [], stack = []
  let buf = '', quote = '', comment = false
  const norm = s => {
    let out = '', quote = ''
    for (let i = 0; i < s.length; i++) {
      const ch = s[i]
      if (quote) { out += ch; if (ch === '\\') out += s[++i] ?? ''; else if (ch === quote) quote = ''; continue }
      if (ch === '"' || ch === "'") { quote = ch; out += ch; continue }
      if (/\s/.test(ch)) { if (out && !out.endsWith(' ')) out += ' '; continue }
      out += ch
    }
    return out.trim()
  }
  for (let i = 0; i < css.length; i++) {
    const ch = css[i], next = css[i + 1] ?? ''
    if (comment) { if (ch === '*' && next === '/') { comment = false; i++ } continue }
    if (quote) { buf += ch; if (ch === '\\') { buf += next; i++ } else if (ch === quote) quote = ''; continue }
    if (ch === '/' && next === '*') { comment = true; i++; continue }
    if (ch === '"' || ch === "'") { quote = ch; buf += ch; continue }
    if (ch === '{') { stack.push({ prelude: norm(buf), decls: '' }); buf = ''; continue }
    if (ch === '}') { const frame = stack.pop(); if (frame) out.push([...stack.map(f => f.prelude), frame.prelude].join(' > ') + '{' + norm(frame.decls + buf) + '}'); buf = ''; continue }
    if (ch === ';') {
      if (norm(buf).startsWith('@')) out.push([...stack.map(f => f.prelude), norm(buf)].join(' > '))
      else if (stack.length) stack[stack.length - 1].decls += buf + ';'
      buf = ''; continue
    }
    buf += ch
  }
  return out
}
export const ruleBindingsDigest = css => createHash('sha256').update(JSON.stringify(ruleBindings(css))).digest('hex')
export const kitScopeDefs = css => {
  const bare = maskCommentsAndStrings(css)
  const scopes = {}
  let depth = 0, start = 0, selector = ''
  for (let i = 0; i < bare.length; i++) {
    if (bare[i] === '{') { if (depth === 0) { selector = bare.slice(start, i).trim(); start = i + 1 } depth++ }
    else if (bare[i] === '}') { depth--; if (depth === 0) { scopes[selector] = (scopes[selector] ?? '') + bare.slice(start, i); start = i + 1 } }
  }
  const pick = (body, re) => Object.fromEntries([...(body ?? '').matchAll(re)].map(m => [m[1], m[2].trim()]))
  return { root: pick(scopes[':root'], /(?:^|;)[ \t\n\r\f]*(--fs-[1-4])[ \t\n\r\f]*:([^;}]+)/g), mBody: pick(scopes['.m-body'], /(?:^|;)[ \t\n\r\f]*(--fs-[1-4])[ \t\n\r\f]*:([^;}]+)/g), spRoot: pick(scopes[':root'], /(?:^|;)[ \t\n\r\f]*(--sp-[1-5])[ \t\n\r\f]*:([^;}]+)/g) }
}
export const fontVarRefs = css => scanFont(css).font.flatMap(d => {
  const value = cssUnescape(d.value)
  return [...value.matchAll(/(?<![^ \t\n\r\f(:,*)/])[Vv][Aa][Rr]\([ \t\n\r\f]*(--[\w\u0080-\uFFFF-]+)/g)].map(m => m[1])
})
export const spacingVarRefs = css => scanFont(css).spacing.flatMap(d => {
  const value = cssUnescape(d.value)
  return [...value.matchAll(/(?<![^ \t\n\r\f(:,*)/])[Vv][Aa][Rr]\([ \t\n\r\f]*(--[\w\u0080-\uFFFF-]+)/g)].map(m => m[1])
})
export const makeInUiScan = vendorFiles => f => !(f.startsWith('vendor/') && vendorFiles.includes(f.slice(7)))
export const fontValueOk = d => {
  const v = d.value.trim().replace(/\s+/g, ' ')
  if (/^inherit$/i.test(v)) return true
  if (/^(?:10px|11px|12px|13px|14px|16px|\.92em)$/.test(v)) return true
  return /^[Vv][Aa][Rr]\([ \t]*--fs-[1-4][ \t]*(?:,[ \t]*(?:(?:11|12|14|16|18)px|[Vv][Aa][Rr]\([ \t]*--fs-[1-4][ \t]*(?:,[ \t]*(?:11|12|14|16|18)px[ \t]*)?\))[ \t]*)?\)$/.test(v)
}
export const cssUnescaped = css => cssEscapeDecode(maskCommentsAndStrings(css))
export const inUiScan = f => !f.startsWith('vendor/')
export const fontInjects = text => /setProperty\(\s*['"`](?:--(?:fs|sp)-[1-5]|font-size)['"`]|registerProperty\(\s*\{[^}]*name\s*:\s*['"`]--(?:fs|sp)-[1-5]['"`]|\.style\.fontSize\s*=|insertRule\([^;]*(?:--(?:fs|sp)-[1-5]\s*:|font-size\s*:)|cssText\s*=[^;]*(?:--(?:fs|sp)-[1-5]\s*:|font-size\s*:)/i.test(cssUnescape(decodeHtmlRefs(text.replace(/['"`]\s*\+\s*['"`]/g, ''))))
export const aliasDefs = (css, name) => [...cssUnescape(maskCommentsAndStrings(css)).matchAll(new RegExp('(?:^|[;{}])[ \\t\\n\\r\\f]*(' + name + '(?![\\w-]))[ \\t\\n\\r\\f]*:([^;}]+)', 'g'))].map(m => m[2].trim())
export const aliasProperty = css => /@property(?:[ \t\n\r\f]|\/\*[\s\S]*?\*\/)+--asn-fs(?:-s)?(?![\w-])/i.test(cssUnescape(maskCommentsAndStrings(css)))
