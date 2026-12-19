const HTML_WS = /[\t\n\f\r ]/
const trimHtmlWs = value => value.replace(/^[\t\n\f\r ]+|[\t\n\f\r ]+$/g, '')
const asciiLower = value => value.replace(/[A-Z]/g, ch => String.fromCharCode(ch.charCodeAt(0) + 32))
const isWs = ch => ch !== undefined && HTML_WS.test(ch)
const isLetter = ch => ch !== undefined && /[a-zA-Z]/.test(ch)
const RAW_TEXT = new Set(['script', 'style', 'textarea', 'title', 'xmp', 'iframe', 'noembed', 'noframes', 'noscript'])
const CONTAINER = new Set(['template', 'svg', 'math', 'select', 'frameset'])
const SVG_INTEGRATION = new Set(['foreignobject', 'desc', 'title'])
const MATH_INTEGRATION = new Set(['mi', 'mo', 'mn', 'ms', 'mtext'])
const BREAKOUT = new Set(['b', 'big', 'blockquote', 'body', 'br', 'center', 'code', 'dd', 'div', 'dl', 'dt', 'em', 'embed', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'head', 'hr', 'i', 'img', 'li', 'listing', 'menu', 'meta', 'nobr', 'ol', 'p', 'pre', 'ruby', 's', 'small', 'span', 'strong', 'strike', 'sub', 'sup', 'table', 'tt', 'u', 'ul', 'var'])
const MEDIA_OK = new Set(['all', 'screen', 'only all', 'only screen', 'not print', 'not speech'])
const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'keygen', 'link', 'meta', 'param', 'source', 'track', 'wbr'])
const MATHML_GLYPH = new Set(['mglyph', 'malignmark'])

function parseTag(html, at) {
  let i = at + 1
  const isEnd = html[i] === '/'
  if (isEnd) i++
  const nameStart = i
  while (i < html.length && !isWs(html[i]) && html[i] !== '/' && html[i] !== '>') i++
  const tagName = asciiLower(html.slice(nameStart, i))
  const attrs = {}
  while (i < html.length) {
    while (i < html.length && isWs(html[i])) i++
    if (i >= html.length) break
    if (html[i] === '>') return { tagName, isEnd, selfClosing: false, attrs, end: i + 1 }
    if (html[i] === '/') {
      if (html[i + 1] === '>') return { tagName, isEnd, selfClosing: true, attrs, end: i + 2 }
      i++
      continue
    }
    const attrStart = i
    if (html[i] === '=') i++
    while (i < html.length && !isWs(html[i]) && html[i] !== '=' && html[i] !== '/' && html[i] !== '>') i++
    const attrName = asciiLower(html.slice(attrStart, i))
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
  const re = /<!--|-->|<\/?[sS][cC][rR][iI][pP][tT](?=[\t\n\f\r />])/g
  re.lastIndex = at
  let m
  while ((m = re.exec(html)) !== null) {
    const tok = asciiLower(m[0])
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

function rawTextEnd(html, at, tagName) {
  if (tagName === 'script') return scriptEnd(html, at)
  const pattern = [...tagName].map(ch => `[${ch}${ch.toUpperCase()}]`).join('')
  const re = new RegExp(`</${pattern}(?=[\\t\\n\\f\\r />])`, 'g')
  re.lastIndex = at
  const m = re.exec(html)
  if (!m) return html.length
  const tag = parseTag(html, m.index)
  return tag ? tag.end : html.length
}

function entryName(entry) {
  if (entry.startsWith('html:')) return entry.slice(5)
  if (entry.startsWith('integration:')) return entry.slice(12)
  if (entry.startsWith('foreign-svg:')) return entry.slice(12)
  if (entry.startsWith('foreign-math:')) return entry.slice(13)
  return entry
}

function contextOf(stack) {
  for (let k = stack.length - 1; k >= 0; k--) {
    if (stack[k].startsWith('html:')) continue
    if (stack[k].startsWith('integration:')) return 'integration'
    if (stack[k] === 'svg' || stack[k].startsWith('foreign-svg:')) return 'foreign-svg'
    if (stack[k] === 'math' || stack[k].startsWith('foreign-math:')) return 'foreign-math'
    return 'inert'
  }
  return 'html'
}

function collectTags(html) {
  const tags = []
  const stack = []
  let i = 0
  while (i < html.length) {
    const lt = html.indexOf('<', i)
    if (lt === -1) break
    i = lt
    if (html.startsWith('<!--', i)) {
      i = commentEnd(html, i)
      continue
    }
    const context = contextOf(stack)
    if (html.startsWith('<![CDATA[', i) && (context === 'foreign-svg' || context === 'foreign-math')) {
      const end = html.indexOf(']]>', i + 9)
      i = end === -1 ? html.length : end + 3
      continue
    }
    if (/^<![dD][oO][cC][tT][yY][pP][eE](?=[\t\n\f\r >])/.test(html.slice(i, i + 10))) {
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
      i++
      continue
    }
    const tag = parseTag(html, i)
    if (!tag) break
    i = tag.end
    const templateAt = stack.lastIndexOf('template')
    const selectAt = stack.lastIndexOf('select')
    const framesetAt = stack.lastIndexOf('frameset')
    const modeAt = Math.max(selectAt > templateAt ? selectAt : -1, framesetAt > templateAt ? framesetAt : -1)
    if (tag.isEnd) {
      let matchAt = -1
      for (let k = stack.length - 1; k >= 0; k--) {
        if (entryName(stack[k]) === tag.tagName) {
          matchAt = k
          break
        }
      }
      if (matchAt === -1 || matchAt < templateAt || (matchAt < modeAt && tag.tagName !== 'template')) continue
      const matched = stack[matchAt]
      if (!matched.startsWith('html:') && matched !== 'template' && stack.slice(matchAt + 1).some(entry => entry.startsWith('html:'))) continue
      stack.length = matchAt
      if (matched === 'frameset' && !stack.length) return tags
      continue
    }
    if (modeAt !== -1) {
      if (tag.tagName === 'template') stack.push('template')
      else if (tag.tagName === 'script') i = rawTextEnd(html, i, 'script')
      else if (stack[modeAt] === 'select' && (tag.tagName === 'select' || tag.tagName === 'input' || tag.tagName === 'keygen' || tag.tagName === 'table')) stack.length = modeAt
      else if (stack[modeAt] === 'select' && tag.tagName === 'textarea') {
        stack.length = modeAt
        i = rawTextEnd(html, i, 'textarea')
      } else if (stack[modeAt] === 'frameset' && tag.tagName === 'frameset') stack.push('frameset')
      else if (stack[modeAt] === 'frameset' && tag.tagName === 'noframes') i = rawTextEnd(html, i, 'noframes')
      continue
    }
    const inertAncestor = stack.some(entry => entry === 'template' || entry === 'select' || entry === 'frameset')
    if (context === 'foreign-svg' || context === 'foreign-math') {
      const annotationXml = tag.tagName === 'annotation-xml' && ['text/html', 'application/xhtml+xml'].includes(asciiLower(tag.attrs.encoding ?? ''))
      if (!tag.selfClosing && ((context === 'foreign-svg' && SVG_INTEGRATION.has(tag.tagName)) || (context === 'foreign-math' && (MATH_INTEGRATION.has(tag.tagName) || annotationXml)))) {
        stack.push(`integration:${tag.tagName}`)
        continue
      }
      if (BREAKOUT.has(tag.tagName) || (tag.tagName === 'font' && ('color' in tag.attrs || 'face' in tag.attrs || 'size' in tag.attrs))) {
        while (stack.length && (stack[stack.length - 1] === 'svg' || stack[stack.length - 1] === 'math' || stack[stack.length - 1].startsWith('foreign-'))) stack.pop()
        if (tag.tagName === 'meta' && !stack.length) tags.push(tag)
        else if (tag.tagName === 'meta' && contextOf(stack) === 'integration' && !stack.some(entry => entry === 'template' || entry === 'select' || entry === 'frameset')) tags.push({ ...tag, effectOnly: true })
        else if (contextOf(stack) === 'integration' && !VOID.has(tag.tagName)) stack.push(`html:${tag.tagName}`)
        continue
      }
      if (tag.tagName === 'style' && context === 'foreign-svg' && !inertAncestor) tags.push({ ...tag, effectOnly: true })
      if (!tag.selfClosing) stack.push(tag.tagName === 'svg' || tag.tagName === 'math' ? tag.tagName : `${context}:${tag.tagName}`)
      continue
    }
    if (tag.tagName === 'plaintext') return tags
    if (RAW_TEXT.has(tag.tagName)) {
      if (tag.tagName === 'style' && !inertAncestor && (!stack.length || context === 'integration')) tags.push(stack.length ? { ...tag, effectOnly: true } : tag)
      i = rawTextEnd(html, i, tag.tagName)
      continue
    }
    if (CONTAINER.has(tag.tagName)) {
      if ((tag.tagName === 'svg' || tag.tagName === 'math') && tag.selfClosing) continue
      if (tag.tagName === 'frameset' && stack.length) continue
      stack.push(tag.tagName)
      continue
    }
    const top = stack[stack.length - 1] ?? ''
    if (context === 'integration' && MATHML_GLYPH.has(tag.tagName) && top.startsWith('integration:') && MATH_INTEGRATION.has(entryName(top))) {
      if (!tag.selfClosing) stack.push(`foreign-math:${tag.tagName}`)
      continue
    }
    if (!stack.length) tags.push(tag)
    else if (context === 'integration' && !inertAncestor && (tag.tagName === 'base' || tag.tagName === 'meta' || tag.tagName === 'link')) tags.push({ ...tag, effectOnly: true })
    if (context === 'integration' && !VOID.has(tag.tagName)) stack.push(`html:${tag.tagName}`)
  }
  return tags
}

function relTokens(tag) {
  return asciiLower(trimHtmlWs(tag.attrs.rel ?? '')).split(/[\t\n\f\r ]+/)
}

function typeOk(tag) {
  return !tag.attrs.type || asciiLower(trimHtmlWs(tag.attrs.type)) === 'text/css'
}

function stylesheetTitle(tag) {
  const title = tag.attrs.title ?? ''
  if (!title || !typeOk(tag)) return null
  if (tag.tagName === 'style') return title
  if (tag.tagName !== 'link' || !trimHtmlWs(tag.attrs.href ?? '')) return null
  const rel = relTokens(tag)
  return rel.includes('stylesheet') && !rel.includes('alternate') ? title : null
}

export function loadsKitCss(html) {
  const tags = collectTags(html)
  let preferred = null
  let explicit = null
  for (const tag of tags) {
    if (tag.tagName === 'meta' && asciiLower(tag.attrs['http-equiv'] ?? '') === 'default-style' && 'content' in tag.attrs) explicit = tag.attrs.content
    if (preferred === null) preferred = stylesheetTitle(tag)
  }
  const selected = explicit ?? preferred
  let baseSeen = false
  for (const tag of tags) {
    if (tag.tagName === 'base') {
      if ('href' in tag.attrs) baseSeen = true
      continue
    }
    if (tag.effectOnly || tag.tagName !== 'link' || baseSeen) continue
    const attrs = tag.attrs
    const rel = relTokens(tag)
    if (!rel.includes('stylesheet')) continue
    const title = attrs.title ?? ''
    if (rel.includes('alternate') && !(title && title === explicit)) continue
    if (title && title !== selected) continue
    if ('disabled' in attrs || 'integrity' in attrs) continue
    if (!typeOk(tag)) continue
    const media = asciiLower(trimHtmlWs(attrs.media ?? ''))
    if (media && !media.split(',').some(part => MEDIA_OK.has(trimHtmlWs(part.replace(/[\t\n\f\r ]+/g, ' '))))) continue
    if (/^(?:\.{1,2}\/)*themes\/base\/kit\.css(?:[?#].*)?$/.test(trimHtmlWs(attrs.href ?? ''))) return true
  }
  return false
}
