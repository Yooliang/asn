import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadsKitCss } from '../helpers/kit-css-load.mjs'
import { RADIUS_TOKENS, radiusDefinitions, radiusRootDefinitions, scanRadius } from '../helpers/token-radius-scan-2105.mjs'
import { boundNames, lexJs } from '../helpers/js-import-guard-2105.mjs'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '../..')
const read = rel => fs.readFileSync(path.join(root, rel), 'utf8')

const SCANNER_IMPORT = "import { RADIUS_TOKENS, radiusDefinitions, radiusRootDefinitions, scanRadius } from '../helpers/token-radius-scan-2105.mjs'"
const KIT_IMPORT = "import { loadsKitCss } from '../helpers/kit-css-load.mjs'"
const GUARD_IMPORT = "import { boundNames, lexJs } from '../helpers/js-import-guard-2105.mjs'"
const EXACT_IMPORTS = [SCANNER_IMPORT, KIT_IMPORT, GUARD_IMPORT]
const BANNED_NAMES = ['RADIUS_TOKENS', 'radiusDefinitions', 'radiusRootDefinitions', 'scanRadius', 'loadsKitCss', 'boundNames', 'lexJs', 'scan', 'radiusDecls', 'maskCommentsAndStrings', 'customProps', 'hardcodedPx', 'pxByProp', 'propertyInitialValues', 'cssTrim', 'EXACT', 'RADIUS_NAME', 'RADIUS_VAR']
const importViolations = source => {
  const { masked, tokens } = lexJs(source)
  const maskedLines = masked.split(/\r\n|[\n\r\u2028\u2029]/), sourceLines = source.split(/\r\n|[\n\r\u2028\u2029]/)
  const skeleton = line => line.replace(/'[^']*'/, m => "'" + ' '.repeat(m.length - 2) + "'")
  const exactLines = new Set()
  maskedLines.forEach((line, idx) => { if (EXACT_IMPORTS.some(exact => skeleton(exact) === line && sourceLines[idx] === exact)) exactLines.add(idx) })
  const violations = EXACT_IMPORTS.filter(exact => !maskedLines.some((line, idx) => skeleton(exact) === line && sourceLines[idx] === exact)).map(exact => 'missing exact import: ' + exact)
  const bound = boundNames(tokens.filter(token => !exactLines.has(token.line)))
  for (const name of BANNED_NAMES) if (bound.has(name)) violations.push('local redefinition: ' + name)
  return violations
}
const asciiTrim = text => text.replace(/^[ \t\n\r\f]+|[ \t\n\r\f]+$/g, '')
const asciiLower = text => text.replace(/[A-Z]/g, ch => ch.toLowerCase())
const NAMED_ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", colon: ':', sol: '/', bsol: '\\', period: '.', num: '#', quest: '?', equals: '=', semi: ';', comma: ',', lpar: '(', rpar: ')', Tab: '\t', NewLine: '\n', nbsp: '\u00a0', hyphen: '-', lowbar: '_', plus: '+', percnt: '%', commat: '@', lsqb: '[', rsqb: ']', lcub: '{', rcub: '}', verbar: '|', Hat: '^', grave: '`', tilde: '~', excl: '!', dollar: '$', ast: '*', fjlig: 'fj' }
const decodeEntities = text => text.replace(/&#(\d+);?|&#[xX]([0-9a-fA-F]+);?|&([a-zA-Z]+);/g, (whole, digits, hex, entityLabel) => digits !== undefined || hex !== undefined ? ((cp => cp === 0 || cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff) ? '\ufffd' : String.fromCodePoint(cp))(digits !== undefined ? Number(digits) : parseInt(hex, 16))) : NAMED_ENTITIES[entityLabel] ?? whole)
function stylesheetLinks(html) {
  const rawText = new Set(['script', 'style', 'textarea', 'title', 'xmp', 'iframe', 'noembed', 'noframes', 'noscript'])
  const links = []
  let baseHref
  let baseSeen = false
  const tagEnd = from => {
    let i = from + 1
    if (html[i] === '/') i++
    while (i < html.length && !/[ \t\n\r\f/>]/.test(html[i])) i++
    while (i < html.length) {
      while (i < html.length && /[ \t\n\r\f]/.test(html[i])) i++
      if (html[i] === '>') return i
      if (html.startsWith('/>', i)) return i + 1
      if (html[i] === '/') { i++; continue }
      if (i >= html.length) break
      while (i < html.length && !/[ \t\n\r\f/>=]/.test(html[i])) i++
      while (i < html.length && /[ \t\n\r\f]/.test(html[i])) i++
      if (html[i] === '=') {
        i++
        while (i < html.length && /[ \t\n\r\f]/.test(html[i])) i++
        if (html[i] === '"' || html[i] === "'") { const close = html.indexOf(html[i], i + 1); if (close < 0) return -1; i = close + 1 }
        else while (i < html.length && !/[ \t\n\r\f>]/.test(html[i])) i++
      }
    }
    return -1
  }
  const commentEnd = lt => {
    if (html.startsWith('<!-->', lt)) return lt + 5
    if (html.startsWith('<!--->', lt)) return lt + 6
    const end = /--!?>/.exec(html.slice(lt + 4))
    return end ? lt + 4 + end.index + end[0].length : html.length
  }
  const skipRaw = (tagName, from) => {
    if (tagName === 'script') {
      const token = /<!--|<script(?=[ \t\n\r\f/>])|<\/script(?=[ \t\n\r\f/>])|-->/gi
      token.lastIndex = from
      let state = 'data'
      let found
      while ((found = token.exec(html)) !== null) {
        const text = asciiLower(found[0])
        if (state === 'data' && text === '<!--') state = 'escaped'
        else if (state === 'escaped' && text === '<script') state = 'double'
        else if (state === 'escaped' && text === '-->') state = 'data'
        else if (text === '</script') {
          if (state === 'double') state = 'escaped'
          else { const end = tagEnd(found.index); return end < 0 ? html.length : end + 1 }
        }
      }
      return html.length
    }
    const close = new RegExp(`</${tagName}(?=[ \t\n\r\f/>])`, 'gi')
    close.lastIndex = from
    const found = close.exec(html)
    if (!found) return html.length
    const end = tagEnd(found.index)
    return end < 0 ? html.length : end + 1
  }
  const SELF_CLOSING = Symbol('selfClosing')
  const parseAttrs = (text, tagName) => {
    const attrs = {}
    let i = 1 + tagName.length
    while (i < text.length) {
      while (i < text.length && /[ \t\n\r\f]/.test(text[i])) i++
      if (text.startsWith('/>', i)) { attrs[SELF_CLOSING] = true; break }
      if (text[i] === '/') { i++; continue }
      if (i >= text.length || text[i] === '>') break
      const start = i
      if (text[i] === '=') i++
      while (i < text.length && !/[ \t\n\r\f/>=]/.test(text[i])) i++
      const attrName = asciiLower(text.slice(start, i))
      if (!attrName) { i++; continue }
      while (i < text.length && /[ \t\n\r\f]/.test(text[i])) i++
      let value = ''
      if (text[i] === '=') {
        i++
        while (i < text.length && /[ \t\n\r\f]/.test(text[i])) i++
        if (text[i] === '"' || text[i] === "'") {
          const close = text.indexOf(text[i], i + 1)
          value = close < 0 ? text.slice(i + 1) : text.slice(i + 1, close)
          i = close < 0 ? text.length : close + 1
        } else {
          const valueStart = i
          while (i < text.length && !/[ \t\n\r\f>]/.test(text[i])) i++
          value = text.slice(valueStart, i)
        }
      }
      if (!(attrName in attrs)) attrs[attrName] = decodeEntities(value)
    }
    return attrs
  }
  const isSelfClosing = (text, tagName) => parseAttrs(text, tagName)[SELF_CLOSING] === true
  const handleBase = attrs => { if (!baseSeen && 'href' in attrs) { baseSeen = true; baseHref = attrs.href } }
  let preferredTitle
  const handleLink = attrs => {
    const relTokens = asciiTrim(asciiLower(attrs.rel ?? '')).split(/[ \t\n\r\f]+/).filter(Boolean)
    if (!relTokens.includes('stylesheet') || relTokens.includes('alternate')) return
    if ('disabled' in attrs || !('href' in attrs)) return
    if (attrs.type && asciiLower(asciiTrim(attrs.type)) !== 'text/css') return
    if (attrs.title) { if (preferredTitle === undefined) preferredTitle = attrs.title; else if (attrs.title !== preferredTitle) return }
    const media = asciiTrim(asciiLower(attrs.media ?? ''))
    if (media && !media.split(',').some(query => /^(?:only[ \t\n\r\f]+)?(?:all|screen)$/.test(asciiTrim(query)))) return
    links.push({ href: attrs.href, base: baseSeen ? baseHref : undefined })
  }
  const skipNested = (tagName, from) => {
    const svgIntegration = new Set(['foreignobject', 'desc', 'title'])
    const mathIntegration = new Set(['annotation-xml', 'mi', 'mo', 'mn', 'ms', 'mtext'])
    let depth = 1, at = from
    const frames = []
    const mode = () => frames.length ? frames[frames.length - 1].mode : tagName === 'svg' || tagName === 'math' ? 'foreign-' + tagName : 'inert'
    while (at < html.length && depth > 0) {
      const lt = html.indexOf('<', at)
      if (lt < 0) return html.length
      if (html.startsWith('<!--', lt)) { at = commentEnd(lt); continue }
      if (html.startsWith('<![CDATA[', lt) && mode().startsWith('foreign')) {
        const end = html.indexOf(']]>', lt + 9)
        at = end < 0 ? html.length : end + 3
        continue
      }
      if (html.startsWith('<?', lt) || html.startsWith('<!', lt) || (html.startsWith('</', lt) && !/[a-zA-Z]/.test(html[lt + 2] ?? ''))) {
        const end = html.indexOf('>', lt)
        at = end < 0 ? html.length : end + 1
        continue
      }
      const tag = /^<(\/?)([a-zA-Z][^ \t\n\r\f/>]*)/.exec(html.slice(lt))
      if (!tag) { at = lt + 1; continue }
      const end = tagEnd(lt)
      if (end < 0) return html.length
      const innerTag = asciiLower(tag[2])
      const text = html.slice(lt, end + 1)
      const selfClosing = isSelfClosing(text, innerTag)
      at = end + 1
      if (tag[1]) {
        const frameAt = frames.map(frame => frame.tag).lastIndexOf(innerTag)
        if (frameAt >= 0) frames.length = frameAt
        else if (innerTag === tagName) depth--
        continue
      }
      const current = mode()
      if (current === 'inert' && frames.length && frames[frames.length - 1].tag === 'select' && (innerTag === 'input' || innerTag === 'textarea' || innerTag === 'keygen' || innerTag === 'select')) { frames.pop(); if (innerTag === 'textarea') at = skipRaw(innerTag, at); continue }
      if (current === 'inert' && !frames.length && tagName === 'select' && (innerTag === 'input' || innerTag === 'textarea' || innerTag === 'keygen' || innerTag === 'select')) return innerTag === 'textarea' ? skipRaw(innerTag, at) : at
      if (innerTag === 'plaintext' && !current.startsWith('foreign') && !(current === 'inert' && (tagName === 'select' || frames[frames.length - 1]?.tag === 'select'))) return html.length
      if (current === 'html' && innerTag === 'base') { handleBase(parseAttrs(text, innerTag)); continue }
      if (current === 'html' && innerTag === 'link') { handleLink(parseAttrs(text, innerTag)); continue }
      const integrationSet = current === 'foreign-svg' ? svgIntegration : current === 'foreign-math' ? mathIntegration : null
      if (integrationSet && integrationSet.has(innerTag) && !selfClosing && (innerTag !== 'annotation-xml' || ['text/html', 'application/xhtml+xml'].includes(asciiLower(parseAttrs(text, innerTag).encoding ?? '')))) { frames.push({ tag: innerTag, mode: 'html' }); continue }
      if (current === 'html' && innerTag === 'style' && parseAttrs(text, innerTag).title && preferredTitle === undefined) preferredTitle = parseAttrs(text, innerTag).title
      if (rawText.has(innerTag) && !(integrationSet && integrationSet.has(innerTag)) && !(selfClosing && current.startsWith('foreign'))) { at = skipRaw(innerTag, at); continue }
      if ((innerTag === 'svg' || innerTag === 'math') && !selfClosing) {
        if (current === 'inert') frames.push({ tag: innerTag, mode: 'inert' })
        else if (frames.length || innerTag !== tagName) frames.push({ tag: innerTag, mode: 'foreign-' + innerTag })
        else depth++
        continue
      }
      if ((innerTag === 'template' || innerTag === 'select' || innerTag === 'frameset') && current !== 'foreign-svg' && current !== 'foreign-math') { frames.push({ tag: innerTag, mode: 'inert' }); continue }
      if (innerTag === tagName && !selfClosing) depth++
    }
    return at
  }
  let at = 0
  let framesetSeen = false
  let bodyContent = false
  while (at < html.length) {
    const lt = html.indexOf('<', at)
    if (lt < 0) break
    if (html.startsWith('<!--', lt)) { at = commentEnd(lt); continue }
    const tag = /^<(\/?)([a-zA-Z][^ \t\n\r\f/>]*)/.exec(html.slice(lt))
    if (!tag) {
      if (html.startsWith('<?', lt) || html.startsWith('<!', lt) || html.startsWith('</', lt)) {
        const end = html.indexOf('>', lt)
        at = end < 0 ? html.length : end + 1
      } else at = lt + 1
      continue
    }
    const end = tagEnd(lt)
    if (end < 0) break
    const tagName = asciiLower(tag[2])
    const text = html.slice(lt, end + 1)
    at = end + 1
    if (tag[1]) continue
    if (tagName === 'plaintext') break
    if (tagName === 'style' && parseAttrs(text, tagName).title && preferredTitle === undefined) preferredTitle = parseAttrs(text, tagName).title
    if (rawText.has(tagName)) { at = skipRaw(tagName, at); continue }
    if (tagName === 'frameset' && !bodyContent && !framesetSeen) { framesetSeen = true; at = skipNested(tagName, at); continue }
    if (!['html', 'head', 'body', 'link', 'base', 'meta', 'title', 'noscript', 'template', 'frameset'].includes(tagName)) bodyContent = true
    if (framesetSeen && (tagName === 'link' || tagName === 'base')) continue
    if (tagName === 'template' || tagName === 'select' || ((tagName === 'svg' || tagName === 'math') && !isSelfClosing(text, tagName))) { at = skipNested(tagName, at); continue }
    if (tagName === 'base') { handleBase(parseAttrs(text, tagName)); continue }
    if (tagName !== 'link') continue
    handleLink(parseAttrs(text, tagName))
  }
  return links
}

const resolvedStylesheets = (page, html) => {
  const pagePath = `ui/pages/${page}`
  const dir = path.posix.dirname(pagePath)
  const external = text => /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(text) || text.startsWith('//')
  return stylesheetLinks(html).map(({ href, base }) => {
    const target = href.replace(/[\t\n\r]/g, '').replace(/^[\x00-\x20]+|[\x00-\x20]+$/g, '').split(/[?#]/)[0].replace(/\\/g, '/').replace(/%2e/gi, '.')
    if (external(target)) return target
    let baseDir = dir
    let baseFile = pagePath
    if (base !== undefined) {
      const cleanBase = base.replace(/[\t\n\r]/g, '').replace(/^[\x00-\x20]+|[\x00-\x20]+$/g, '')
      if (cleanBase && !/^[?#]/.test(cleanBase)) {
        const basePath = cleanBase.split(/[?#]/)[0].replace(/\\/g, '/').replace(/%2e/gi, '.')
        if (external(basePath)) return target ? basePath.replace(/\/?$/, '/') + target.replace(/^\//, '') : basePath
        const resolvedBase = basePath.startsWith('/') ? path.posix.normalize(basePath) : path.posix.normalize(path.posix.join(dir, basePath))
        const lastSegment = basePath.split('/').pop()
        if (basePath.endsWith('/') || lastSegment === '.' || lastSegment === '..') {
          baseDir = resolvedBase.replace(/\/+$/, '')
          baseFile = baseDir + '/'
        } else {
          baseFile = resolvedBase
          baseDir = path.posix.dirname(resolvedBase)
        }
      }
    }
    if (!target) return baseFile
    if (target.startsWith('/')) return path.posix.normalize(target)
    const resolved = path.posix.normalize(path.posix.join(baseDir, target))
    const lastSegment = target.split('/').pop()
    return target.endsWith('/') || lastSegment === '.' || lastSegment === '..' ? resolved.replace(/\/+$/, '') + '/' : resolved
  })
}

test('#2105 token 前提：kit.css 的 :root 恰定義 --radius-1 為 4px，全樹其他 CSS 不重定義', () => {
  const kit = read('ui/themes/base/kit.css')
  assert.deepEqual(radiusDefinitions(kit).map(d => d.value), ['4px'], '--radius-1 應在 kit.css 恰定義一次且為 4px')
  assert.deepEqual(radiusRootDefinitions(kit), ['4px'], '--radius-1 要真的寫在 :root 區塊的頂層宣告裡，註釋／字串／巢狀規則／別的變數值裡的假文字不算，選擇器對調不算')
  const cssFiles = fs.readdirSync(path.join(root, 'ui'), { recursive: true })
    .map(f => String(f).split(path.sep).join('/'))
    .filter(f => f.endsWith('.css') && f !== 'themes/base/kit.css')
  assert.ok(cssFiles.length >= 10, `只掃到 ${cssFiles.length} 支其他 CSS，守門可能是空的`)
  for (const f of cssFiles) {
    assert.deepEqual(radiusDefinitions(read(`ui/${f}`)), [], `ui/${f} 不應重定義 --radius-1`)
  }
  assert.deepEqual(radiusDefinitions(':root{--radius-1:9px;--radius-1:10px}').map(d => d.value), ['9px', '10px'])
  assert.deepEqual(radiusDefinitions('/* --radius-1:9px */ .a{border-radius:var(--radius-1)}'), [])
  assert.deepEqual(radiusDefinitions('@property --radius-1{syntax:"<length>";inherits:false;initial-value:9px}'), [{ token: '--radius-1', value: '9px' }])
  assert.deepEqual(radiusDefinitions('/* @property --radius-1{initial-value:9px} */ .a{border-radius:var(--radius-1)}'), [])
  assert.deepEqual(radiusDefinitions('.a{content:";--radius-1:9px"}'), [])
  assert.deepEqual(radiusDefinitions(':root{--radius\\-1:9px}'), [{ token: '--radius-1', value: '9px' }])
  assert.deepEqual(radiusDefinitions('@property --radius\\-1{initial\\-value:9px}'), [{ token: '--radius-1', value: '9px' }])
  assert.deepEqual(radiusDefinitions('@property --radius-1{syntax:"*";inherits:false}'), [{ token: '--radius-1', value: '(no initial-value)' }], '無 initial-value 的 @property 註冊會廢掉繼承，也要算重定義')
  assert.deepEqual(radiusRootDefinitions(':root{--radius-1:4px}'), ['4px'])
  assert.deepEqual(radiusRootDefinitions(':root{/* --radius-1:4px; */} .foo{--radius-1:4px}'), [])
  assert.deepEqual(radiusRootDefinitions(':root{&:hover{--radius-1:4px;}}'), [])
  assert.deepEqual(radiusRootDefinitions(':root{content:"--radius-1:4px;"} .foo{--radius-1:4px}'), [])
  assert.deepEqual(radiusRootDefinitions(':root{--x:--radius-1:4px;} .foo{--radius-1:4px}'), [])
  assert.deepEqual(radiusRootDefinitions('.foo{--radius-1:4px}'), [])
  assert.deepEqual(radiusDefinitions('@media print{@property --radius-1{syntax:"*";inherits:false}}'), [{ token: '--radius-1', value: '(no initial-value)' }], '條件區塊裡無 initial-value 的 @property 註冊也要算重定義')
  assert.deepEqual(radiusDefinitions('@property --radius-1{syntax:"*";inherits:false;--x:{initial-value:9px}}'), [{ token: '--radius-1', value: '(no initial-value)' }], '巢狀假 initial-value 不算真的 initial-value')
  for (const fakeRoot of ['@media print{:root{--radius-1:4px}}', '@supports (display:block){:root{--radius-1:4px}}', '.a{:root{--radius-1:4px}}', '.x :root{--radius-1:4px}', ':root[data-skin]{--radius-1:4px}', ':root,.x{--radius-1:4px}']) assert.deepEqual(radiusRootDefinitions(fakeRoot), [], fakeRoot)
  assert.deepEqual(radiusRootDefinitions('@media print{.a{color:red}}:root{--radius-1:4px}'), ['4px'], '條件區塊之後的頂層 :root 照算')
  assert.deepEqual(radiusRootDefinitions(':ROOT{--radius-1:4px}'), ['4px'])
  assert.deepEqual(radiusRootDefinitions(':\\72oot{--radius-1:4px}'), ['4px'])
  assert.deepEqual(radiusRootDefinitions('.a; :root{--radius-1:4px}'), [], '垃圾前綴加分號的無效 selector 不算頂層 :root')
  assert.deepEqual(radiusRootDefinitions('garbage } :root{--radius-1:4px}'), [], '游離 } 後的 :root 不算頂層定義')
  assert.deepEqual(radiusRootDefinitions(';:root{--radius-1:4px}'), [])
  assert.deepEqual(radiusRootDefinitions('@import "x.css";:root{--radius-1:4px}'), ['4px'], 'at-rule 陳述之後的頂層 :root 照算')
  assert.deepEqual(radiusRootDefinitions('.a{color:red}:root{--radius-1:4px}'), ['4px'])
  for (const realRoot of ['\ufeff:root{--radius-1:4px}', '<!-- :root{--radius-1:4px} -->', '@import url(data:text/css;base64,xxx);:root{--radius-1:4px}', ':root{.a{color:red}--radius-1:4px}']) assert.deepEqual(radiusRootDefinitions(realRoot), ['4px'], realRoot)
})

test('#2105 line 圓角：宣告數恰釘 41 條、等值寫死 4px 歸零、token 用處恰 2、剩餘寫死 px 恰為實測 26 處，非 px 宣告新增或換值也要更新守門', () => {
  const found = scanRadius(read('ui/themes/line/line.css'))
  assert.equal(found.decls.length, 41, `line.css 圓角宣告應恰為實測 41 條，掃到 ${found.decls.length} 條，新增宣告（非 px、邏輯角、廠商前綴都算）要在同一張 PR 更新這支守門`)
  assert.deepEqual(found.decls.map(d => `${d.prop}:${d.value}`), [
    'border-radius:7px', 'border-radius:7px', 'border-radius:999px', 'border-radius:50%', 'border-radius:999px',
    'border-radius:14px', 'border-radius:50%', 'border-radius:999px', 'border-radius:0', 'border-radius:0',
    'border-radius:20px', 'border-radius:50%', 'border-radius:50%', 'border-radius:14px', 'border-radius:8px',
    'border-radius:50%', 'border-radius:14px', 'border-radius:14px', 'border-radius:14px', 'border-radius:17px',
    'border-top-left-radius:var(--radius-1)', 'border-top-right-radius:var(--radius-1)', 'border-radius:999px',
    'border-radius:10px', 'border-radius:999px', 'border-radius:12px', 'border-radius:0 3px 3px 0',
    'border-radius:0 0 3px 3px', 'border-radius:999px', 'border-top-left-radius:17px', 'border-top-right-radius:17px',
    'border-radius:50%', 'border-radius:0', 'border-radius:0', 'border-radius:50%', 'border-radius:50%',
    'border-radius:999px', 'border-radius:0', 'border-radius:8px', 'border-radius:0', 'border-radius:50%',
  ], 'line.css 圓角宣告值應恰為實測清單，換成 rem／%／關鍵字等非 px 寫法或新增都要在同一張 PR 更新這支守門，等值的新增要改 var(--radius-1)')
  assert.deepEqual(found.exact, [], 'border-radius 與四角長寫裡的 4px 要改 var(--radius-1)')
  assert.equal(found.tokenUses, 2, `圓角 token 應恰剩這片遷移的 2 處，掃到 ${found.tokenUses} 處`)
  assert.deepEqual(found.px.map(d => d.px), [
    '7px', '7px', '999px', '999px', '14px', '999px', '20px', '14px', '8px', '14px', '14px', '14px', '17px',
    '999px', '10px', '999px', '12px', '3px', '3px', '3px', '3px', '999px', '17px', '17px', '999px', '8px',
  ], 'line.css 圓角寫死 px 應恰為實測 26 處（遷移前 28 處），換值、換成非 px 單位或新增都要在同一張 PR 更新這支守門')
  assert.deepEqual(found.px.filter(d => d.via), [], 'line.css 圓角不准經自訂變數間接寫死 px')
})

test('#2105 圓角掃描規則：只看 border-radius 與四角長寫（含邏輯角與廠商前綴歷史屬性名這類額外屬性名），只有真 var(--radius-1) 的備援值不算寫死，其他 var() 備援與 calc() 裡的照算，屬性與 px 大小寫、小數與科學記號寫法正規化後比對，自訂變數間接寫死追定義、假 var（含標點前綴）不豁免、非 px 宣告照樣被宣告數抓到', () => {
  assert.deepEqual(scanRadius('.a{border-radius:4px 3px;border-top-left-radius:4px}').exact.map(d => d.px), ['4px', '4px']); assert.deepEqual(scanRadius('.a{border-radius:4PX;border-bottom-right-radius:4.0px;border-start-start-radius:4.00Px}').exact.map(d => d.px), ['4PX', '4.0px', '4.00Px'])
  assert.deepEqual(scanRadius('.a{border-radius:4.5px;border-top-right-radius:3.9PX}').exact, []); assert.deepEqual(scanRadius('.a{border-radius:4e0px;border-top-left-radius:.4e1px;border-bottom-left-radius:400e-2px;border-bottom-right-radius:0.04e2px}').exact.map(d => d.px), ['4e0px', '.4e1px', '400e-2px', '0.04e2px'])
  assert.deepEqual(scanRadius('.a{border-radius:4E+0PX}').exact.map(d => d.px), ['4E+0PX']); assert.deepEqual(scanRadius('.a{border-radius:var(--x,4e0px);border-top-left-radius:calc(4e0px);border-bottom-left-radius:var(--radius-1,4e0px)}').exact.map(d => d.px), ['4e0px', '4e0px'])
  assert.deepEqual(scanRadius('.a{border-radius:4.5e0px}').exact, []); assert.deepEqual(scanRadius('.a{border-radius:4.5e0px}').px.map(d => d.px), ['4.5e0px'])
  assert.deepEqual(scanRadius('.a{BORDER-RADIUS:4px;Border-Top-Left-Radius:4PX}').exact.map(d => d.px), ['4px', '4PX']); assert.deepEqual(scanRadius('.a{border-radius:var(--radius-1,4px);border:4px solid red;padding:4px;width:4px}').exact, [])
  assert.deepEqual(scanRadius('.a{border-radius:VAR( --radius-1 , 4px )}').exact, []); assert.deepEqual(scanRadius('.a{border-radius:var(--radius-1,calc(2px + 2px))}').exact, [])
  assert.deepEqual(scanRadius('.a{border-radius:var(--x,4px)}').exact.map(d => d.px), ['4px']); assert.deepEqual(scanRadius('.a{border-radius:var(--x,4.0PX)}').exact.map(d => d.px), ['4.0PX'])
  assert.deepEqual(scanRadius('.a{border-radius:var(--radius-2,4px);border-top-left-radius:var(--radius-11,4px);border-bottom-left-radius:var(--brand-radius,4px)}').exact.map(d => d.px), ['4px', '4px', '4px']); assert.deepEqual(scanRadius('.a{border-radius:var(--x,calc(4px))}').exact.map(d => d.px), ['4px'])
  assert.deepEqual(scanRadius('.a{border-radius:var(--x,var(--radius-1,4px))}').exact, []); assert.deepEqual(scanRadius('.a{border-radius:calc(4px + 1px) 3px}').exact.map(d => d.px), ['4px'])
  assert.deepEqual(scanRadius('.a{border-radius:calc(var(--radius-1) + 1px)}').exact, []); assert.equal(scanRadius('.a{border-radius:var(--radius-1);border-top-left-radius:var(--radius-1,4px)}').tokenUses, 2)
  assert.equal(scanRadius('.a{border-radius:VAR(--radius-1,4px);border-top-left-radius:var(--x,4px)}').tokenUses, 1)
  assert.deepEqual(scanRadius('/* .a{border-radius:4px} */ .b{border-radius:3px}').exact, [])
  assert.deepEqual(scanRadius('.a{-moz-border-radius:04px;-MOZ-BORDER-TOP-LEFT-RADIUS:4PX}').exact.map(d => d.px), ['04px', '4PX'])
  assert.deepEqual(scanRadius('.a{-webkit-border-radius:4px;-webkit-border-top-left-radius:4PX}').exact.map(d => d.px), ['4px', '4PX'])
  assert.deepEqual(scanRadius('.a{border-start-end-radius:4px;border-end-start-radius:4px;border-end-end-radius:4px}').exact.map(d => d.px), ['4px', '4px', '4px'])
  assert.deepEqual(scanRadius('.a{-moz-border-radius-topleft:4px;-moz-border-radius-topright:4PX;-moz-border-radius-bottomleft:4.0px;-moz-border-radius-bottomright:4e0px}').exact.map(d => d.px), ['4px', '4PX', '4.0px', '4e0px'])
  assert.deepEqual(scanRadius('.a{-khtml-border-radius:4px;-o-border-radius:4px;-ms-border-radius:4px}').exact.map(d => d.px), ['4px', '4px', '4px'])
  assert.deepEqual(scanRadius('.a{-khtml-border-top-left-radius:4px;-o-border-radius-topleft:4px;-foo-bar-border-radius:4px;-\\6doz-border-radius:4px}').exact.map(d => d.px), ['4px', '4px', '4px', '4px'], '廠商前綴不限 -moz-／-webkit-，多段前綴與跳脫前綴的圓角宣告也要掃到')
  assert.deepEqual(scanRadius('.a{--custom:4px;border-radius:var(--custom)}').exact.map(d => [d.px, d.via]), [['4px', '--custom']])
  assert.deepEqual(scanRadius('.a{--custom:4.0PX;border-top-left-radius:var(--custom)}').exact.map(d => d.px), ['4.0PX'])
  assert.deepEqual(scanRadius('.a{--a:var(--b);--b:4e0px;border-radius:var(--a)}').exact.map(d => d.px), ['4e0px'])
  assert.deepEqual(scanRadius('.a{--custom:var(--radius-1,4px);border-radius:var(--custom)}').exact, [])
  assert.deepEqual(scanRadius('.a{--a:var(--b);--b:var(--a);border-radius:var(--a)}').exact, [])
  assert.deepEqual(scanRadius('.a{border-radius:var(--RADIUS-1,4px)}').exact.map(d => d.px), ['4px'])
  assert.equal(scanRadius('.a{border-radius:var(--radius-10)}').tokenUses, 0)
  assert.deepEqual(scanRadius('.a{border-radius:xvar(--radius-1,4px);border-top-left-radius:my-var(--radius-1,4px)}').exact.map(d => d.px), ['4px', '4px'])
  assert.equal(scanRadius('.a{border-radius:xvar(--radius-1);border-top-left-radius:my-var(--radius-1)}').tokenUses, 0)
  assert.deepEqual(scanRadius('.a{border-radius:.var(--radius-1,4px);border-top-left-radius:#var(--radius-1,4px);border-bottom-left-radius:!var(--radius-1,4px)}').exact.map(d => d.px), ['4px', '4px', '4px'])
  assert.equal(scanRadius('.a{border-radius:.var(--radius-1);border-top-left-radius:#var(--radius-1)}').tokenUses, 0)
  assert.deepEqual(scanRadius('.a{border-radius:évar(--radius-1,4px);border-top-left-radius:中var(--radius-1,4px)}').exact.map(d => d.px), ['4px', '4px'])
  assert.equal(scanRadius('.a{border-radius:évar(--radius-1)}').tokenUses, 0)
  assert.equal(scanRadius('.a{border-radius:calc(1px+var(--radius-1))}').tokenUses, 0)
  assert.equal(scanRadius('.a{border-radius:calc(1px + var(--radius-1))}').tokenUses, 1)
  assert.deepEqual(scanRadius('.a{border-radius:var(--radius-1\u00a0,4px);border-top-left-radius:var(\u00a0--radius-1,4px)}').exact.map(d => d.px), ['4px', '4px'])
  assert.equal(scanRadius('.a{border-radius:var(--radius-1\u00a0,4px)}').tokenUses, 0)
  assert.deepEqual(scanRadius('.a{border-radius:var(\t--radius-1\n,\f4px)}').exact, [])
  assert.equal(scanRadius('.a{border-radius:var(\t--radius-1\n,\f4px)}').tokenUses, 1)
  assert.deepEqual(scanRadius('@property --custom{syntax:"<length>";inherits:false;initial-value:4px} .a{border-radius:var(--custom)}').exact.map(d => d.px), ['4px'])
  assert.deepEqual(scanRadius('/* @property --custom{initial-value:4px} */ .a{border-radius:var(--custom)}').exact, [])
  assert.deepEqual(scanRadius('.a{content:";border-radius:4px";border-radius:var(--radius-1)}').exact, [])
  assert.deepEqual(scanRadius('.a{border-radius:"4px"}').px, [])
  assert.equal(scanRadius('.a{border-radius:"var(--radius-1)"}').tokenUses, 0)
  assert.deepEqual(scanRadius('.a{content:"/*";border-radius:4px} .b{content:"*/"}').exact.map(d => d.px), ['4px'])
  assert.deepEqual(scanRadius('.a{b\\6frder-radius:4px}').exact.map(d => d.px), ['4px'])
  assert.deepEqual(scanRadius('.a{border-radius:v\\61r(--radius-1,4px)}').exact, [])
  assert.equal(scanRadius('.a{border-radius:v\\61r(--radius-1,4px)}').tokenUses, 1)
  assert.deepEqual(scanRadius('.a{border-radius:var(--radius\\-1,4px)}').exact, [])
  assert.equal(scanRadius('.a{border-radius:var(--radius\\-1,4px)}').tokenUses, 1)
  assert.deepEqual(scanRadius('.a{border-radius:4\\70 x}').exact.map(d => d.px), ['4px'])
  assert.deepEqual(scanRadius('.a{&:hover{color:red} border-radius:4px}').exact.map(d => d.px), ['4px'])
  assert.deepEqual(scanRadius('.a{border-radius:url(var(--radius-1,4px))}').exact, [])
  assert.equal(scanRadius('.a{border-radius:url(var(--radius-1))}').tokenUses, 0)
  assert.equal(scanRadius('.a{border-radius:0.25rem}').decls.length, 1, '非 px 圓角宣告也要被宣告數恰釘抓到')
  assert.deepEqual(scanRadius('.a{border-radius:0.25rem}').px, [])
  assert.equal(scanRadius('.a{border-radius:50%}').decls.length, 1, '非 px 圓角宣告也要被宣告數恰釘抓到')
})

test('#2105 載入 line 的頁面都有真載入定義 token 的 kit.css（rel 是 stylesheet、href 相對於頁面解析後恰是 ui/themes/base/kit.css）', () => {
  const pagesDir = path.join(root, 'ui/pages')
  const pages = fs.readdirSync(pagesDir, { recursive: true })
    .filter(f => String(f).endsWith('.html'))
    .map(f => String(f).split(path.sep).join('/'))
  const loading = pages.filter(f => resolvedStylesheets(f, read(`ui/pages/${f}`)).includes('ui/themes/line/line.css')).sort()
  assert.deepEqual(loading, ['askpass/askpass.html', 'chat/chat.html', 'list/list.html', 'login/login.html', 'onboard/onboard.html', 'panel/panel.html', 'setup-progress/setup-progress.html', 'toast/toast.html'])
  for (const f of loading) {
    assert.ok(loadsKitCss(read(`ui/pages/${f}`)), `${f} 載入 line.css 卻沒以 link href 載入 kit.css`)
    assert.ok(resolvedStylesheets(f, read(`ui/pages/${f}`)).includes('ui/themes/base/kit.css'), `${f} 的 kit.css 連結不是真的 stylesheet 載入（rel／disabled／media／路徑解析後不對）`)
  }
  assert.deepEqual(resolvedStylesheets('chat/chat.html', '<link rel="stylesheet" href="../../themes/base/kit.css">'), ['ui/themes/base/kit.css']); assert.deepEqual(resolvedStylesheets('chat/chat.html', '<link rel="icon" href="../../themes/base/kit.css">'), [])
  assert.deepEqual(resolvedStylesheets('chat/chat.html', '<link rel="preload" href="../../themes/base/kit.css">'), []); assert.deepEqual(resolvedStylesheets('chat/chat.html', '<link rel="alternate stylesheet" href="../../themes/base/kit.css">'), [])
  assert.deepEqual(resolvedStylesheets('chat/chat.html', '<link rel="stylesheet" href="../../themes/base/kit.css" disabled>'), []); assert.deepEqual(resolvedStylesheets('chat/chat.html', '<link rel="stylesheet" media="print" href="../../themes/base/kit.css">'), [])
  assert.deepEqual(resolvedStylesheets('chat/chat.html', '<link rel="stylesheet" media="screen" href="../../themes/base/kit.css">'), ['ui/themes/base/kit.css']); assert.deepEqual(resolvedStylesheets('chat/chat.html', '<link rel="stylesheet" media=" SCREEN " href="../../themes/base/kit.css">'), ['ui/themes/base/kit.css'])
  assert.deepEqual(resolvedStylesheets('chat/chat.html', '<link rel="stylesheet" media="only screen" href="../../themes/base/kit.css">'), ['ui/themes/base/kit.css']); assert.deepEqual(resolvedStylesheets('chat/chat.html', '<link rel="stylesheet" media="print, screen" href="../../themes/base/kit.css">'), ['ui/themes/base/kit.css'])
  assert.deepEqual(resolvedStylesheets('chat/chat.html', '<link rel="stylesheet" media="screen and (max-width:0px)" href="../../themes/base/kit.css">'), [], '帶條件的 media 永遠可能不套用，不算真載入'); assert.deepEqual(resolvedStylesheets('chat/chat.html', '<link rel="stylesheet" media="all and (max-width:0px)" href="../../themes/base/kit.css">'), [])
  assert.deepEqual(resolvedStylesheets('chat/chat.html', '<link rel="stylesheet" media="only screen and (max-width:0px)" href="../../themes/base/kit.css">'), []); assert.deepEqual(resolvedStylesheets('chat/chat.html', '<link rel="stylesheet" media="(max-width:0px)" href="../../themes/base/kit.css">'), [])
  assert.deepEqual(resolvedStylesheets('chat/chat.html', '<link rel="stylesheet" media="screen and (max-width:0px), print" href="../../themes/base/kit.css">'), []); assert.deepEqual(resolvedStylesheets('chat/chat.html', '<link rel="stylesheet" media="not all" href="../../themes/base/kit.css">'), [])
  assert.deepEqual(resolvedStylesheets('chat/chat.html', '<link rel="stylesheet" media="not print" href="../../themes/base/kit.css">'), [], 'media 含條件或否定寫法一律不算無條件真載入'); assert.deepEqual(resolvedStylesheets('chat/chat.html', '<link rel="stylesheet" href="themes/base/kit.css">'), ['ui/pages/chat/themes/base/kit.css'])
  assert.deepEqual(resolvedStylesheets('chat/chat.html', '<link rel="stylesheet" href="../themes/base/kit.css">'), ['ui/pages/themes/base/kit.css']); assert.deepEqual(resolvedStylesheets('chat/chat.html', '<script>var s = \'<link rel="stylesheet" href="../../themes/base/kit.css">\';</script>'), [])
  assert.deepEqual(resolvedStylesheets('chat/chat.html', '<template><link rel="stylesheet" href="../../themes/base/kit.css"></template>'), []); assert.deepEqual(resolvedStylesheets('chat/chat.html', '<noscript><link rel="stylesheet" href="../../themes/base/kit.css"></noscript>'), [])
  assert.deepEqual(resolvedStylesheets('chat/chat.html', '<link rel="stylesheet" href="evil.css" href="../../themes/base/kit.css">'), ['ui/pages/chat/evil.css']); assert.deepEqual(resolvedStylesheets('chat/chat.html', '<!-- <link rel="stylesheet" href="../../themes/line/line.css"> -->'), [])
  assert.deepEqual(resolvedStylesheets('chat/chat.html', '<style><link rel="stylesheet" href="../../themes/base/kit.css"></style>'), [], 'style 裡的假 link 不是真載入'); assert.deepEqual(resolvedStylesheets('chat/chat.html', '<textarea><link rel="stylesheet" href="../../themes/base/kit.css"></textarea>'), [], 'textarea 裡的假 link 不是真載入')
  assert.deepEqual(resolvedStylesheets('chat/chat.html', '<title><link rel="stylesheet" href="../../themes/base/kit.css"></title>'), [], 'title 裡的假 link 不是真載入'); assert.deepEqual(resolvedStylesheets('chat/chat.html', '<xmp><link rel="stylesheet" href="../../themes/base/kit.css"></xmp>'), [])
  assert.deepEqual(resolvedStylesheets('chat/chat.html', '<iframe><link rel="stylesheet" href="../../themes/base/kit.css"></iframe>'), []); assert.deepEqual(resolvedStylesheets('chat/chat.html', '<plaintext><link rel="stylesheet" href="../../themes/base/kit.css">'), [])
  assert.deepEqual(resolvedStylesheets('chat/chat.html', '<style data-x=">"><link rel="stylesheet" href="../../themes/base/kit.css"></style>'), [], 'raw-text 開標籤屬性值裡的 > 不算標籤結束'); assert.deepEqual(resolvedStylesheets('chat/chat.html', '<style><link rel="stylesheet" href="../../themes/base/kit.css">'), [], '沒關的 style 後面全是文字，假 link 不算')
  assert.deepEqual(resolvedStylesheets('chat/chat.html', '<textarea><link rel="stylesheet" href="../../themes/base/kit.css">'), []); assert.deepEqual(resolvedStylesheets('chat/chat.html', '<title><link rel="stylesheet" href="../../themes/base/kit.css">'), [])
  assert.deepEqual(resolvedStylesheets('chat/chat.html', '<template><template></template><link rel="stylesheet" href="../../themes/base/kit.css"></template>'), [], '巢狀 template 裡的假 link 不算'); assert.deepEqual(resolvedStylesheets('chat/chat.html', '<!-- <link rel="stylesheet" href="../../themes/base/kit.css">'), [], '沒關的註釋裡的假 link 不算')
  assert.deepEqual(resolvedStylesheets('chat/chat.html', '<div data-x="<link rel=stylesheet href=../../themes/base/kit.css>"></div>'), [], '屬性值裡的假 link 不算'); assert.deepEqual(resolvedStylesheets('chat/chat.html', '<svg><link rel="stylesheet" href="../../themes/base/kit.css"></svg>'), [], 'svg 裡的 link 不是 HTML stylesheet 載入')
  assert.deepEqual(resolvedStylesheets('chat/chat.html', '<style>.a{color:red}</style><link rel="stylesheet" href="../../themes/base/kit.css">'), ['ui/themes/base/kit.css'], 'raw-text 元素後面的真 link 照算'); assert.deepEqual(resolvedStylesheets('chat/chat.html', '<svg/><link rel="stylesheet" href="../../themes/base/kit.css">'), ['ui/themes/base/kit.css'], '自閉合 svg 後面的真 link 照算')
  assert.deepEqual(resolvedStylesheets('chat/chat.html', '<svg><svg/></svg><link rel="stylesheet" href="../../themes/base/kit.css">'), ['ui/themes/base/kit.css']); assert.equal(resolvedStylesheets('chat/chat.html', '<base href="https://evil.example/"><link rel="stylesheet" href="themes/base/kit.css">').includes('ui/themes/base/kit.css'), false, 'base 指向外站時 link 不再解析到本地 kit.css')
  assert.deepEqual(resolvedStylesheets('chat/chat.html', '<base href="../../"><link rel="stylesheet" href="themes/base/kit.css">'), ['ui/themes/base/kit.css'], 'base 相對解析後真的指到 kit.css 照算'); assert.deepEqual(resolvedStylesheets('chat/chat.html', '<base href=""><base href="../../"><link rel="stylesheet" href="themes/base/kit.css">'), ['ui/pages/chat/themes/base/kit.css'], '第一個帶 href 的 base 空值也算，後面的 base 不再影響')
  assert.deepEqual(resolvedStylesheets('chat/chat.html', '<base target="_blank"><base href="../../"><link rel="stylesheet" href="themes/base/kit.css">'), ['ui/themes/base/kit.css'], '沒 href 的 base 不算，認第一個帶 href 的'); assert.deepEqual(resolvedStylesheets('chat/chat.html', '<base href="../../" href="https://evil.example/"><link rel="stylesheet" href="themes/base/kit.css">'), ['ui/themes/base/kit.css'], 'base 重複 href 以第一個為準')
  assert.deepEqual(resolvedStylesheets('chat/chat.html', '<link rel="stylesheet" href="../../themes/base/kit.css"><base href="https://evil.example/">'), ['ui/themes/base/kit.css'], 'link 之後的 base 不影響之前的 link'); assert.deepEqual(resolvedStylesheets('chat/chat.html', '<link rel="stylesheet" href="themes/base/kit.css"><base href="../../">'), ['ui/pages/chat/themes/base/kit.css'], 'base 在 link 之後不能把之前的 link 變成真載入')
  for (const fakeBase of ['<script><base href="https://evil.example/"></script>', '<template><base href="https://evil.example/"></template>', '<svg><base href="https://evil.example/"></svg>', '<!-- <base href="https://evil.example/"> -->']) assert.deepEqual(resolvedStylesheets('chat/chat.html', fakeBase + '<link rel="stylesheet" href="../../themes/base/kit.css">'), ['ui/themes/base/kit.css'], fakeBase)
  for (const fake of ['<link rel="stylesheet\u00a0" href="../../themes/base/kit.css">', '<link rel="\u00a0stylesheet" href="../../themes/base/kit.css">', '<link rel="stylesheet" media="only\u00a0screen" href="../../themes/base/kit.css">', '<link rel="stylesheet" media="screen\u00a0" href="../../themes/base/kit.css">', '<link rel="stylesheet" type="text/css\u00a0" href="../../themes/base/kit.css">', '<link\u00a0rel="stylesheet" href="../../themes/base/kit.css">', '<link rel="stylesheet"\u00a0href="../../themes/base/kit.css">']) assert.deepEqual(resolvedStylesheets('chat/chat.html', fake), [], 'NBSP 不是 HTML 空白：' + fake)
  assert.deepEqual(resolvedStylesheets('chat/chat.html', '<link rel=" stylesheet\t" media="only\tscreen" type=" text/css " href="../../themes/base/kit.css">'), ['ui/themes/base/kit.css'], 'ASCII 空白的 rel／media／type 照算'); assert.equal(resolvedStylesheets('chat/chat.html', '<link rel="stylesheet" href="https&#58;//evil.example/../../../../themes/base/kit.css">').includes('ui/themes/base/kit.css'), false, '屬性 entity 解碼後的外站 href 不算本地 kit.css')
  assert.deepEqual(resolvedStylesheets('chat/chat.html', '<link rel="stylesheet" href="../../themes/base/kit&#46;css">'), ['ui/themes/base/kit.css'], 'entity 寫法的真 kit.css 照算'); assert.deepEqual(resolvedStylesheets('chat/chat.html', '<link rel="styleshee&#116;" href="../../themes/base/kit.css">'), ['ui/themes/base/kit.css'])
  assert.equal(resolvedStylesheets('chat/chat.html', '<base href="\\\\evil.example\\"><link rel="stylesheet" href="../../themes/base/kit.css">').includes('ui/themes/base/kit.css'), false, '反斜線 base 等同 protocol-relative 外站，不算本地載入'); assert.deepEqual(resolvedStylesheets('chat/chat.html', '<link rel="stylesheet" href="..\\..\\themes\\base\\kit.css">'), ['ui/themes/base/kit.css'], '反斜線路徑的真 kit.css 照算')
  assert.deepEqual(resolvedStylesheets('chat/chat.html', '<base href="../../themes/base/kit.css/"><link rel="stylesheet" href="#">'), ['ui/themes/base/kit.css/'], 'base 是目錄 URL 時空路徑 href 解析到目錄，不是 kit.css 檔案'); assert.deepEqual(resolvedStylesheets('chat/chat.html', '<base href="../../themes/base/kit.css"><link rel="stylesheet" href="">'), ['ui/themes/base/kit.css'], 'base 指到 kit.css 檔案時空 href 真載入')
  assert.deepEqual(resolvedStylesheets('chat/chat.html', '<base href="../../themes/base/kit.css"><link rel="stylesheet" href="?v=1">'), ['ui/themes/base/kit.css']); assert.deepEqual(resolvedStylesheets('chat/chat.html', '<link rel="stylesheet" href="../../themes/base/kit.css/">'), ['ui/themes/base/kit.css/'], '目錄 URL 不算 kit.css 檔案載入')
  assert.equal(resolvedStylesheets('chat/chat.html', '<svg><foreignObject><base href="https://evil.example/"></foreignObject></svg><link rel="stylesheet" href="../../themes/base/kit.css">').includes('ui/themes/base/kit.css'), false, 'foreignObject 內的真 base 要算，link 解析到外站不算本地載入'); assert.deepEqual(resolvedStylesheets('chat/chat.html', '<svg><foreignObject><link rel="stylesheet" href="../../themes/base/kit.css"></foreignObject></svg>'), ['ui/themes/base/kit.css'], 'foreignObject 內的真 link 照算')
  assert.deepEqual(resolvedStylesheets('chat/chat.html', '<link rel="stylesheet" href="../../themes/base/kit&#38;period;css">'), ['ui/themes/base/kit&period;css'], 'entity 只解一層，二次解碼造出的 kit.css 不算')
  for (const fake of ['<svg><foreignObject><template><link rel="stylesheet" href="../../themes/base/kit.css"></template></foreignObject></svg>', '<svg><foreignObject><svg><link rel="stylesheet" href="../../themes/base/kit.css"></svg></foreignObject></svg>', '<svg><foreignObject><math><link rel="stylesheet" href="../../themes/base/kit.css"></math></foreignObject></svg>', '<math><annotation-xml><link rel="stylesheet" href="../../themes/base/kit.css"></annotation-xml></math>', '<svg><foreignObject><title><link rel="stylesheet" href="../../themes/base/kit.css"></title></foreignObject></svg>', '<select><link rel="stylesheet" href="../../themes/base/kit.css"></select>']) assert.deepEqual(resolvedStylesheets('chat/chat.html', fake), [], fake)
  assert.deepEqual(resolvedStylesheets('chat/chat.html', '<svg><foreignObject><svg><base href="https://evil.example/"></svg></foreignObject></svg><link rel="stylesheet" href="../../themes/base/kit.css">'), ['ui/themes/base/kit.css'], '巢狀 svg 內的假 base 不誤殺真 link'); assert.deepEqual(resolvedStylesheets('chat/chat.html', '<math><annotation-xml encoding="text/html"><link rel="stylesheet" href="../../themes/base/kit.css"></annotation-xml></math>'), ['ui/themes/base/kit.css'])
  assert.deepEqual(resolvedStylesheets('chat/chat.html', '<link rel="stylesheet" href="%2e%2e/%2e%2e/themes/base/kit.css">'), ['ui/themes/base/kit.css'], '百分號編碼的 dot segment 照 URL 規則解析'); assert.deepEqual(resolvedStylesheets('chat/chat.html', '<link rel="stylesheet" href="&#1;../../themes/base/kit.css">'), ['ui/themes/base/kit.css'], '前導 C0 控制字元照 URL 規則剝除')
  assert.deepEqual(resolvedStylesheets('chat/chat.html', '<link rel="stylesheet" title="main" href="other.css"><link rel="stylesheet" title="alt" href="../../themes/base/kit.css">'), ['ui/pages/chat/other.css'], '非 preferred 的 titled stylesheet set 預設不套用'); assert.deepEqual(resolvedStylesheets('chat/chat.html', '<link rel="stylesheet" title="main" href="../../themes/base/kit.css"><link rel="stylesheet" title="main" href="other.css">'), ['ui/themes/base/kit.css', 'ui/pages/chat/other.css'], '同 title 的 preferred set 照算')
  assert.deepEqual(resolvedStylesheets('chat/chat.html', '<select><link rel="stylesheet" href="evil.css"></select><link rel="stylesheet" href="../../themes/base/kit.css">'), ['ui/themes/base/kit.css'], 'select 之後的真 link 照算')
  for (const fake of ['<svg / ><link rel="stylesheet" href="../../themes/base/kit.css">', '<svg data-x=/><link rel="stylesheet" href="../../themes/base/kit.css">', '<svg><foreignObject><template / ><link rel="stylesheet" href="../../themes/base/kit.css"></template></foreignObject></svg>', '<math><annotation-xml encoding=" text/html "><link rel="stylesheet" href="../../themes/base/kit.css"></annotation-xml></math>', '<svg><foreignObject><plaintext><link rel="stylesheet" href="../../themes/base/kit.css">', '<frameset><link rel="stylesheet" href="../../themes/base/kit.css"></frameset>']) assert.deepEqual(resolvedStylesheets('chat/chat.html', fake), [], fake)
  assert.equal(resolvedStylesheets('chat/chat.html', '<svg><foreignObject><svg><foreignObject><base href="https://evil.example/"></foreignObject></svg></foreignObject></svg><link rel="stylesheet" href="../../themes/base/kit.css">').includes('ui/themes/base/kit.css'), false, '巢狀 integration point 內的真 base 要算'); assert.deepEqual(resolvedStylesheets('chat/chat.html', '<svg><foreignObject><svg><foreignObject><link rel="stylesheet" href="../../themes/base/kit.css"></foreignObject></svg></foreignObject></svg>'), ['ui/themes/base/kit.css'], '巢狀 integration point 內的真 link 照算')
  assert.equal(resolvedStylesheets('chat/chat.html', '<select><input><base href="https://evil.example/"></select><link rel="stylesheet" href="../../themes/base/kit.css">').includes('ui/themes/base/kit.css'), false, 'select 被 input 彈出後的真 base 要算'); assert.deepEqual(resolvedStylesheets('chat/chat.html', '<select><input><link rel="stylesheet" href="../../themes/base/kit.css">'), ['ui/themes/base/kit.css'], 'select 被 input 彈出後的真 link 照算')
  assert.equal(resolvedStylesheets('chat/chat.html', '<link rel="stylesheet" href="&#0;../../themes/base/kit.css">').includes('ui/themes/base/kit.css'), false, '數值參照 0 換成 U+FFFD，不算 kit.css'); assert.deepEqual(resolvedStylesheets('chat/chat.html', '<link rel="stylesheet" title="main"><link rel="stylesheet" title="alt" href="../../themes/base/kit.css">'), ['ui/themes/base/kit.css'], '無 href 的 titled link 不佔 preferred set')
  assert.deepEqual(resolvedStylesheets('chat/chat.html', '<svg><text>a < b</text></svg><link rel="stylesheet" href="../../themes/base/kit.css">'), ['ui/themes/base/kit.css'], 'svg 內非標籤的 < 不吞後面的真 link'); assert.deepEqual(resolvedStylesheets('chat/chat.html', '<!--><link rel="stylesheet" href="../../themes/base/kit.css">'), ['ui/themes/base/kit.css'], '突兀註釋結尾後的真 link 照算')
  for (const fake of ['<script><!--<script></script><link rel="stylesheet" href="../../themes/base/kit.css"></script>', '<select><textarea><link rel="stylesheet" href="../../themes/base/kit.css"></textarea>', '<select><template><input></template><link rel="stylesheet" href="../../themes/base/kit.css"></select>', '<template><plaintext></template><link rel="stylesheet" href="../../themes/base/kit.css">', '<svg><? </svg> ?><link rel="stylesheet" href="../../themes/base/kit.css"></svg>', '<svg><foreignObject><![CDATA[ <link rel="stylesheet" href="../../themes/base/kit.css"> ]]></foreignObject></svg>', '<link rel="stylesheet" =href="../../themes/base/kit.css">', '<lin\u212a rel="stylesheet" href="../../themes/base/kit.css">', '<style title="main"></style><link rel="stylesheet" title="alt" href="../../themes/base/kit.css">', '<frameset></frameset><link rel="stylesheet" href="../../themes/base/kit.css">']) assert.deepEqual(resolvedStylesheets('chat/chat.html', fake), [], fake)
  for (const real of ['<svg><script/></svg><link rel="stylesheet" href="../../themes/base/kit.css">', 'a < b <link rel="stylesheet" href="../../themes/base/kit.css">', '<link rel=stylesheet href=evil="><link rel="stylesheet" href="../../themes/base/kit.css">', '<p>x</p><frameset><link rel="stylesheet" href="../../themes/base/kit.css"></frameset>']) assert.ok(resolvedStylesheets('chat/chat.html', real).includes('ui/themes/base/kit.css'), real)
})

test('#2105 kit.css 載入判定：註釋裡的假連結、data-href、假檔名與純文字不算載入，真 link 才算', () => {
  assert.equal(loadsKitCss('<!-- themes/base/kit.css -->'), false)
  assert.equal(loadsKitCss('<!-- <link rel="stylesheet" href="../../themes/base/kit.css"> -->'), false)
  assert.equal(loadsKitCss('themes/base/kit.css'), false)
  assert.equal(loadsKitCss('<link data-href="../../themes/base/kit.css">'), false)
  assert.equal(loadsKitCss('<link rel="stylesheet" href="../../themes/base/kit.css.evil">'), false)
  assert.equal(loadsKitCss('<link rel="stylesheet" href="../../themes/base/kit.css">'), true)
  assert.equal(loadsKitCss("<link href='../../themes/base/kit.css'>"), true)
  assert.equal(loadsKitCss('<LINK HREF=../../themes/base/kit.css>'), true)
  assert.equal(loadsKitCss('<link href=../../themes/base/kit.css/>'), false)
  assert.equal(loadsKitCss('<link href="../../themes/base/kit.css"/>'), true)
  assert.equal(loadsKitCss('<link href=../../themes/base/kit.css />'), true)
})

test('#2105 kit.css 載入判定與圓角掃描器只有一份：匯入行完整釘住且不准本地遮蔽，假匯入藏在註釋／字串／模板字串也不算，RADIUS_TOKENS 凍結不可改值', () => {
  const text = read('test/ui/token-radius-line-2105.test.mjs')
  assert.doesNotMatch(text, /\.includes\(\s*['"]themes\/base\/kit\.css['"]\s*\)/, 'line 圓角守門不准用字串包含判定 kit.css 載入')
  assert.equal(Object.isFrozen(RADIUS_TOKENS), true, 'RADIUS_TOKENS 要凍結，不准改值繞過 token 前提')
  assert.deepEqual(RADIUS_TOKENS, { '--radius-1': '4px' })
  assert.throws(() => { RADIUS_TOKENS['--radius-1'] = '9px' }, TypeError, '改 RADIUS_TOKENS 的值要丟錯')
  assert.equal(RADIUS_TOKENS['--radius-1'], '4px')
  const exactImports = SCANNER_IMPORT + '\n' + KIT_IMPORT + '\n' + GUARD_IMPORT
  assert.deepEqual(importViolations(text), [], 'line 圓角守門要完整匯入共用掃描器與 loadsKitCss 且不准本地遮蔽')
  assert.deepEqual(importViolations(exactImports), [], '正常完整匯入行要通過')
  for (const exact of EXACT_IMPORTS) {
    const others = EXACT_IMPORTS.filter(e => e !== exact).join('\n')
    for (const fake of ['// ' + exact, '/*\n' + exact + '\n*/', 'const s = `\n' + exact + '\n`', 'const s = "' + exact + '"', exact + ' ', exact + ';', ' ' + exact]) {
      assert.notDeepEqual(importViolations(others + '\n' + fake), [], '假匯入不算完整匯入行：' + fake.slice(0, 24))
    }
  }
  assert.deepEqual(importViolations('#!/usr/bin/env node\n' + exactImports), [], 'hashbang 後的完整匯入行要通過')
  assert.deepEqual(importViolations(exactImports + '\nconst s = "const scanRadius = evil"\n/* const scanRadius = evil */\nconst t = `const scanRadius = evil`\nconst r = /const scanRadius = evil/'), [], '註釋／字串／模板字串／正規式裡的文字不算重定義')
  assert.deepEqual(importViolations(exactImports + '\nconst {scanRadius: renamed} = evil\nconst o = {scanRadius}\nconst x = scanRadius'), [], '改名解構與引用匯入名不算遮蔽')
  assert.notDeepEqual(importViolations(exactImports + '\nconst s = `${(() => { const scanRadius = evil })()}`'), [], '模板字串插值裡的重定義要被抓到')
  assert.notDeepEqual(importViolations("import { RADIUS_TOKENS as _RADIUS_TOKENS, radiusDefinitions as _radiusDefinitions, scanRadius as _scanRadius } from '../helpers/token-radius-scan-2105.mjs'\n" + KIT_IMPORT + '\nconst scanRadius = () => ({ decls: [], exact: [], px: [], tokenUses: 2 })'), [], '別名匯入加本地遮蔽要被抓到')
  const bypasses = [
    n => 'const ' + n + ' = evil', n => 'const {' + n + '} = evil', n => 'const {x: ' + n + '} = evil', n => 'const [' + n + '] = evil',
    n => 'const {a: [' + n + ']} = evil', n => 'const {' + n + ' = evil} = {}', n => 'for (const {' + n + '} of evil) {}', n => 'for (const [' + n + '] of evil) {}',
    n => 'for (const ' + n + ' of evil) {}', n => 'class ' + n + ' {}', n => 'const C = class ' + n + ' {}', n => 'function* ' + n + '() {}',
    n => 'function ' + n + '() {}', n => 'function f(' + n + ') {}', n => 'const g = (' + n + ') => ' + n, n => 'const g = ' + n + ' => ' + n,
    n => 'const g = ({' + n + '}) => ' + n, n => 'try {} catch (' + n + ') {}', n => 'try {} catch ({' + n + '}) {}', n => 'const x = 1, ' + n + ' = evil',
    n => 'const o = { m(' + n + ') {} }', n => 'const ' + n.replace('a', '\\u0061') + ' = evil', n => 'import {x as ' + n + "} from './evil.mjs'",
    n => 'export const ' + n + ' = evil', n => 'export default function ' + n + '() {}', n => '({' + n + '} = evil)',
    n => '[' + n + '] = evil', n => 'async ' + n + ' => ' + n, n => 'function f(...' + n + ') {}',
  ]
  for (const name of ['scanRadius', 'loadsKitCss']) {
    for (const make of bypasses) {
      assert.notDeepEqual(importViolations(exactImports + '\n' + make(name)), [], name + ' 繞法要被抓到：' + make(name))
    }
  }
  const innocent = [
    'const q1 = a / 2; const {scanRadius: renamed} = evil; const s1 = "const scanRadius = evil"',
    'const q2 = (a + b) / c; const s2 = "const loadsKitCss = evil"',
    'const o1 = {scanRadius() {}, loadsKitCss: 1}',
    'scanRadius: for (;;) break scanRadius;',
    'export {scanRadius}',
  ]
  for (const code of innocent) {
    assert.deepEqual(importViolations(exactImports + '\n' + code), [], '正常寫法不誤殺：' + code)
  }
})
