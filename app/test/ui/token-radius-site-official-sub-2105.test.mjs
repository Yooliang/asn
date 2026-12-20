import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { radiusDefinitions, scanRadius, tokenPropertyRegistrations } from '../helpers/token-radius-scan-2105.mjs'
import { maskCommentsAndStrings } from '../helpers/token-spacing-relogin-drawer-scan-2105.mjs'
import { boundNames, lexJs } from '../helpers/js-import-guard-2105.mjs'
import { sheetLive } from '../helpers/sheet-live-2105.mjs'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '../..')
const read = rel => fs.readFileSync(path.join(root, rel), 'utf8')
const CSS_REL = '../site_official/public/sub.css'

const unescapeCss = text => text.replace(/\\([0-9a-fA-F]{1,6}[ \t\n\r\f]?|.)/g, (_, esc) => /^[0-9a-fA-F]/.test(esc) ? String.fromCodePoint(parseInt(esc, 16)) : esc)

function radiusRules(css) {
  const bare = maskCommentsAndStrings(css), rules = [], stack = []
  let start = 0
  for (let i = 0; i < bare.length; i++) {
    if (bare[i] === '{') { stack.push({ selector: bare.slice(start, i).trim().replace(/[ \t\n\r\f]+/g, ' '), bodyStart: i + 1 }); start = i + 1 }
    else if (bare[i] === '}') {
      const frame = stack.pop()
      if (frame) {
        const decls = scanRadius(bare.slice(frame.bodyStart, i)).radius
        if (decls.length && !frame.selector.startsWith('@')) rules.push([stack.map(f => f.selector).join(' > '), frame.selector, decls.map(d => [d.prop, d.value])])
      }
      start = i + 1
    } else if (bare[i] === ';' && stack.length === 0) start = i + 1
  }
  return rules
}

function measure(css) {
  const found = scanRadius(css), bare = maskCommentsAndStrings(css), plain = unescapeCss(bare)
  return {
    decls: found.radius.map(d => [d.prop, d.value]),
    px: found.px.map(d => [d.prop, d.px]),
    exact: found.exact.length,
    tokenUses: found.tokenUses,
    rules: radiusRules(css),
    imports: [...plain.matchAll(/@import(?![\w-])/gi)].length,
    customPropDefs: [...plain.matchAll(/(?:^|[;{])[ \t\n\r\f]*(--[\w\u0080-\uFFFF-]+)[ \t\n\r\f]*:/g)].map(m => m[1]),
    radiusDefs: radiusDefinitions(css),
    registrations: tokenPropertyRegistrations(css),
    radiusVarRefs: found.radius.flatMap(d => [...unescapeCss(d.value).matchAll(/(?<![\w-])var\([ \t\n\r\f]*(--[\w\u0080-\uFFFF-]+)/gi)].map(m => m[1])),
    cornerShapes: [...plain.matchAll(/(?:^|[;{}])[ \t\n\r\f]*((?:-[a-z0-9_-]+-)?corner(?:-[a-z0-9_-]+)*-shape)[ \t\n\r\f]*:([^;}]+)/gi)].map(m => [m[1].toLowerCase(), m[2].trim()]),
    allDecls: [...plain.matchAll(/(?:^|[;{}])[ \t\n\r\f]*all[ \t\n\r\f]*:([^;}]+)/gi)].map(m => m[1].trim()),
  }
}

const EXPECTED = {
  decls: [
    ['border-radius', '99px'], ['border-radius', '16px'], ['border-radius', '16px'],
    ['border-radius', '99px'], ['border-radius', '99px'], ['border-radius', '99px'],
    ['border-radius', '16px'], ['border-radius', '16px'], ['border-radius', '2px'],
    ['border-radius', '50%'], ['border-radius', '99px'],
  ],
  px: [
    ['border-radius', '99px'], ['border-radius', '16px'], ['border-radius', '16px'],
    ['border-radius', '99px'], ['border-radius', '99px'], ['border-radius', '99px'],
    ['border-radius', '16px'], ['border-radius', '16px'], ['border-radius', '2px'],
    ['border-radius', '99px'],
  ],
  exact: 0,
  tokenUses: 0,
  rules: [
    ['', '.tag', [['border-radius', '99px']]],
    ['', '.glass', [['border-radius', '16px']]],
    ['', '.ms li', [['border-radius', '16px']]],
    ['', '.ms em', [['border-radius', '99px']]],
    ['', '.status', [['border-radius', '99px']]],
    ['', '.st', [['border-radius', '99px']]],
    ['', '.table-wrap', [['border-radius', '16px']]],
    ['@media (max-width:760px)', '.matrix tbody tr', [['border-radius', '16px']]],
    ['', '.tl::before', [['border-radius', '2px']]],
    ['', '.tl-dot', [['border-radius', '50%']]],
    ['', '.tl-kind', [['border-radius', '99px']]],
  ],
  imports: 0,
  customPropDefs: [],
  radiusDefs: [],
  registrations: [],
  radiusVarRefs: [],
  cornerShapes: [],
  allDecls: [],
}

test('#2105 官網 sub.css 圓角守門：宣告 11 條、寫死 px 10 處、token 用處 0、恰等於 --radius-1 的 0 處，逐條與所屬選擇器恰釘，新增或改值要在同一張 PR 更新這支守門', () => {
  assert.deepEqual(measure(read(CSS_REL)), EXPECTED)
})

const NAMED_ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", colon: ':', sol: '/', Tab: '\t', NewLine: '\n', hyphen: '-' }
const decodeEntities = text => text.replace(/&(?:#[xX]([0-9a-fA-F]+);?|#(\d+);?|([a-zA-Z]+);)/g, (m, hex, dec, named) => {
  if (named) return NAMED_ENTITIES[named] ?? m
  const cp = parseInt(hex ?? dec, hex ? 16 : 10)
  return cp <= 0x10ffff ? String.fromCodePoint(cp) : m
})
const TAG_PATTERN = /<\/?[a-zA-Z][\w:-]*(?:[^>"']|"[^"]*"|'[^']*')*>/g
const tagAttrs = tag => {
  const inner = tag.replace(/^<\/?[a-zA-Z][\w:-]*/, '').replace(/\/?>$/, '')
  return [...inner.matchAll(/([^\s"'`=<>\\/]+)(?:[ \t\n\r\f]*=[ \t\n\r\f]*(?:"([^"]*)"|'([^']*)'|([^\s"'`=<>]+)))?/g)]
    .map(m => [m[1].toLowerCase(), decodeEntities(m[2] ?? m[3] ?? m[4] ?? '')])
}
const stripHtmlComments = html => {
  let out = '', i = 0
  const stack = [], foreign = () => stack.length > 0 && stack[stack.length - 1].kind !== 'html'
  while (i < html.length) {
    if (html.startsWith('<!--', i)) {
      const rest = html.slice(i + 4)
      if (rest.startsWith('>')) i += 5
      else if (rest.startsWith('->')) i += 6
      else {
        const end = rest.search(/--!?>/)
        i = end === -1 ? html.length : i + 4 + end + (rest.startsWith('--!>', end) ? 4 : 3)
      }
      continue
    }
    if (foreign() && html.startsWith('<![CDATA[', i)) {
      const end = html.indexOf(']]>', i + 9)
      i = end === -1 ? html.length : end + 3
      out += ' '
      continue
    }
    if (/^<[!?]/.test(html.slice(i)) || (html.startsWith('</', i) && !/[a-zA-Z]/.test(html[i + 2] ?? ''))) {
      const end = html.indexOf('>', i)
      i = end === -1 ? html.length : end + 1
      out += ' '
      continue
    }
    const tag = /^<(\/?)([a-zA-Z][\w:-]*)((?:[^>"']|"[^"]*"|'[^']*')*)>/.exec(html.slice(i))
    if (tag) {
      out += tag[0]
      i += tag[0].length
      const tagName = tag[2].toLowerCase()
      if (tag[1]) {
        const at = stack.map(entry => entry.tag).lastIndexOf(tagName)
        if (at >= 0) stack.length = at
        continue
      }
      if (!foreign() && tagName === 'plaintext') break
      if (['textarea', 'title', 'script', 'style', 'xmp', 'iframe', 'noembed', 'noframes', 'noscript'].includes(tagName)) {
        const close = html.slice(i).search(new RegExp('</' + tagName + '(?=[\\s/>])', 'i'))
        const rawEnd = close === -1 ? html.length : i + close
        out += html.slice(i, rawEnd)
        i = rawEnd
        continue
      }
      const selfClosing = /(?:^|[\s"'])\/\s*$/.test(tag[3])
      if (foreign() && (['b', 'big', 'blockquote', 'body', 'br', 'center', 'code', 'dd', 'div', 'dl', 'dt', 'em', 'embed', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'head', 'hr', 'i', 'img', 'li', 'listing', 'menu', 'meta', 'nobr', 'ol', 'p', 'pre', 'ruby', 's', 'small', 'span', 'strong', 'strike', 'sub', 'sup', 'table', 'tt', 'u', 'ul', 'var'].includes(tagName) || (tagName === 'font' && /(?:^|[\s/])(?:color|face|size)(?=[\s=/>]|$)/i.test(tag[3].replace(/"[^"]*"|'[^']*'/g, ' '))))) {
        while (foreign()) stack.pop()
      }
      if (foreign()) {
        const encoding = [...tag[3].matchAll(/(?:^|[\s/])([a-zA-Z][\w:.-]*)(?:[ \t\n\r\f]*=[ \t\n\r\f]*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g)].find(attr => attr[1].toLowerCase() === 'encoding')
        const integration = stack[stack.length - 1].kind === 'svg'
          ? ['foreignobject', 'desc'].includes(tagName)
          : ['mi', 'mo', 'mn', 'ms', 'mtext'].includes(tagName) || (tagName === 'annotation-xml' && ['text/html', 'application/xhtml+xml'].includes(decodeEntities(encoding?.[2] ?? encoding?.[3] ?? encoding?.[4] ?? '').toLowerCase()))
        if (!selfClosing && (integration || tagName === 'svg' || tagName === 'math')) stack.push({ tag: tagName, kind: integration ? 'html' : tagName })
      } else if (!selfClosing && (tagName === 'svg' || tagName === 'math')) stack.push({ tag: tagName, kind: tagName })
      continue
    }
    out += html[i]
    i++
  }
  return out
}
const htmlViolations = html => {
  const bare = stripHtmlComments(html)
  const violations = []
  if (/<style(?=[\s/>]|$)/i.test(bare)) violations.push('inline-style-element')
  if (/<base(?=[\s/>])/i.test(bare)) violations.push('base-element')
  for (const m of bare.matchAll(TAG_PATTERN)) {
    for (const [attrName, value] of tagAttrs(m[0])) {
      const url = value.replace(/[\t\n\r]/g, '').replace(/^[\x00-\x20]+/, '')
      if (attrName === 'style') violations.push('style-attribute')
      if (/^on[a-z]+$/.test(attrName)) violations.push('inline-handler:' + attrName)
      if (attrName === 'srcdoc') violations.push('srcdoc')
      if (/^javascript:/i.test(url)) violations.push('javascript-url')
      if (/^data:text\/html/i.test(url)) violations.push('data-html-url')
      if (/border-radius|corner(?:-[a-z]+)*-shape/i.test(value)) violations.push('radius-in-attribute:' + attrName)
    }
  }
  return violations
}
const stripJsComments = source => {
  const masked = lexJs(source).masked
  let out = '', quote = ''
  for (let i = 0; i < source.length; i++) {
    const c = source[i]
    if (quote) { out += c; if (masked[i] === quote) quote = ''; continue }
    if (masked[i] === "'" || masked[i] === '"' || masked[i] === '`') { quote = masked[i]; out += c; continue }
    if (c === '/' && masked[i] === ' ' && (source[i + 1] === '/' || source[i + 1] === '*')) {
      if (source[i + 1] === '/') { while (i < source.length && source[i] !== '\n') i++; out += '\n' }
      else { while (i < source.length && /[ \n\r\u2028\u2029]/.test(masked[i])) i++; i--; out += ' ' }
      continue
    }
    out += c
  }
  return out
}
const scriptViolations = source => {
  const bare = stripJsComments(source)
    .replace(/\\u\{([0-9a-fA-F]+)\}|\\u([0-9a-fA-F]{4})|\\x([0-9a-fA-F]{2})/g, (_, braced, plain, hex) => String.fromCodePoint(parseInt(braced ?? plain ?? hex, 16)))
  const squashed = bare.replace(/\$\{/g, '').replace(/['"`+\\\s}]/g, '')
  const literalTags = [...bare.matchAll(/'([^'\\\n]*)'|"([^"\\\n]*)"|`([^`]*)`/g)]
    .map(m => (m[1] ?? m[2] ?? m[3]).replace(/\$\{[ \t\n\r\f]*(['"])([^'"]*)\1[ \t\n\r\f]*\}/g, '$2'))
    .filter(value => ['style', 'link', 'script', 'base', 'iframe'].includes(value.toLowerCase()))
  let joined = squashed
  for (let prev = ''; prev !== joined; ) { prev = joined; joined = joined.replace(/\(([a-zA-Z]+)\)/g, '$1') }
  const banned = [
    [/\bstyle\b/i, 'style-word'],
    [/\bsetProperty\s*\(/, 'setProperty'],
    [/\bcssText\b/, 'cssText'],
    [/\badoptedStyleSheets\b/, 'adoptedStyleSheets'],
    [/\bCSSStyleSheet\b/, 'CSSStyleSheet'],
    [/\binsertRule\s*\(/, 'insertRule'],
    [/\bstyleSheets\b/, 'styleSheets'],
    [/\binnerHTML\b/, 'innerHTML'],
    [/\bouterHTML\b/, 'outerHTML'],
    [/\binsertAdjacentHTML\s*\(/, 'insertAdjacentHTML'],
    [/\bdocument\s*\.\s*write/, 'document-write'],
    [/\beval\s*\(/, 'eval'],
    [/Function\s*\(/, 'Function'],
    [/border-?radius/i, 'border-radius'],
    [/corner-?shape/i, 'corner-shape'],
    [/javascript\s*:/i, 'javascript-url'],
    [/(?:createElement(?:NS)?|\bh)\s*\(\s*(?:style|link|script|base|iframe)\b/i, 'create-style-or-link-element'],
    [/createElementNS\s*\([^)]*,\s*(?:style|link|script|base|iframe)\b/i, 'create-element-ns'],
    [/\bsrcdoc\b/i, 'srcdoc'],
    [/(?:^|[=(:,[?:;{}!~\-*%&|^<>]|\.\.\.|return|case|typeof|void|delete|yield|await|throw|else|do|instanceof)(?:link|script|base|iframe)(?=[,;)\]}:\[.|&?=!<>\-*%^~]|$)/i, 'link-tag-literal'],
    [/(?:setAttribute(?:NS)?|createAttribute(?:NS)?)\s*\([^)]*\bon[a-z]+\b/i, 'setAttribute-handler'],
    [/\bon[a-z]+\s*=/i, 'handler-assignment'],
    [/Worker\s*\(/, 'Worker'],
    [/data:text\/html/i, 'data-html-url'],
  ]
  const found = banned.filter(([pattern]) => pattern.test(squashed) || pattern.test(joined)).map(([, label]) => label)
  if (literalTags.length) found.push('tag-literal')
  return found
}
const importSpecs = source => {
  const bare = stripJsComments(source)
  const specs = [...bare.matchAll(/\b(?:from|import)\s*\(?\s*['"]([^'"]+)['"]/g)].map(m => m[1])
  if (/\bimport\s*\(\s*(?!['"])/.test(bare)) specs.push(null)
  return specs
}
const transitiveScripts = entries => {
  const seen = new Map(), violations = [], queue = [...entries]
  while (queue.length) {
    const rel = queue.shift()
    if (seen.has(rel)) continue
    const source = read('../site_official/public/' + rel)
    seen.set(rel, source)
    for (const spec of importSpecs(source)) {
      if (spec === null || !/^\.\.?\//.test(spec)) { violations.push(rel + ' 非相對匯入：' + spec); continue }
      queue.push(path.posix.normalize(path.posix.join(path.posix.dirname(rel), spec.split(/[?#]/)[0])))
    }
  }
  return { files: [...seen.keys()].sort(), sources: seen, violations }
}

test('#2105 官網 sub.css 載入頁恰釘：log 與 roadmap 的 link 與 script 清單連順序恰釘（home.css 在前、sub.css 在後），無內嵌 style、無 style 屬性、無 inline JS、載入腳本傳遞匯入不改樣式', () => {
  const links = [
    '<link rel="stylesheet" href="/home.css">', '<link rel="stylesheet" href="/sub.css">',
    '<link rel="icon" href="/img/logo.svg" type="image/svg+xml">', '<link rel="icon" href="/img/favicon-32.png" type="image/png" sizes="32x32">',
    '<link rel="apple-touch-icon" href="/img/apple-touch-icon.png">',
  ]
  for (const [page, script] of [['log.html', 'log'], ['roadmap.html', 'roadmap']]) {
    const html = read('../site_official/public/' + page)
    assert.deepEqual([...html.matchAll(/<link(?=[\s/>])(?:[^>"']|"[^"]*"|'[^']*')*>/gi)].map(m => m[0]), links, page + ' 的 link 清單與順序恰釘，加樣式表或對調 home/sub 都要更新這支守門')
    assert.deepEqual([...html.matchAll(/<script(?=[\s/>])(?:[^>"']|"[^"]*"|'[^']*')*>/gi)].map(m => m[0]), [`<script type="module" src="/timeline/${script}.mjs">`], page + ' 的 script 清單恰釘，加腳本改樣式要更新這支守門')
    assert.deepEqual(htmlViolations(html), [], page + ' 不准內嵌 style、style 屬性、on* 事件屬性、javascript: 網址或 srcdoc 繞過圓角守門')
    assert.ok(sheetLive(page, html, 'sub.css'), page + ' 的 sub.css 連結要是啟用中的 stylesheet（共用 sheetLive：rel 含 stylesheet 且非 alternate、無 disabled／integrity、media 缺省或 all／screen、href 解析後恰為 sub.css）')
    assert.ok(sheetLive(page, html, 'home.css'), page + ' 的 home.css 連結要是啟用中的 stylesheet（共用 sheetLive）')
  }
  for (const [fake, want] of [
    ['<link rel="alternate stylesheet" href="/sub.css">', false], ['<link rel="stylesheet" disabled href="/sub.css">', false], ['<link rel="stylesheet" media="print" href="/sub.css">', false],
    ['<link rel="stylesheet" integrity="sha384-x" href="/sub.css">', false], ['<link rel="stylesheet" type="text/plain" href="/sub.css">', false], ['<link rel="stylesheet" href="/other.css" href="/sub.css">', false],
    ['<!-- <link rel="stylesheet" href="/sub.css"> -->', false], ['<base href="https://evil.example/"><link rel="stylesheet" href="sub.css">', false], ['<template><link rel="stylesheet" href="/sub.css"></template>', false],
    ['<link rel="x\u00a0stylesheet" href="/sub.css">', false], ['<link rel="stylesheet" href="/sub.css.evil">', false], ['<link rel="stylesheet" href="/./sub.css">', true],
    ['<link rel="stylesheet" href="/sub&#46;css">', true], ['<link rel="stylesheet" media="print, screen" href="/sub.css">', true], ['<link rel="stylesheet" type="text/css" href="/sub.css">', true],
    ['<link rel="&Tab;stylesheet" href="/sub.css">', true],
  ]) assert.equal(sheetLive('log.html', fake, 'sub.css'), want, '共用 sheetLive 判定：' + fake)
  const html = read('../site_official/public/log.html')
  for (const evil of [
    '<style>.tag{border-radius:8px}</style>', '<style/>.tag{border-radius:8px}</style>',
    '<style >.tag{border-radius:8px}</style>', '<div title=">" style="border-radius:8px"></div>',
    "<div title='>' style='border-radius:8px'></div>", '<div title=">" style=border-radius:8px></div>',
    '<img src=x onerror="document.body.style.borderRadius=\'8px\'">', '<div title=">" onclick="x()"></div>',
    '<body onload=x()>', '<a href="javascript:document.body.style.borderRadius=\'8px\'">x</a>',
    '<a href="java&#115;cript:x()">x</a>', '<a href="jav&#x09;ascript:x()">x</a>',
    '<a href="  javascript:x()">x</a>', '<form action="javascript:x()"></form>',
    '<iframe srcdoc="<style>.tag{border-radius:8px}</style>"></iframe>', '<div data-x="border-radius:8px"></div>',
    '<base href="https://evil.example/">', '<!--><style>.tag{border-radius:8px}</style>',
    '<!---><style>.tag{border-radius:8px}</style>', '<!--><img src=x onerror="x()">',
    '<!---><div style="border-radius:8px"></div>', '<div title="<!--" style="border-radius:8px"></div><!-- -->',
    '<div title="<!--"></div><base href="https://evil.example/"><!-- -->', '<img title="<!--" src=x onerror="x()"><!-- -->',
    '<textarea><!--</textarea><style>.tag{border-radius:8px}</style><!-- -->', '<xmp><!--</xmp><style>.tag{border-radius:8px}</style><!-- -->',
    '<iframe><!--</iframe><style>.tag{border-radius:8px}</style><!-- -->', '<noembed><!--</noembed><style>.tag{border-radius:8px}</style><!-- -->',
    '<noframes><!--</noframes><style>.tag{border-radius:8px}</style><!-- -->', '<noscript><!--</noscript><style>.tag{border-radius:8px}</style><!-- -->',
    '<title><!--</title><style>.tag{border-radius:8px}</style><!-- -->', '<?x <!-- ?><style>.tag{border-radius:8px}</style><!-- -->',
    '<![CDATA[<!--]]><style>.tag{border-radius:8px}</style><!-- -->', '<!DOCTYPE html " <!-- "><style>.tag{border-radius:8px}</style><!-- -->',
    '<!DOCTYPE html PUBLIC "-//X//DTD <!--//EN" "sys"><style>.tag{border-radius:8px}</style><!-- -->',
    '<!DOCTYPE html [ <!ENTITY x "<!--"> ]><style>.tag{border-radius:8px}</style><!-- -->', '</! <!-- ><style>.tag{border-radius:8px}</style><!-- -->',
    '</ <!-- ><style>.tag{border-radius:8px}</style><!-- -->', '<svg><![CDATA[a>b <!-- ]]><style>.tag{border-radius:8px}</style><!-- --></svg>',
    '<math><![CDATA[a>b <!-- ]]><style>.tag{border-radius:8px}</style><!-- --></math>',
    '<svg><foreignObject><![CDATA[<!--]]><style>.tag{border-radius:8px}</style><!-- --></foreignObject></svg>',
    '<svg><p><![CDATA[<!--]]><style>.tag{border-radius:8px}</style><!-- --></svg>', '<svg/><![CDATA[<!--]]><style>.tag{border-radius:8px}</style><!-- -->',
    '<!-><style>.tag{border-radius:8px}</style><!-- -->',
    '<math><annotation-xml encoding="text/html"><![CDATA[<!--]]><style>.tag{border-radius:8px}</style><!-- --></annotation-xml></math>',
    '<svg><font color="red"><![CDATA[<!--]]><style>.tag{border-radius:8px}</style><!-- --></svg>',
    '<!DOCTYPE html PUBLIC "a><style>.tag{border-radius:8px}</style><!--" "sys">', '<!DOCTYPE html SYSTEM "a><img src=x onerror="x()"><!--">',
    "<!DOCTYPE html PUBLIC 'a><style>.tag{border-radius:8px}</style><!--' \"sys\">", "<!DOCTYPE html SYSTEM 'a><style>.tag{border-radius:8px}</style><!--'>",
    '<!DOCTYPE html PUBLIC "pub" "a><style>.tag{border-radius:8px}</style><!--">', '<svg><!DOCTYPE html PUBLIC "a><style>.tag{border-radius:8px}</style><!--" "sys"></svg>',
    '<!DOCTYPE html PUBLIC "a>b <!--><style>.tag{border-radius:8px}</style>', '<!DOCTYPE html PUBLIC "a><!-- --> b" "sys"><base href="https://evil.example/"><!-- -->',
  ]) assert.ok(htmlViolations(html + evil).length > 0, 'HTML 繞法要抓到：' + evil)
  for (const inert of [
    '<?x "a>b <!--" ?><style>.tag{border-radius:8px}</style><!-- -->', '<!foo "a>b <!--"><style>.tag{border-radius:8px}</style><!-- -->',
    '<!DOCTYPE html "a>b <!--"><style>.tag{border-radius:8px}</style><!-- -->',
    '<!DOCTYPE html [ <!ENTITY x "a>b <!--"> ]><style>.tag{border-radius:8px}</style><!-- -->',
    '<!DOCTYPE html SYSTEM "sys" "a>b <!--"><style>.tag{border-radius:8px}</style><!-- -->', '<!DOCTYPE html PUBLIC a>b <!--"><style>.tag{border-radius:8px}</style><!-- -->',
    '<!DOCTYPE html PUBLIC "a>b <!--" "sys"><style>.tag{border-radius:8px}</style><!-- -->', '<!DOCTYPE html SYSTEM "a>b <!--"><style>.tag{border-radius:8px}</style><!-- -->',
    "<!DOCTYPE html PUBLIC 'a>b <!--' \"sys\"><style>.tag{border-radius:8px}</style><!-- -->", '<!DOCTYPE html PUBLIC "pub" "a>b <!--"><style>.tag{border-radius:8px}</style><!-- -->',
    '<!doctype\thtml\npublic\t"a>b <!--"\n\'sys\'><style>.tag{border-radius:8px}</style><!-- -->',
    '<!DOCTYPEhtml PUBLIC "a>b <!--" "sys"><style>.tag{border-radius:8px}</style><!-- -->', '<!DOCTYPE PUBLIC "a>b <!--" "sys"><style>.tag{border-radius:8px}</style><!-- -->',
    '<!DOCTYPE html PUBLICX "a>b <!--"><style>.tag{border-radius:8px}</style><!-- -->',
    '<!DOCTYPE html PUBLIC "pub" junk "a>b <!--"><style>.tag{border-radius:8px}</style><!-- -->',
  ]) assert.deepEqual(htmlViolations(html + inert), [], 'doctype 識別字引號內 > 突然結束 doctype、其後 <!-- 註釋裡的標籤不是活的不誤殺：' + inert)
  assert.deepEqual(htmlViolations(html + '<!-- <style/>.tag{border-radius:8px}</style><img onerror=x()> -->'), [], '註釋裡的假標籤不誤殺')
  assert.deepEqual(htmlViolations(html + '<div title="a > b"></div>'), [], '引號內的 > 本身不誤殺')
  assert.deepEqual(htmlViolations(html + '<? <style>.tag{border-radius:8px}</style> ?>'), [], 'bogus comment 裡的假標籤不誤殺')
  assert.deepEqual(htmlViolations(html + '<svg><![CDATA[<style>.tag{border-radius:8px}</style>]]></svg>'), [], 'foreign CDATA 裡的假標籤不誤殺')
  assert.deepEqual(htmlViolations(html + '<plaintext><style>.tag{border-radius:8px}</style>'), [], 'plaintext 之後的文字不是活標籤不誤殺')
  const scripts = transitiveScripts(['timeline/log.mjs', 'timeline/roadmap.mjs'])
  assert.deepEqual(scripts.violations, [], '載入腳本只准相對匯入本機模組，外部或動態匯入要更新這支守門')
  assert.deepEqual(scripts.files, ['link/config.mjs', 'timeline/data.mjs', 'timeline/log.mjs', 'timeline/model.mjs', 'timeline/roadmap.mjs', 'timeline/view.mjs'], '傳遞匯入清單恰釘，加模組要更新這支守門')
  for (const [rel, source] of scripts.sources) assert.deepEqual(scriptViolations(source), [], rel + ' 不准用改樣式 API 繞過圓角守門')
  for (const evil of [
    "el.style.borderRadius = '8px'", "el.style.setProperty('border' + '-radius', '8px')",
    "el.style.setProperty(`border-${'radius'}`, '8px')", "document.adoptedStyleSheets = [sheet]",
    "const s = new CSSStyleSheet(); s.insertRule('.tag{border-radius:8px}')", "document.createElement('style')",
    "h('style', null, '.tag{border-radius:8px}')",
    "const t = 'style'; h(t)",
    "const t = 'li' + 'nk'; h(t)",
    "el.innerHTML = '<style>.tag{border-radius:8px}</style>'",
    "el['sty' + 'le'].borderRadius = '8px'",
    "el.setAttribute('st' + 'yle', 'border-radius:8px')",
    "el.setAttribute('onclick', 'x()')",
    "eval('el.style.borderRadius = 8')",
    "a.href = 'java' + 'script:x()'",
    "el.styl\\u0065.borderRadius = '8px'",
    "document.write('<style></style>')",
    "el.onclick = () => { el.style.borderRadius = '8px' }",
    "const a = document.createAttribute('onclick')",
    "new Worker('evil.js')",
    "new Function('el.style.borderRadius = 8')()",
    "document.createElement('script')",
    "h('script', { src: 'evil.js' })",
    "const t = 'scr' + 'ipt'; h(t)",
    "document.createElementNS('http://www.w3.org/1999/xhtml', 'script')",
    "h('iframe', { srcdoc: '<link rel=stylesheet href=evil.css>' })",
    "h('base', { href: 'https://evil.example/' })",
    "document.createElement('base')",
    "el.setAttribute('srcdoc', '<p>x</p>')",
    "el.srcdoc = '<p>x</p>'",
    "document.createElement(`scr${'ipt'}`)",
    "document.createElementNS('a,b', 'script')",
    "const o = { tag: 'script' }; document.createElement(o.tag)",
    "const t = ok ? 'base' : 'div'; h(t)",
    "function t() { return 'iframe' } h(t())",
    "h('scr' + ('ipt'), { src: 'evil.js' })",
    "el.setAttribute('src' + ('doc'), '<p>x</p>')",
    "h('ba' + ('se'), { href: 'https://evil.example/' })",
    "document.querySelector('base[href]').href = 'https://evil.example/'",
    "document.querySelector('iframe[src]').src = 'https://evil.example/'",
    "const t = 'script'.slice(0); h(t)",
    "const t = 'script' || 'div'; h(t)",
    "const t = 'base' ?? 'div'; h(t)",
    "const t = 'iframe'.toString(); h(t)",
    "const t = 'link' && 'link'; h(t)",
    "h(String.raw`scr${'ipt'}`)",
    "const t = String.raw`style`; h(t)",
    "const t = tag`base`; h(t)",
    "const t = 'SCRIPT'.slice(0); h(t)",
    "const t = 'scr' + 'ipt'.slice(0); h(t)",
    "const t = ('scr' + 'ipt') || 'div'; h(t)",
    "const t = `${'scr'}ipt`; h(t)",
    "const t = typeof 'script'; h(t)",
  ]) assert.ok(scriptViolations(evil).length > 0, '腳本繞法要抓到：' + evil)
  assert.deepEqual(scriptViolations('// javascript: 與 style 只在註釋裡\nconst s = "stylesheet"'), [], '註釋與 stylesheet 字面不誤殺')
  assert.deepEqual(scriptViolations("// 'script' 只在註釋裡\nconst s = 'rawscript'; const t = 'scripts'"), [], '註釋裡的標籤字面與相近字面不誤殺')
  assert.deepEqual(importSpecs("import x from 'https://evil.example/x.mjs'"), ['https://evil.example/x.mjs'], '外部匯入要被列出並擋下')
  assert.deepEqual(importSpecs('const m = await import(name)'), [null], '動態匯入變數要被列出並擋下')
})

test('#2105 官網 sub.css 圓角掃描規則：加宣告、改值、刪宣告、搬選擇器、廠商前綴、角落長寫、clip-path、corner-shape、all 重置、var 間接、token 用處、@import、@property、定義 --radius-1、跳脫屬性名都抓得到，註釋與字串裡的假宣告不誤殺', () => {
  const css = read(CSS_REL)
  const drift = mutated => assert.notDeepEqual(measure(mutated), EXPECTED)
  drift(css + '\n.evil{border-radius:8px}\n')
  drift(css.replace('border-radius:99px', 'border-radius:98px'))
  drift(css.replace('border-radius:2px;', ''))
  drift(css.replace('.tag{', '.tagx{'))
  drift(css + '\n.evil{-webkit-border-radius:8px}\n')
  drift(css + '\n.evil{border-top-left-radius:8px}\n')
  drift(css + '\n.evil{clip-path:inset(0 round 8px)}\n')
  drift(css + '\n.evil{border-radius:var(--r)}\n')
  drift(css + '\n:root{--r:8px}\n.evil{border-radius:var(--r)}\n')
  drift(css.replace('border-radius:99px', 'border-radius:var(--radius-1)'))
  drift('@import "evil.css";\n' + css)
  drift(css + '\n@property --radius-1{syntax:"<length>";inherits:false;initial-value:8px}\n')
  drift(css + '\n:root{--radius-1:8px}\n')
  drift(css + '\n.evil{border\\-radius:8px}\n')
  drift(css + '\n.evil{BORDER-RADIUS:8px}\n')
  drift(css.replace('border-radius:50%', 'border-radius:49%'))
  drift(css + '\n.tag{corner-shape:squircle}\n')
  drift(css + '\n.tag{corner-top-left-shape:bevel}\n')
  drift(css + '\n.tag{all:unset}\n')
  drift(css + '\n.tag{all:revert}\n')
  assert.deepEqual(measure(css + '\n/* .evil{border-radius:8px} */\n'), EXPECTED, '註釋裡的假宣告不算')
  assert.deepEqual(measure(css + '\n.evil{content:"border-radius:8px"}\n'), EXPECTED, '字串裡的假宣告不算')
})

const EXACT_IMPORTS = [
  "import { radiusDefinitions, scanRadius, tokenPropertyRegistrations } from '../helpers/token-radius-scan-2105.mjs'",
  "import { maskCommentsAndStrings } from '../helpers/token-spacing-relogin-drawer-scan-2105.mjs'",
  "import { boundNames, lexJs } from '../helpers/js-import-guard-2105.mjs'",
  "import { sheetLive } from '../helpers/sheet-live-2105.mjs'",
]
const BANNED_NAMES = ['radiusDefinitions', 'scanRadius', 'tokenPropertyRegistrations', 'maskCommentsAndStrings', 'boundNames', 'lexJs', 'measure', 'radiusRules', 'EXPECTED', 'htmlViolations', 'scriptViolations', 'transitiveScripts', 'tagAttrs', 'decodeEntities', 'importSpecs', 'stripJsComments', 'stripHtmlComments', 'sheetLive', 'subCssRefs', 'decodeRefs', 'siteFiles']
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

test('#2105 官網 sub.css 守門掃描器只有一份：匯入行完整釘住且不准本地遮蔽，假匯入藏在註釋也不算', () => {
  const self = read('test/ui/token-radius-site-official-sub-2105.test.mjs')
  const own = importViolations(self).filter(v => !/^local redefinition: (measure|radiusRules|EXPECTED|htmlViolations|scriptViolations|transitiveScripts|tagAttrs|decodeEntities|importSpecs|stripJsComments|stripHtmlComments|subCssRefs|decodeRefs|siteFiles)$/.test(v))
  assert.deepEqual(own, [])
  for (const name of ['scanRadius', 'maskCommentsAndStrings', 'boundNames', 'sheetLive']) {
    assert.ok(importViolations(self + `\nconst ${name} = evil\n`).length > 0, `本地遮蔽 ${name} 要抓到`)
  }
  const faked = self.replace(EXACT_IMPORTS[0], `/* ${EXACT_IMPORTS[0]} */`)
  assert.ok(importViolations(faked).some(v => v.startsWith('missing exact import')), '註釋裡的假匯入不算')
  const defCount = (source, name) => (lexJs(source).masked.match(new RegExp('\\b(?:const|let|var|function|class)\\s+' + name + '\\b|[{[(,]\\s*(?:\\.\\.\\.)?' + name + '\\s*[:=,})]|(?<![\\w$.])' + name + '\\s*(?:=>|=(?![=>]))', 'g')) ?? []).length
  for (const name of ['subCssRefs', 'decodeRefs', 'siteFiles']) {
    assert.equal(defCount(self, name), 1, name + ' 只能定義一次，本地遮蔽不准被 own 過濾放行')
    for (const shadow of [`\nconst ${name} = evil\n`, `\nconst { ${name} } = evil\n`, `\nconst f = (${name}) => evil\n`, `\n${name} = evil\n`]) assert.equal(defCount(self + shadow, name), 2, name + ' 遮蔽要抓到：' + shadow.trim())
  }
})

const NAMED_REFS = { period: '.', sol: '/', bsol: '\\', colon: ':', percnt: '%', hyphen: '-', Tab: '\t', NewLine: '\n', amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }
const decodeRefs = text => {
  const chr = cp => cp <= 0x10ffff ? String.fromCodePoint(cp) : '�'
  let out = text
  for (let i = 0; i < 3; i++) out = out.replace(/%([0-9a-fA-F]{2})/g, (_, hex) => chr(parseInt(hex, 16)))
    .replace(/&#x([0-9a-fA-F]+);?/gi, (_, hex) => chr(parseInt(hex, 16))).replace(/&#(\d+);?/g, (_, dec) => chr(Number(dec)))
    .replace(/&(period|sol|bsol|colon|percnt|hyphen|Tab|NewLine|amp|lt|gt|quot|apos);/g, (_, named) => NAMED_REFS[named])
    .replace(/\\u\{([0-9a-fA-F]+)\}/g, (_, hex) => chr(parseInt(hex, 16))).replace(/\\u([0-9a-fA-F]{4})/g, (_, hex) => chr(parseInt(hex, 16)))
    .replace(/\\x([0-9a-fA-F]{2})/g, (_, hex) => chr(parseInt(hex, 16)))
    .replace(/\\([0-9a-fA-F]{1,6})[ \t\n\r\f]?/g, (_, hex) => chr(parseInt(hex, 16))).replace(/\\([\s\S])/g, '$1')
  return out
}
const subCssRefs = files => Object.entries(files)
  .filter(([, text]) => /sub\.css/i.test(decodeRefs(text).replace(/['"`+$\s{}()\[\],;]/g, '')))
  .map(([rel]) => rel).sort()
const siteFiles = base => Object.fromEntries(fs.readdirSync(base, { recursive: true })
  .filter(rel => fs.statSync(path.join(base, rel)).isFile())
  .map(rel => [rel.split(path.sep).join('/'), fs.readFileSync(path.join(base, rel), 'utf8')]))

test('#2105 官網 sub.css 引用清單恰釘：site_official/public 全檔（不挑副檔名）只有 log 與 roadmap 提及 sub.css，編碼／跳脫／拼接引用都要更新這支守門', () => {
  const files = siteFiles(path.join(root, '../site_official/public'))
  assert.deepEqual(subCssRefs(files), ['log.html', 'roadmap.html'], 'sub.css 引用清單恰釘，新增載入頁要一併納入載入頁守門')
  for (const evil of [
    { 'index.html': '<link rel="stylesheet" href="/sub.css">' }, { 'home.css': '@import "sub.css";' },
    { 'timeline/view.mjs': "const href = 'sub' + '.css'" }, { 'privacy.html': '<link rel="stylesheet" href="/sub&#46;css">' },
    { 'style.css': '@import url(sub%2ecss);' }, { 'style.css': '@import "sub\\.css";' },
    { 'privacy.html': '<link rel="stylesheet" href="/sub&period;css">' }, { 'style.css': '@import "sub\\2e css";' },
    { 'timeline/data.mjs': 'const href = `${"sub"}.css`' }, { 'timeline/data.mjs': 'const href = `sub${".css"}`' },
    { 'privacy.html': '<link rel="stylesheet" href="/&#115;ub.css">' }, { 'privacy.html': '<link rel="stylesheet" href="/%73ub.css">' },
    { 'style.css': '@import "\\73ub.css";' }, { 'style.css': '@import "\\000073ub.css";' },
    { 'timeline/data.mjs': 'const href = "\\u0073ub.css"' }, { 'timeline/data.mjs': 'const href = "\\x73ub.css"' },
    { 'timeline/data.mjs': 'const href = "\\u{73}ub.css"' }, { 'privacy.html': '<link rel="stylesheet" href="/&percnt;73ub.css">' },
    { 'privacy.html': '<link rel="stylesheet" href="/%2573ub.css">' }, { 'index.HTML': '<link rel="stylesheet" href="/SUB.CSS">' }, { 'timeline/data.mjs': "const href = ['sub', '.css'].join('')" },
  ]) assert.ok(subCssRefs({ ...files, ...evil }).length > 2, '新增引用要抓到：' + JSON.stringify(evil))
  assert.deepEqual(subCssRefs({ 'index.html': '<link rel="stylesheet" href="/home.css">' }), [], '只提 home.css 不誤殺')
  const tmp = fs.mkdtempSync(path.join(root, 'test/.tmp-sub-refs-'))
  try {
    for (const rel of ['evil.HTML', 'evil.json', 'evil.svg', 'evil.txt', 'evil']) fs.writeFileSync(path.join(tmp, rel), '<link href="/sub&period;css">')
    assert.deepEqual(subCssRefs(siteFiles(tmp)), ['evil', 'evil.HTML', 'evil.json', 'evil.svg', 'evil.txt'], '不挑副檔名與大小寫，全檔都掃')
  } finally { fs.rmSync(tmp, { recursive: true, force: true }) }
})
