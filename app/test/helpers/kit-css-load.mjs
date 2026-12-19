const HTML_WS = /[\t\n\f\r ]/
const trimHtmlWs = value => value.replace(/^[\t\n\f\r ]+|[\t\n\f\r ]+$/g, '')
const isWs = ch => ch !== undefined && HTML_WS.test(ch)
const isLetter = ch => ch !== undefined && /[a-zA-Z]/.test(ch)
const RAW_TEXT = new Set(['script', 'style', 'textarea', 'title', 'xmp', 'iframe', 'noembed', 'noframes', 'noscript'])
const CONTAINER = new Set(['template', 'svg', 'math', 'select', 'frameset'])
const MEDIA_OK = new Set(['all', 'screen', 'only all', 'only screen', 'not print', 'not speech'])

function parseTag(html, at) {
  let i = at + 1
  const isEnd = html[i] === '/'
  if (isEnd) i++
  const nameStart = i
  while (i < html.length && !isWs(html[i]) && html[i] !== '/' && html[i] !== '>') i++
  const name = html.slice(nameStart, i).toLowerCase()
  const attrs = {}
  while (i < html.length) {
    while (i < html.length && isWs(html[i])) i++
    if (i >= html.length) break
    if (html[i] === '>') return { name, isEnd, selfClosing: false, attrs, end: i + 1 }
    if (html[i] === '/') {
      if (html[i + 1] === '>') return { name, isEnd, selfClosing: true, attrs, end: i + 2 }
      i++
      continue
    }
    const attrStart = i
    if (html[i] === '=') i++
    while (i < html.length && !isWs(html[i]) && html[i] !== '=' && html[i] !== '/' && html[i] !== '>') i++
    const attrName = html.slice(attrStart, i).toLowerCase()
    while (i < html.length && isWs(html[i])) i++
    let value = ''
    if (html[i] === '=') {
      i++
      while (i < html.length && isWs(html[i])) i++
      if (html[i] === '"' || html[i] === "'") {
        const quote = html[i]
        const valueStart = ++i
        while (i < html.length && html[i] !== quote) i++
        if (i >= html.length) break
        value = html.slice(valueStart, i)
        i++
      } else {
        const valueStart = i
        while (i < html.length && !isWs(html[i]) && html[i] !== '>') i++
        value = html.slice(valueStart, i)
      }
    }
    if (attrName && !(attrName in attrs)) attrs[attrName] = value
  }
  return null
}

function commentEnd(html, at) {
  const re = /--!?>/g
  re.lastIndex = at + 2
  const m = re.exec(html)
  return m ? m.index + m[0].length : html.length
}

function doctypeEnd(html, at) {
  let depth = 0
  let quote = ''
  for (let i = at + 9; i < html.length; i++) {
    const ch = html[i]
    if (quote) {
      if (ch === quote) quote = ''
    } else if (ch === '"' || ch === "'") quote = ch
    else if (ch === '[') depth++
    else if (ch === ']' && depth > 0) depth--
    else if (ch === '>' && depth === 0) return i + 1
  }
  return html.length
}

function scriptEnd(html, at) {
  let state = 0
  const re = /<!--|-->|<\/?script(?=[\t\n\f\r />])/gi
  re.lastIndex = at
  let m
  while ((m = re.exec(html)) !== null) {
    const tok = m[0].toLowerCase()
    if (tok === '<!--') {
      if (state === 0) state = 1
    } else if (tok === '-->') {
      if (state === 1) state = 0
    } else if (tok === '<script') {
      if (state === 1) state = 2
    } else if (state === 2) state = 1
    else {
      const tag = parseTag(html, m.index)
      return tag ? tag.end : html.length
    }
  }
  return html.length
}

function rawTextEnd(html, at, name) {
  if (name === 'script') return scriptEnd(html, at)
  const re = new RegExp(`</${name}(?=[\\t\\n\\f\\r />])`, 'gi')
  re.lastIndex = at
  const m = re.exec(html)
  if (!m) return html.length
  const tag = parseTag(html, m.index)
  return tag ? tag.end : html.length
}

function inForeign(stack) {
  for (let k = stack.length - 1; k >= 0; k--) {
    if (stack[k] === 'svg' || stack[k] === 'math') return true
    if (stack[k] === 'template' || stack[k] === 'select' || stack[k] === 'frameset') return false
  }
  return false
}

function stripInert(html) {
  let out = ''
  let i = 0
  const stack = []
  while (i < html.length) {
    const lt = html.indexOf('<', i)
    if (lt === -1) {
      if (!stack.length) out += html.slice(i)
      break
    }
    if (!stack.length) out += html.slice(i, lt)
    i = lt
    if (html.startsWith('<!--', i)) {
      i = commentEnd(html, i)
      continue
    }
    if (html.startsWith('<![CDATA[', i) && inForeign(stack)) {
      const end = html.indexOf(']]>', i + 9)
      i = end === -1 ? html.length : end + 3
      continue
    }
    if (/^<!doctype(?=[\t\n\f\r >])/i.test(html.slice(i, i + 10))) {
      i = doctypeEnd(html, i)
      continue
    }
    const next = html[i + 1]
    if (next === '!' || next === '?' || (next === '/' && !isLetter(html[i + 2]))) {
      const end = html.indexOf('>', i)
      i = end === -1 ? html.length : end + 1
      continue
    }
    if (!isLetter(next) && !(next === '/' && isLetter(html[i + 2]))) {
      if (!stack.length) out += '<'
      i++
      continue
    }
    const tag = parseTag(html, i)
    if (!tag) break
    i = tag.end
    const top = stack[stack.length - 1]
    if (tag.isEnd) {
      if (top === tag.name) {
        stack.pop()
        if (tag.name === 'frameset' && !stack.length) return out
      }
      continue
    }
    if (top === 'select') {
      if (tag.name === 'select' || tag.name === 'input' || tag.name === 'keygen' || tag.name === 'table') {
        stack.pop()
        continue
      }
      if (tag.name === 'textarea') {
        stack.pop()
        i = rawTextEnd(html, i, 'textarea')
        continue
      }
    }
    if (tag.name === 'plaintext') {
      if (top !== 'select' && top !== 'frameset' && !inForeign(stack)) return out
      continue
    }
    if (RAW_TEXT.has(tag.name)) {
      i = rawTextEnd(html, i, tag.name)
      continue
    }
    if (CONTAINER.has(tag.name)) {
      if ((tag.name === 'svg' || tag.name === 'math') && tag.selfClosing) continue
      stack.push(tag.name)
      continue
    }
    if (!stack.length) out += html.slice(lt, tag.end)
  }
  return out
}

export function loadsKitCss(html) {
  const bare = stripInert(html)
  let baseSeen = false
  let i = 0
  while (i < bare.length) {
    const lt = bare.indexOf('<', i)
    if (lt === -1) break
    i = lt
    if (!isLetter(bare[i + 1])) {
      i++
      continue
    }
    const tag = parseTag(bare, i)
    if (!tag) break
    i = tag.end
    if (tag.name === 'base') {
      if ('href' in tag.attrs) baseSeen = true
      continue
    }
    if (tag.name !== 'link' || baseSeen) continue
    const attrs = tag.attrs
    const rel = trimHtmlWs(attrs.rel ?? '').toLowerCase().split(/[\t\n\f\r ]+/)
    if (!rel.includes('stylesheet') || rel.includes('alternate')) continue
    if ('disabled' in attrs || 'integrity' in attrs) continue
    if (attrs.type && trimHtmlWs(attrs.type).toLowerCase() !== 'text/css') continue
    const media = trimHtmlWs(attrs.media ?? '').toLowerCase()
    if (media && !media.split(',').some(part => MEDIA_OK.has(trimHtmlWs(part.replace(/[\t\n\f\r ]+/g, ' '))))) continue
    if (/^(?:\.{1,2}\/)*themes\/base\/kit\.css(?:[?#].*)?$/.test(trimHtmlWs(attrs.href ?? ''))) return true
  }
  return false
}
