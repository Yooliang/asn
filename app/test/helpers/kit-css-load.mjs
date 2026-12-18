const HTML_WS = /[\t\n\f\r ]/
const trimHtmlWs = value => value.replace(/^[\t\n\f\r ]+|[\t\n\f\r ]+$/g, '')

function tagAttrs(tag, nameLength) {
  const attrs = {}
  let i = nameLength + 1
  while (i < tag.length) {
    while (i < tag.length && (HTML_WS.test(tag[i]) || tag[i] === '/')) i++
    if (i >= tag.length || tag[i] === '>') break
    const nameStart = i
    while (i < tag.length && !HTML_WS.test(tag[i]) && tag[i] !== '=' && tag[i] !== '/' && tag[i] !== '>') i++
    const attrName = tag.slice(nameStart, i).toLowerCase()
    while (i < tag.length && HTML_WS.test(tag[i])) i++
    let value = ''
    if (tag[i] === '=') {
      i++
      while (i < tag.length && HTML_WS.test(tag[i])) i++
      if (tag[i] === '"' || tag[i] === "'") {
        const quote = tag[i]
        const valueStart = ++i
        while (i < tag.length && tag[i] !== quote) i++
        value = tag.slice(valueStart, i)
        i++
      } else {
        const valueStart = i
        while (i < tag.length && !HTML_WS.test(tag[i]) && tag[i] !== '>') i++
        value = tag.slice(valueStart, i)
      }
    }
    if (attrName && !(attrName in attrs)) attrs[attrName] = value
  }
  return attrs
}

function stripInert(html) {
  const noComments = html.replace(/<!--[\s\S]*?(?:--!?>|$)/g, '')
  const open = /<(script|template|noscript|textarea|title|style|xmp|iframe|noembed|noframes|svg|math|plaintext)(?=[\t\n\f\r />])(?:[^>"']|"[^"]*"|'[^']*')*>/gi
  let out = ''
  let at = 0
  let m
  while ((m = open.exec(noComments)) !== null) {
    out += noComments.slice(at, m.index)
    const tagName = m[1].toLowerCase()
    if (tagName === 'plaintext') return out
    if ((tagName === 'svg' || tagName === 'math') && m[0].endsWith('/>')) {
      at = open.lastIndex
      continue
    }
    const nested = tagName === 'template' || tagName === 'svg' || tagName === 'math'
    let depth = 1
    const tag = new RegExp(`<(/?)(${tagName}|script|style|textarea|title|noscript|iframe|xmp|noembed|noframes|svg|math)(?=[\\t\\n\\f\\r />])(?:[^>"']|"[^"]*"|'[^']*')*>`, 'gi')
    tag.lastIndex = open.lastIndex
    let t
    while ((t = tag.exec(noComments)) !== null) {
      const innerTag = t[2].toLowerCase()
      if (innerTag !== tagName && (t[1] === '/' || !nested)) continue
      if (t[1] !== '/' && innerTag !== tagName) {
        const close = new RegExp(`</${innerTag}(?=[\\t\\n\\f\\r />])(?:[^>"']|"[^"]*"|'[^']*')*>`, 'gi')
        close.lastIndex = tag.lastIndex
        const c = close.exec(noComments)
        tag.lastIndex = c ? close.lastIndex : noComments.length
        if (!c) { t = null; break }
        continue
      }
      if (t[1] === '/') depth--
      else if (nested) depth++
      if (depth === 0) break
    }
    at = t ? tag.lastIndex : noComments.length
    open.lastIndex = at
    if (!t) break
  }
  return out + noComments.slice(at)
}

export function loadsKitCss(html) {
  const bare = stripInert(html)
  let baseSeen = false
  for (const tag of bare.matchAll(/<([a-zA-Z][^\t\n\f\r />]*)(?:[^>"']|"[^"]*"|'[^']*')*>/g)) {
    const tagName = tag[1].toLowerCase()
    if (tagName === 'base') {
      if ('href' in tagAttrs(tag[0], tagName.length)) baseSeen = true
      continue
    }
    if (tagName !== 'link' || baseSeen) continue
    const attrs = tagAttrs(tag[0], tagName.length)
    const rel = trimHtmlWs(attrs.rel ?? '').toLowerCase().split(/[\t\n\f\r ]+/)
    if (!rel.includes('stylesheet') || rel.includes('alternate')) continue
    if ('disabled' in attrs || 'integrity' in attrs) continue
    if (attrs.type && trimHtmlWs(attrs.type).toLowerCase() !== 'text/css') continue
    const media = trimHtmlWs(attrs.media ?? '').toLowerCase()
    if (media && !/(^|,)[\t\n\f\r ]*(only[\t\n\f\r ]+)?(all|screen)\b/.test(media) && !/^not[\t\n\f\r ]+(print|speech)\b/.test(media)) continue
    if (/^(?:\.{1,2}\/)*themes\/base\/kit\.css(?:[?#].*)?$/.test(trimHtmlWs(attrs.href ?? ''))) return true
  }
  return false
}
