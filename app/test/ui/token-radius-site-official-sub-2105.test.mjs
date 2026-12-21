import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { radiusDefinitions, scanRadius, tokenPropertyRegistrations } from '../helpers/token-radius-scan-2105.mjs'
import { maskCommentsAndStrings } from '../helpers/token-spacing-relogin-drawer-scan-2105.mjs'
import { boundNames, lexJs } from '../helpers/js-import-guard-2105.mjs'
import { sheetLive } from '../helpers/sheet-live-2105.mjs'
import { foldRefs } from '../helpers/const-fold-2105.mjs'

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
      const frame = stack.pop(); if (frame) { const decls = scanRadius(bare.slice(frame.bodyStart, i)).radius
        if (decls.length && !frame.selector.startsWith('@')) rules.push([stack.map(f => f.selector).join(' > '), frame.selector, decls.map(d => [d.prop, d.value])])
      }
      start = i + 1 } else if (bare[i] === ';' && stack.length === 0) start = i + 1
  }
  return rules
}

function measure(css) {
  const found = scanRadius(css), bare = maskCommentsAndStrings(css), plain = unescapeCss(bare)
  return {
    decls: found.radius.map(d => [d.prop, d.value]), px: found.px.map(d => [d.prop, d.px]), exact: found.exact.length,
    tokenUses: found.tokenUses, rules: radiusRules(css), imports: [...plain.matchAll(/@import(?![\w-])/gi)].length,
    customPropDefs: [...plain.matchAll(/(?:^|[;{])[ \t\n\r\f]*(--[\w\u0080-\uFFFF-]+)[ \t\n\r\f]*:/g)].map(m => m[1]), radiusDefs: radiusDefinitions(css), registrations: tokenPropertyRegistrations(css),
    radiusVarRefs: found.radius.flatMap(d => [...unescapeCss(d.value).matchAll(/(?<![\w-])var\([ \t\n\r\f]*(--[\w\u0080-\uFFFF-]+)/gi)].map(m => m[1])), cornerShapes: [...plain.matchAll(/(?:^|[;{}])[ \t\n\r\f]*((?:-[a-z0-9_-]+-)?corner(?:-[a-z0-9_-]+)*-shape)[ \t\n\r\f]*:([^;}]+)/gi)].map(m => [m[1].toLowerCase(), m[2].trim()]), allDecls: [...plain.matchAll(/(?:^|[;{}])[ \t\n\r\f]*all[ \t\n\r\f]*:([^;}]+)/gi)].map(m => m[1].trim()),
  }
}

const EXPECTED = {
  decls: [
    ['border-radius', '99px'], ['border-radius', '16px'], ['border-radius', '16px'], ['border-radius', '99px'], ['border-radius', '99px'], ['border-radius', '99px'], ['border-radius', '16px'], ['border-radius', '16px'], ['border-radius', '2px'], ['border-radius', '50%'], ['border-radius', '99px'],
  ],
  px: [
    ['border-radius', '99px'], ['border-radius', '16px'], ['border-radius', '16px'], ['border-radius', '99px'], ['border-radius', '99px'], ['border-radius', '99px'], ['border-radius', '16px'], ['border-radius', '16px'], ['border-radius', '2px'], ['border-radius', '99px'],
  ],
  exact: 0, tokenUses: 0,
  rules: [
    ['', '.tag', [['border-radius', '99px']]], ['', '.glass', [['border-radius', '16px']]], ['', '.ms li', [['border-radius', '16px']]], ['', '.ms em', [['border-radius', '99px']]],
    ['', '.status', [['border-radius', '99px']]], ['', '.st', [['border-radius', '99px']]], ['', '.table-wrap', [['border-radius', '16px']]], ['@media (max-width:760px)', '.matrix tbody tr', [['border-radius', '16px']]],
    ['', '.tl::before', [['border-radius', '2px']]], ['', '.tl-dot', [['border-radius', '50%']]], ['', '.tl-kind', [['border-radius', '99px']]],
  ],
  imports: 0, customPropDefs: [], radiusDefs: [],
  registrations: [],
  radiusVarRefs: [], cornerShapes: [], allDecls: [],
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
const tagAttrs = tag => { const inner = tag.replace(/^<\/?[a-zA-Z][\w:-]*/, '').replace(/\/?>$/, ''); return [...inner.matchAll(/([^\s"'`=<>\\/]+)(?:[ \t\n\r\f]*=[ \t\n\r\f]*(?:"([^"]*)"|'([^']*)'|([^\s"'`=<>]+)))?/g)]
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
const htmlViolations = html => { const bare = stripHtmlComments(html); const violations = []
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
const scriptViolations = source => { const bare = stripJsComments(source)
    .replace(/\\u\{([0-9a-fA-F]+)\}|\\u([0-9a-fA-F]{4})|\\x([0-9a-fA-F]{2})/g, (_, braced, plain, hex) => String.fromCodePoint(parseInt(braced ?? plain ?? hex, 16)))
  const squashed = bare.replace(/\$\{/g, '').replace(/['"`+\\\s}]/g, '')
  const literalTags = [...bare.matchAll(/'([^'\\\n]*)'|"([^"\\\n]*)"|`([^`]*)`/g)]
    .map(m => (m[1] ?? m[2] ?? m[3]).replace(/\$\{[ \t\n\r\f]*(['"])([^'"]*)\1[ \t\n\r\f]*\}/g, '$2'))
    .filter(value => ['style', 'link', 'script', 'base', 'iframe'].includes(value.toLowerCase()))
  let joined = squashed
  for (let prev = ''; prev !== joined; ) { prev = joined; joined = joined.replace(/\(([a-zA-Z]+)\)/g, '$1') }
  const banned = [
    [/\bstyle\b/i, 'style-word'], [/\bsetProperty\s*\(/, 'setProperty'], [/\bcssText\b/, 'cssText'],
    [/\badoptedStyleSheets\b/, 'adoptedStyleSheets'], [/\bCSSStyleSheet\b/, 'CSSStyleSheet'], [/\binsertRule\s*\(/, 'insertRule'],
    [/\bstyleSheets\b/, 'styleSheets'], [/\binnerHTML\b/, 'innerHTML'], [/\bouterHTML\b/, 'outerHTML'],
    [/\binsertAdjacentHTML\s*\(/, 'insertAdjacentHTML'], [/\bdocument\s*\.\s*write/, 'document-write'], [/\beval\s*\(/, 'eval'],
    [/Function\s*\(/, 'Function'], [/border-?radius/i, 'border-radius'], [/corner-?shape/i, 'corner-shape'],
    [/javascript\s*:/i, 'javascript-url'], [/(?:createElement(?:NS)?|\bh)\s*\(\s*(?:style|link|script|base|iframe)\b/i, 'create-style-or-link-element'], [/createElementNS\s*\([^)]*,\s*(?:style|link|script|base|iframe)\b/i, 'create-element-ns'],
    [/\bsrcdoc\b/i, 'srcdoc'], [/(?:^|[=(:,[?:;{}!~\-*%&|^<>]|\.\.\.|return|case|typeof|void|delete|yield|await|throw|else|do|instanceof)(?:link|script|base|iframe)(?=[,;)\]}:\[.|&?=!<>\-*%^~]|$)/i, 'link-tag-literal'], [/(?:setAttribute(?:NS)?|createAttribute(?:NS)?)\s*\([^)]*\bon[a-z]+\b/i, 'setAttribute-handler'],
    [/\bon[a-z]+\s*=/i, 'handler-assignment'], [/Worker\s*\(/, 'Worker'], [/data:text\/html/i, 'data-html-url'],
  ]
  const found = banned.filter(([pattern]) => pattern.test(squashed) || pattern.test(joined)).map(([, label]) => label); if (literalTags.length) found.push('tag-literal'); return found
}
const importSpecs = source => { const bare = stripJsComments(source)
  const specs = [...bare.matchAll(/\b(?:from|import)\s*\(?\s*['"]([^'"]+)['"]/g)].map(m => m[1])
  if (/\bimport\s*\(\s*(?!['"])/.test(bare)) specs.push(null)
  return specs
}
const transitiveScripts = entries => {
  const seen = new Map(), violations = [], queue = [...entries]; while (queue.length) {
    const rel = queue.shift()
    if (seen.has(rel)) continue
    const source = read('../site_official/public/' + rel); seen.set(rel, source)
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
    ['<link rel="alternate stylesheet" href="/sub.css">', false], ['<link rel="stylesheet" disabled href="/sub.css">', false], ['<link rel="stylesheet" media="print" href="/sub.css">', false], ['<link rel="stylesheet" integrity="sha384-x" href="/sub.css">', false], ['<link rel="stylesheet" type="text/plain" href="/sub.css">', false], ['<link rel="stylesheet" href="/other.css" href="/sub.css">', false], ['<!-- <link rel="stylesheet" href="/sub.css"> -->', false], ['<base href="https://evil.example/"><link rel="stylesheet" href="sub.css">', false], ['<template><link rel="stylesheet" href="/sub.css"></template>', false], ['<link rel="x\u00a0stylesheet" href="/sub.css">', false], ['<link rel="stylesheet" href="/sub.css.evil">', false], ['<link rel="stylesheet" href="/./sub.css">', true], ['<link rel="stylesheet" href="/sub&#46;css">', true], ['<link rel="stylesheet" media="print, screen" href="/sub.css">', true], ['<link rel="stylesheet" type="text/css" href="/sub.css">', true], ['<link rel="&Tab;stylesheet" href="/sub.css">', true],
  ]) assert.equal(sheetLive('log.html', fake, 'sub.css'), want, '共用 sheetLive 判定：' + fake)
  const html = read('../site_official/public/log.html')
  for (const evil of [
    '<style>.tag{border-radius:8px}</style>', '<style/>.tag{border-radius:8px}</style>', '<style >.tag{border-radius:8px}</style>', '<div title=">" style="border-radius:8px"></div>', "<div title='>' style='border-radius:8px'></div>", '<div title=">" style=border-radius:8px></div>', '<img src=x onerror="document.body.style.borderRadius=\'8px\'">', '<div title=">" onclick="x()"></div>', '<body onload=x()>', '<a href="javascript:document.body.style.borderRadius=\'8px\'">x</a>', '<a href="java&#115;cript:x()">x</a>', '<a href="jav&#x09;ascript:x()">x</a>', '<a href="  javascript:x()">x</a>', '<form action="javascript:x()"></form>', '<iframe srcdoc="<style>.tag{border-radius:8px}</style>"></iframe>', '<div data-x="border-radius:8px"></div>',
    '<base href="https://evil.example/">', '<!--><style>.tag{border-radius:8px}</style>', '<!---><style>.tag{border-radius:8px}</style>', '<!--><img src=x onerror="x()">', '<!---><div style="border-radius:8px"></div>', '<div title="<!--" style="border-radius:8px"></div><!-- -->', '<div title="<!--"></div><base href="https://evil.example/"><!-- -->', '<img title="<!--" src=x onerror="x()"><!-- -->', '<textarea><!--</textarea><style>.tag{border-radius:8px}</style><!-- -->', '<xmp><!--</xmp><style>.tag{border-radius:8px}</style><!-- -->', '<iframe><!--</iframe><style>.tag{border-radius:8px}</style><!-- -->', '<noembed><!--</noembed><style>.tag{border-radius:8px}</style><!-- -->', '<noframes><!--</noframes><style>.tag{border-radius:8px}</style><!-- -->', '<noscript><!--</noscript><style>.tag{border-radius:8px}</style><!-- -->', '<title><!--</title><style>.tag{border-radius:8px}</style><!-- -->', '<?x <!-- ?><style>.tag{border-radius:8px}</style><!-- -->',
    '<![CDATA[<!--]]><style>.tag{border-radius:8px}</style><!-- -->', '<!DOCTYPE html " <!-- "><style>.tag{border-radius:8px}</style><!-- -->', '<!DOCTYPE html PUBLIC "-//X//DTD <!--//EN" "sys"><style>.tag{border-radius:8px}</style><!-- -->', '<!DOCTYPE html [ <!ENTITY x "<!--"> ]><style>.tag{border-radius:8px}</style><!-- -->', '</! <!-- ><style>.tag{border-radius:8px}</style><!-- -->', '</ <!-- ><style>.tag{border-radius:8px}</style><!-- -->', '<svg><![CDATA[a>b <!-- ]]><style>.tag{border-radius:8px}</style><!-- --></svg>', '<math><![CDATA[a>b <!-- ]]><style>.tag{border-radius:8px}</style><!-- --></math>', '<svg><foreignObject><![CDATA[<!--]]><style>.tag{border-radius:8px}</style><!-- --></foreignObject></svg>', '<svg><p><![CDATA[<!--]]><style>.tag{border-radius:8px}</style><!-- --></svg>', '<svg/><![CDATA[<!--]]><style>.tag{border-radius:8px}</style><!-- -->', '<!-><style>.tag{border-radius:8px}</style><!-- -->',
    '<math><annotation-xml encoding="text/html"><![CDATA[<!--]]><style>.tag{border-radius:8px}</style><!-- --></annotation-xml></math>', '<svg><font color="red"><![CDATA[<!--]]><style>.tag{border-radius:8px}</style><!-- --></svg>', '<!DOCTYPE html PUBLIC "a><style>.tag{border-radius:8px}</style><!--" "sys">', '<!DOCTYPE html SYSTEM "a><img src=x onerror="x()"><!--">', "<!DOCTYPE html PUBLIC 'a><style>.tag{border-radius:8px}</style><!--' \"sys\">", "<!DOCTYPE html SYSTEM 'a><style>.tag{border-radius:8px}</style><!--'>", '<!DOCTYPE html PUBLIC "pub" "a><style>.tag{border-radius:8px}</style><!--">', '<svg><!DOCTYPE html PUBLIC "a><style>.tag{border-radius:8px}</style><!--" "sys"></svg>', '<!DOCTYPE html PUBLIC "a>b <!--><style>.tag{border-radius:8px}</style>', '<!DOCTYPE html PUBLIC "a><!-- --> b" "sys"><base href="https://evil.example/"><!-- -->',
  ]) assert.ok(htmlViolations(html + evil).length > 0, 'HTML 繞法要抓到：' + evil)
  for (const inert of [
    '<?x "a>b <!--" ?><style>.tag{border-radius:8px}</style><!-- -->', '<!foo "a>b <!--"><style>.tag{border-radius:8px}</style><!-- -->', '<!DOCTYPE html "a>b <!--"><style>.tag{border-radius:8px}</style><!-- -->', '<!DOCTYPE html [ <!ENTITY x "a>b <!--"> ]><style>.tag{border-radius:8px}</style><!-- -->', '<!DOCTYPE html SYSTEM "sys" "a>b <!--"><style>.tag{border-radius:8px}</style><!-- -->', '<!DOCTYPE html PUBLIC a>b <!--"><style>.tag{border-radius:8px}</style><!-- -->', '<!DOCTYPE html PUBLIC "a>b <!--" "sys"><style>.tag{border-radius:8px}</style><!-- -->', '<!DOCTYPE html SYSTEM "a>b <!--"><style>.tag{border-radius:8px}</style><!-- -->', "<!DOCTYPE html PUBLIC 'a>b <!--' \"sys\"><style>.tag{border-radius:8px}</style><!-- -->", '<!DOCTYPE html PUBLIC "pub" "a>b <!--"><style>.tag{border-radius:8px}</style><!-- -->', '<!doctype\thtml\npublic\t"a>b <!--"\n\'sys\'><style>.tag{border-radius:8px}</style><!-- -->', '<!DOCTYPEhtml PUBLIC "a>b <!--" "sys"><style>.tag{border-radius:8px}</style><!-- -->', '<!DOCTYPE PUBLIC "a>b <!--" "sys"><style>.tag{border-radius:8px}</style><!-- -->',
    '<!DOCTYPE html PUBLICX "a>b <!--"><style>.tag{border-radius:8px}</style><!-- -->', '<!DOCTYPE html PUBLIC "pub" junk "a>b <!--"><style>.tag{border-radius:8px}</style><!-- -->',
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
    "el.style.borderRadius = '8px'", "el.style.setProperty('border' + '-radius', '8px')", "el.style.setProperty(`border-${'radius'}`, '8px')", "document.adoptedStyleSheets = [sheet]", "const s = new CSSStyleSheet(); s.insertRule('.tag{border-radius:8px}')", "document.createElement('style')", "h('style', null, '.tag{border-radius:8px}')", "const t = 'style'; h(t)", "const t = 'li' + 'nk'; h(t)", "el.innerHTML = '<style>.tag{border-radius:8px}</style>'", "el['sty' + 'le'].borderRadius = '8px'",
    "el.setAttribute('st' + 'yle', 'border-radius:8px')", "el.setAttribute('onclick', 'x()')", "eval('el.style.borderRadius = 8')", "a.href = 'java' + 'script:x()'", "el.styl\\u0065.borderRadius = '8px'", "document.write('<style></style>')", "el.onclick = () => { el.style.borderRadius = '8px' }", "const a = document.createAttribute('onclick')",
    "new Worker('evil.js')", "new Function('el.style.borderRadius = 8')()", "document.createElement('script')", "h('script', { src: 'evil.js' })", "const t = 'scr' + 'ipt'; h(t)", "document.createElementNS('http://www.w3.org/1999/xhtml', 'script')", "h('iframe', { srcdoc: '<link rel=stylesheet href=evil.css>' })", "h('base', { href: 'https://evil.example/' })",
    "document.createElement('base')", "el.setAttribute('srcdoc', '<p>x</p>')", "el.srcdoc = '<p>x</p>'", "document.createElement(`scr${'ipt'}`)", "document.createElementNS('a,b', 'script')", "const o = { tag: 'script' }; document.createElement(o.tag)", "const t = ok ? 'base' : 'div'; h(t)", "function t() { return 'iframe' } h(t())",
    "h('scr' + ('ipt'), { src: 'evil.js' })", "el.setAttribute('src' + ('doc'), '<p>x</p>')", "h('ba' + ('se'), { href: 'https://evil.example/' })", "document.querySelector('base[href]').href = 'https://evil.example/'", "document.querySelector('iframe[src]').src = 'https://evil.example/'", "const t = 'script'.slice(0); h(t)", "const t = 'script' || 'div'; h(t)", "const t = 'base' ?? 'div'; h(t)",
    "const t = 'iframe'.toString(); h(t)", "const t = 'link' && 'link'; h(t)", "h(String.raw`scr${'ipt'}`)", "const t = String.raw`style`; h(t)", "const t = tag`base`; h(t)", "const t = 'SCRIPT'.slice(0); h(t)", "const t = 'scr' + 'ipt'.slice(0); h(t)", "const t = ('scr' + 'ipt') || 'div'; h(t)",
    "const t = `${'scr'}ipt`; h(t)", "const t = typeof 'script'; h(t)",
  ]) assert.ok(scriptViolations(evil).length > 0, '腳本繞法要抓到：' + evil)
  assert.deepEqual(scriptViolations('// javascript: 與 style 只在註釋裡\nconst s = "stylesheet"'), [], '註釋與 stylesheet 字面不誤殺')
  assert.deepEqual(scriptViolations("// 'script' 只在註釋裡\nconst s = 'rawscript'; const t = 'scripts'"), [], '註釋裡的標籤字面與相近字面不誤殺')
  assert.deepEqual(importSpecs("import x from 'https://evil.example/x.mjs'"), ['https://evil.example/x.mjs'], '外部匯入要被列出並擋下')
  assert.deepEqual(importSpecs('const m = await import(name)'), [null], '動態匯入變數要被列出並擋下')
})

test('#2105 官網 sub.css 圓角掃描規則：加宣告、改值、刪宣告、搬選擇器、廠商前綴、角落長寫、clip-path、corner-shape、all 重置、var 間接、token 用處、@import、@property、定義 --radius-1、跳脫屬性名都抓得到，註釋與字串裡的假宣告不誤殺', () => {
  const css = read(CSS_REL)
  const drift = mutated => assert.notDeepEqual(measure(mutated), EXPECTED)
  drift(css + '\n.evil{border-radius:8px}\n'); drift(css.replace('border-radius:99px', 'border-radius:98px')); drift(css.replace('border-radius:2px;', ''))
  drift(css.replace('.tag{', '.tagx{')); drift(css + '\n.evil{-webkit-border-radius:8px}\n'); drift(css + '\n.evil{border-top-left-radius:8px}\n')
  drift(css + '\n.evil{clip-path:inset(0 round 8px)}\n'); drift(css + '\n.evil{border-radius:var(--r)}\n'); drift(css + '\n:root{--r:8px}\n.evil{border-radius:var(--r)}\n')
  drift(css.replace('border-radius:99px', 'border-radius:var(--radius-1)')); drift('@import "evil.css";\n' + css); drift(css + '\n@property --radius-1{syntax:"<length>";inherits:false;initial-value:8px}\n')
  drift(css + '\n:root{--radius-1:8px}\n'); drift(css + '\n.evil{border\\-radius:8px}\n'); drift(css + '\n.evil{BORDER-RADIUS:8px}\n')
  drift(css.replace('border-radius:50%', 'border-radius:49%')); drift(css + '\n.tag{corner-shape:squircle}\n'); drift(css + '\n.tag{corner-top-left-shape:bevel}\n')
  drift(css + '\n.tag{all:unset}\n'); drift(css + '\n.tag{all:revert}\n')
  assert.deepEqual(measure(css + '\n/* .evil{border-radius:8px} */\n'), EXPECTED, '註釋裡的假宣告不算')
  assert.deepEqual(measure(css + '\n.evil{content:"border-radius:8px"}\n'), EXPECTED, '字串裡的假宣告不算')
})

const EXACT_IMPORTS = [
  "import { radiusDefinitions, scanRadius, tokenPropertyRegistrations } from '../helpers/token-radius-scan-2105.mjs'",
  "import { maskCommentsAndStrings } from '../helpers/token-spacing-relogin-drawer-scan-2105.mjs'",
  "import { boundNames, lexJs } from '../helpers/js-import-guard-2105.mjs'",
  "import { sheetLive } from '../helpers/sheet-live-2105.mjs'",
  "import { foldRefs } from '../helpers/const-fold-2105.mjs'",
]
const BANNED_NAMES = ['radiusDefinitions', 'scanRadius', 'tokenPropertyRegistrations', 'maskCommentsAndStrings', 'boundNames', 'lexJs', 'measure', 'radiusRules', 'EXPECTED', 'htmlViolations', 'scriptViolations', 'transitiveScripts', 'tagAttrs', 'decodeEntities', 'importSpecs', 'stripJsComments', 'stripHtmlComments', 'sheetLive', 'subCssRefs', 'siteFiles', 'foldRefs', 'decodeText']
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
  const own = importViolations(self).filter(v => !/^local redefinition: (measure|radiusRules|EXPECTED|htmlViolations|scriptViolations|transitiveScripts|tagAttrs|decodeEntities|importSpecs|stripJsComments|stripHtmlComments|subCssRefs|siteFiles|decodeText)$/.test(v))
  assert.deepEqual(own, [])
  for (const name of ['scanRadius', 'maskCommentsAndStrings', 'boundNames', 'sheetLive', 'foldRefs']) {
    assert.ok(importViolations(self + `\nconst ${name} = evil\n`).length > 0, `本地遮蔽 ${name} 要抓到`)
  }
  const faked = self.replace(EXACT_IMPORTS[0], `/* ${EXACT_IMPORTS[0]} */`)
  assert.ok(importViolations(faked).some(v => v.startsWith('missing exact import')), '註釋裡的假匯入不算')
  for (const name of ['subCssRefs', 'siteFiles', 'foldRefs', 'decodeText']) {
    const stripped = self.split('\n').filter(line => !new RegExp('^(?:const|function) ' + name + '\\b').test(line) && !new RegExp('^import .*\\{[^}]*\\b' + name + '\\b').test(line)).join('\n')
    const shadowed = src => boundNames(lexJs(src).tokens).has(name) || new RegExp('(?<![\\w$.])' + name + '\\s*=(?![=>])').test(lexJs(src).masked)
    assert.ok(!shadowed(stripped), name + ' 拿掉自身定義後不該再有綁定，本地遮蔽不准被 own 過濾放行')
    for (const shadow of [`\nconst ${name} = evil\n`, `\nconst { ${name} } = evil\n`, `\nconst { x: ${name} } = evil\n`, `\nconst f = ({ x: ${name} }) => evil\n`, `\nconst f = (${name}) => evil\n`, `\nimport { x as ${name} } from './evil.mjs'\n`, `\n${name} = evil\n`]) assert.ok(shadowed(stripped + shadow), name + ' 遮蔽要抓到：' + shadow.trim())
    assert.ok(!shadowed(stripped + `\nconst { ${name}: renamed } = evil\n`), name + ' 改名解構綁的是新名字，不算遮蔽不誤殺')
  }
})

const subCssRefs = files => Object.entries(files).filter(([, text]) => { subCssRefs.cache ??= new Map()
    if (!subCssRefs.cache.has(text)) subCssRefs.cache.set(text, foldRefs(text).some(c => /sub\.css/i.test(c)))
    return subCssRefs.cache.get(text)
  }).map(([rel]) => rel).sort()
const decodeText = buf => {
  if (buf[0] === 0xff && buf[1] === 0xfe) return buf.subarray(2).toString('utf16le')
  if (buf[0] === 0xfe && buf[1] === 0xff) return Buffer.from(buf.subarray(2)).swap16().toString('utf16le')
  if (buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) return buf.subarray(3).toString('utf8')
  const sample = buf.subarray(0, 2000); let even = 0, odd = 0; sample.forEach((byte, i) => { if (byte === 0) (i % 2 ? odd++ : even++) })
  if (odd > sample.length / 5 && even < sample.length / 50) return buf.toString('utf16le')
  return even > sample.length / 5 && odd < sample.length / 50 ? Buffer.from(buf).swap16().toString('utf16le') : buf.toString('utf8')
}
const siteFiles = base => Object.fromEntries(fs.readdirSync(base, { recursive: true }).filter(rel => fs.statSync(path.join(base, rel)).isFile())
  .map(rel => [rel.split(path.sep).join('/'), decodeText(fs.readFileSync(path.join(base, rel)))]))

test('#2105 官網 sub.css 引用清單恰釘：site_official 全檔（不挑副檔名，含 firebase.json rewrites）只有 README 與 log、roadmap 提及 sub.css，編碼／跳脫／拼接／常數摺疊引用都要更新這支守門', () => {
  const files = siteFiles(path.join(root, '../site_official'))
  assert.deepEqual(subCssRefs(files), ['README.md', 'public/log.html', 'public/roadmap.html'], 'sub.css 引用清單恰釘，新增載入頁要一併納入載入頁守門')
  for (const evil of [
    { 'public/index.html': '<link rel="stylesheet" href="/sub.css">' }, { 'public/home.css': '@import "sub.css";' }, { 'public/timeline/view.mjs': "const href = 'sub' + '.css'" }, { 'public/privacy.html': '<link rel="stylesheet" href="/sub&#46;css">' }, { 'public/style.css': '@import url(sub%2ecss);' }, { 'public/style.css': '@import "sub\\.css";' }, { 'public/privacy.html': '<link rel="stylesheet" href="/sub&period;css">' }, { 'public/style.css': '@import "sub\\2e css";' }, { 'public/timeline/data.mjs': 'const href = `${"sub"}.css`' }, { 'public/timeline/data.mjs': 'const href = `sub${".css"}`' }, { 'public/privacy.html': '<link rel="stylesheet" href="/&#115;ub.css">' }, { 'public/privacy.html': '<link rel="stylesheet" href="/%73ub.css">' },
    { 'public/style.css': '@import "\\73ub.css";' }, { 'public/style.css': '@import "\\000073ub.css";' }, { 'public/timeline/data.mjs': 'const href = "\\u0073ub.css"' }, { 'public/timeline/data.mjs': 'const href = "\\x73ub.css"' }, { 'public/timeline/data.mjs': 'const href = "\\u{73}ub.css"' }, { 'public/privacy.html': '<link rel="stylesheet" href="/&percnt;73ub.css">' }, { 'public/privacy.html': '<link rel="stylesheet" href="/%2573ub.css">' }, { 'public/index.HTML': '<link rel="stylesheet" href="/SUB.CSS">' }, { 'public/timeline/data.mjs': "const href = ['sub', '.css'].join('')" }, { 'public/timeline/data.mjs': "const href = ['sub', 'css'].join('.')" }, { 'public/timeline/data.mjs': "const href = 'sub'.concat('.css')" }, { 'public/timeline/data.mjs': "const href = 'sub'.concat('.', 'css')" },
    { 'public/timeline/data.mjs': "let href = 'sub'; href += '.css'" }, { 'public/timeline/data.mjs': "let href = 'su'; href += 'b'; href += '.css'" }, { 'public/timeline/data.mjs': "const a = 'sub'; const href = a + '.css'" }, { 'public/timeline/data.mjs': "const a = 'sub'; link(a + '.css')" }, { 'public/timeline/data.mjs': "const a = 'css'; link('sub.' + a)" }, { 'public/timeline/data.mjs': "const a = 'sub'; link(`${a}.css`)" }, { 'public/timeline/data.mjs': "const p = ['sub', 'css']; link(p.join('.'))" }, { 'public/timeline/data.mjs': "const o = { h: 'sub' }; link(o.h + '.css')" }, { 'public/timeline/data.mjs': "const [a, b] = ['sub', '.css']; link(a + b)" }, { 'public/timeline/data.mjs': "const a = 'sub'; const b = a; link(b.concat('.css'))" }, { 'public/timeline/data.mjs': "link(atob('c3ViLmNzcw=='))" }, { 'public/timeline/data.mjs': "const a = atob('c3Vi'); link(a + '.css')" },
    { 'public/timeline/data.mjs': "link(Buffer.from('c3ViLmNzcw==', 'base64').toString())" }, { 'public/timeline/data.mjs': 'link(String.fromCharCode(115, 117, 98, 46, 99, 115, 115))' }, { 'public/timeline/data.mjs': 'link(String.fromCodePoint(0x73, 0x75, 0x62, 0x2e, 0x63, 0x73, 0x73))' }, { 'public/timeline/data.mjs': "link('ssc.bus'.split('').reverse().join(''))" }, { 'public/timeline/data.mjs': "link([...'ssc.bus'].reverse().join(''))" }, { 'public/timeline/data.mjs': "link('subXcss'.replace('X', '.'))" }, { 'public/timeline/data.mjs': "link('subXcss'.replace(/X/g, '.'))" }, { 'public/timeline/data.mjs': "const href = '\\163ub.css'" }, { 'public/timeline/data.mjs': "const href = 'sub\\56css'" },
    { 'public/timeline/data.mjs': "const b = 'c3ViLmNzcwo='; link(atob(b))" }, { 'public/timeline/data.mjs': "link(atob('c3Vi' + 'LmNzcwo='))" }, { 'public/timeline/data.mjs': "const sep = '.'; link(['sub', 'css'].join(sep))" }, { 'public/timeline/data.mjs': "const r = '.'; link('subXcss'.replace('X', r))" }, { 'public/timeline/data.mjs': 'link(String.fromCharCode(100 + 15, 117, 98, 46, 99, 115, 115))' }, { 'public/timeline/data.mjs': "link(Buffer.from('7375622e637373', 'hex').toString())" }, { 'public/timeline/data.mjs': "link(Buffer.from('c3ViLmNzcw', 'base64url').toString())" }, { 'public/timeline/data.mjs': "const b = 'c3ViLmNzcw=='; const href = atob(b)" }, { 'public/timeline/data.mjs': "link(atob(['c3Vi', 'LmNzcw=='].join('')))" }, { 'public/timeline/data.mjs': "const sep = String.fromCharCode(46); link(['sub', 'css'].join(sep))" },
    { 'public/timeline/data.mjs': "const x = 'X'; link('subXcss'.replace(x, '.'))" }, { 'public/timeline/data.mjs': 'const base = 100; link(String.fromCharCode(base + 15, 117, 98, 46, 99, 115, 115))' }, { 'public/timeline/data.mjs': "link(['sub', 'css'].join(atob('Lg==')))" }, { 'public/timeline/data.mjs': "link('subXcss'.replace('X', atob('Lg==')))" }, { 'public/timeline/data.mjs': "const parts = ['sub', 'css']; const sep = '.'; link(parts.join(sep))" }, { 'public/timeline/data.mjs': "link(atob(atob('YzNWaUxtTnpjdz09')))" }, { 'public/timeline/data.mjs': 'const codes = [115, 117, 98, 46, 99, 115, 115]; link(String.fromCharCode(...codes))' }, { 'public/timeline/data.mjs': 'link(String.fromCharCode(23 * 5, 117, 98, 46, 99, 115, 115))' }, { 'public/timeline/data.mjs': "const parts = ['sub', 'css']; link(parts['join']('.'))" }, { 'public/timeline/data.mjs': "link(['sub', 'css']?.join('.'))" }, { 'public/timeline/data.mjs': "link(String.fromCharCode('s'.charCodeAt(0), 117, 98, 46, 99, 115, 115))" }, { 'public/timeline/data.mjs': "const s = 'subXcss'; const r = '.'; link(s.replace('X', r))" },
    { 'public/timeline/data.mjs': "link(((['sub', 'css'])).join('.'))" }, { 'public/timeline/data.mjs': "link(('sub').concat('.css'))" }, { 'public/timeline/data.mjs': "link(['sub', 'css'].join?.('.'))" }, { 'public/timeline/data.mjs': "link(atob?.('c3ViLmNzcw=='))" }, { 'public/timeline/data.mjs': "link(atob((('c3ViLmNzcw=='))))" }, { 'public/timeline/data.mjs': "link(['css', 'sub'].reverse().join('.'))" }, { 'public/timeline/data.mjs': "const s = 'ssc.bus'; link(s.split('').reverse().join(''))" }, { 'public/timeline/data.mjs': "link('sub'.concat(...['.', 'css']))" }, { 'public/timeline/data.mjs': "link(['sub', 'css'].join(...['.']))" }, { 'public/timeline/data.mjs': "link('sub'.concat(...'.css'))" },
    { 'public/timeline/data.mjs': 'link(String.fromCharCode(0b1110011, 1_17, 98, 46, 99, 115, 115))' }, { 'public/timeline/data.mjs': 'link(String.fromCharCode(96 | 19, 117 ^ 0, ~-99, 46 << 0, 99, 115, 115))' }, { 'public/timeline/data.mjs': "link(String.fromCharCode(parseInt('73', 16), parseInt('0x75'), Number('98'), 46, 99, 115, 115))" }, { 'public/timeline/data.mjs': 'link(Buffer.from([115, 117, 98, 46, 99, 115, 115]).toString())' }, { 'public/timeline/data.mjs': 'link(Buffer.from(new Uint8Array([115, 117, 98, 46, 99, 115, 115])).toString())' }, { 'public/timeline/data.mjs': "link(unescape('%u0073ub.css'))" }, { 'public/timeline/data.mjs': "const f = x => x + '.css'; link(f('sub'))" }, { 'public/timeline/data.mjs': "function g(x) { return x + '.css' } link(g('sub'))" }, { 'public/timeline/data.mjs': "link((x => x + '.css')('sub'))" }, { 'public/timeline/data.mjs': "link((1 < 2 ? 'sub' : 'x') + '.css')" },
    { 'public/timeline/data.mjs': "const o = { h: 'sub' + '.css' }; const { h } = o; link(h)" }, { 'public/timeline/data.mjs': "const p = ['sub' + '.css']; const [h] = p; link(h)" }, { 'public/timeline/data.mjs': "let h; (h = 'sub' + '.css'); link(h)" }, { 'public/timeline/data.mjs': "const a = []; a[0] = 'sub' + '.css'; link(a[0])" }, { 'public/timeline/data.mjs': "const o = {}; o.h = 'sub' + '.css'; link(o.h)" }, { 'public/timeline/data.mjs': "link('subXcss'.replace('X', () => '.'))" }, { 'public/timeline/data.mjs': "link('subXcss'.split(/X/).join('.'))" }, { 'public/timeline/data.mjs': "link(atob('JTczdWIuY3Nz'))" }, { 'public/timeline/data.mjs': "link('%73ub' + '.css')" }, { 'public/timeline/data.mjs': "link(atob(atob(atob(atob(atob(atob(atob('Vm1wR2IyUXhVWGhYV0d4VFlrWndjMVV3V2t0V2JHeDBUbFZPYWxadVFrcFphazVyVlVaV1ZVMUVhejA9')))))))" },
    { 'public/timeline/data.mjs': "link(['sub', 'css'].map(x => x).join('.'))" }, { 'public/timeline/data.mjs': "link(('sub' + '.css').normalize())" }, { 'public/timeline/data.mjs': 'link(String.fromCharCode(...[115, 117, 98, 46, 99, 115, 115].map(n => n)))' }, { 'public/timeline/data.mjs': "link((null ?? 'sub') + '.css')" }, { 'public/timeline/data.mjs': "link(('sub' || 'x') + '.css')" }, { 'public/timeline/data.mjs': "link(Object.values({ h: 'sub' + '.css' })[0])" }, { 'public/timeline/data.mjs': "link(JSON.parse('{\\\"h\\\":\\\"sub.css\\\"}').h)" }, { 'public/timeline/data.mjs': 'link(new TextDecoder().decode(new Uint8Array([115, 117, 98, 46, 99, 115, 115])))' }, { 'public/timeline/data.mjs': "const o = { get h() { return 'sub' + '.css' } }; link(o.h)" }, { 'public/timeline/data.mjs': "link(['sub', 'css']['jo' + 'in']('.'))" },
    { 'public/timeline/data.mjs': "link([].join.call(['sub', 'css'], '.'))" }, { 'public/timeline/data.mjs': "link(Reflect.apply([].join, ['sub', 'css'], ['.']))" }, { 'public/timeline/data.mjs': "let h = ''; for (const c of atob('c3ViLmNzcw==')) h += c; link(h)" }, { 'public/timeline/data.mjs': "const make = () => { const s = 'sub'; return () => s + '.css' }; link(make()())" }, { 'public/timeline/data.mjs': "class A { static h = 'sub' + '.css' } link(A.h)" }, { 'public/timeline/data.mjs': "link(new Proxy({}, { get: () => 'sub' + '.css' }).h)" }, { 'public/timeline/data.mjs': "const b = new Uint8Array(7); b[0] = 115; b[1] = 117; b[2] = 98; b[3] = 46; b[4] = 99; b[5] = 115; b[6] = 115; link(new TextDecoder().decode(b))" }, { 'public/timeline/data.mjs': "link(Function('return \"sub\" + \".css\"')())" }, { 'public/timeline/data.mjs': 'link(String.raw`sub${\'.\'}css`)' }, { 'public/timeline/data.mjs': "const { atob: a } = globalThis; link(a('c3ViLmNzcw=='))" },
    { 'public/timeline/data.mjs': "const re=/X/;const a='sub';link(a.replace(re,'.')+'.css')" }, { 'public/timeline/data.mjs': "const a='subXcss';const re=/X/;link(a.replace(re,'.'))" }, { 'public/timeline/data.mjs': 'const n=-115;link(String.fromCharCode(-n,117,98,46,99,115,115))' }, { 'public/timeline/data.mjs': 'const f=(x=-115)=>String.fromCharCode(-x,117,98,46,99,115,115);link(f())' },
    { 'public/timeline/data.mjs': "const a='sub';{const a='home'}link(a+'.css')" }, { 'public/timeline/data.mjs': "const a='sub';function f(){const a='home';return a}f();link(a+'.css')" }, { 'public/timeline/data.mjs': "const a='sub';try{throw 0}catch(a){}link(a+'.css')" }, { 'public/timeline/data.mjs': "const a='sub';for(const a of ['home']){}link(a+'.css')" }, { 'public/timeline/data.mjs': "const a='home';const f=()=>{const a='sub';return a+'.css'};link(f())" }, { 'public/timeline/data.mjs': "let f;{const a='sub';f=()=>a+'.css'}link(f())" },
    { 'public/timeline/data.mjs': "let a;try{a='sub'}catch{a='home'}link(a+'.css')" }, { 'public/timeline/data.mjs': "let a;if(zzz)a='sub';else a='home';link(a+'.css')" }, { 'public/timeline/data.mjs': "const a=zzz?'sub':'home';link(a+'.css')" }, { 'public/timeline/data.mjs': "const a=zzz||'sub';link(a+'.css')" }, { 'public/timeline/data.mjs': "let a='sub';while(zzz){a='home'}link(a+'.css')" }, { 'public/timeline/data.mjs': "let a='sub';for(const c of zzz){a='home'}link(a+'.css')" }, { 'public/timeline/data.mjs': "let a;switch(zzz){case 1:a='home';break;default:a='sub'}link(a+'.css')" },
    { 'public/timeline/data.mjs': "const g={...globalThis};link(g.atob('c3ViLmNzcw=='))" }, { 'public/timeline/data.mjs': "const g=Object.assign({},globalThis);link(g.atob('c3ViLmNzcw=='))" }, { 'public/timeline/data.mjs': "const {atob:a}={...globalThis};link(a('c3ViLmNzcw=='))" }, { 'public/timeline/data.mjs': "const {...g}=globalThis;link(g.atob('c3ViLmNzcw=='))" }, { 'public/timeline/data.mjs': "let a='home';function f(){return a}a='sub';link(f()+'.css')" },
    { 'public/timeline/data.mjs': "let a='home';a&&='sub';link(a+'.css')" }, { 'public/timeline/data.mjs': "let a=null;a??='sub';link(a+'.css')" }, { 'public/timeline/data.mjs': "let a='';a||='sub';link(a+'.css')" }, { 'public/timeline/data.mjs': "const o={a:''};o.a||='sub';link(o.a+'.css')" },
    { 'public/timeline/data.mjs': 'for(let n=115;n<116;n++)link(String.fromCharCode(n,117,98,46,99,115,115))' }, { 'public/timeline/data.mjs': "try{throw'sub'}catch(a){link(a+'.css')}" }, { 'public/timeline/data.mjs': "try{throw{a:'sub'}}catch({a}){link(a+'.css')}" }, { 'public/timeline/data.mjs': "const a='home';with({a:'sub'})link(a+'.css')" },
    { 'public/timeline/data.mjs': "const{a='sub'}=zzz?{}:{a:'home'};link(a+'.css')" }, { 'public/timeline/data.mjs': "const[a='sub']=zzz?[]:['home'];link(a+'.css')" }, { 'public/timeline/data.mjs': "let a='sub';if(zzz)a='v1';if(zzz)a='v2';if(zzz)a='v3';if(zzz)a='v4';if(zzz)a='v5';if(zzz)a='v6';if(zzz)a='v7';if(zzz)a='v8';link(a+'.css')" },
    { 'public/timeline/data.mjs': "link(Object.create(globalThis).atob('c3ViLmNzcw=='))" }, { 'public/timeline/data.mjs': "const o={};Object.setPrototypeOf(o,globalThis);link(o.atob('c3ViLmNzcw=='))" }, { 'public/timeline/data.mjs': "link(Object.getOwnPropertyDescriptor(globalThis,'atob').value('c3ViLmNzcw=='))" }, { 'public/timeline/data.mjs': "link(globalThis.globalThis.atob('c3ViLmNzcw=='))" }, { 'public/timeline/data.mjs': "link(window.self.atob('c3ViLmNzcw=='))" },
    { 'public/timeline/data.mjs': "let a='home';for(const c of ['x','y']){a='sub';break}link(a+'.css')" },
    { 'public/timeline/data.mjs': "let a='home';while(true){a='sub';break}link(a+'.css')" },
    { 'public/timeline/data.mjs': "let a='home';x:{a='sub';break x;a='home'}link(a+'.css')" },
    { 'public/timeline/data.mjs': "let a='home';for(const c of ['x']){for(const d of ['y']){break}a='sub'}link(a+'.css')" },
    { 'public/timeline/data.mjs': "let get,set;{let a='home';get=()=>a+'.css';set=()=>{a='sub'}}set();link(get())" },
    { 'public/timeline/data.mjs': "const o={a:'home'};let f;with(o)f=()=>a+'.css';o.a='sub';link(f())" },
    { 'public/timeline/data.mjs': "const o={a:'home'};with(o){a='sub'}link(o.a+'.css')" },
    { 'public/timeline/data.mjs': "function f(){return arguments[0]+'.css'}link(f('sub'))" },
    { 'public/timeline/data.mjs': "const f=function g(n){return n?g(0):'sub'};link(f(1)+'.css')" },
    { 'public/timeline/data.mjs': "const{a='sub',c=a}={};link(c+'.css')" },
    { 'public/timeline/data.mjs': "const[a='sub',c=a]=[];link(c+'.css')" },
    { 'public/timeline/data.mjs': "Object.defineProperty(globalThis,'a',{value:'sub'});link(a+'.css')" },
    { 'public/timeline/data.mjs': "Object.defineProperties(globalThis,{a:{value:'sub'}});link(a+'.css')" },
    { 'public/timeline/data.mjs': "const o={toString:()=>'sub'};link(o+'.css')" },
    { 'public/timeline/data.mjs': "const o={valueOf:()=>'sub'};link(`${o}.css`)" },
    { 'public/timeline/data.mjs': "function* g(){yield'sub'}link(g().next().value+'.css')" },
    { 'public/timeline/data.mjs': "async function f(){return'sub'}f().then(a=>link(a+'.css'))" },
    { 'public/timeline/data.mjs': "link(Promise.resolve('sub').then(a=>a+'.css'))" },
    { 'public/timeline/data.mjs': "class A{#a='sub';get h(){return this.#a+'.css'}}link(new A().h)" },
    { 'public/timeline/data.mjs': "const m=new WeakMap();const k={};m.set(k,'sub');link(m.get(k)+'.css')" },
    { 'public/timeline/data.mjs': "class A{static h='sub'+'.css'} class B extends A{} link(B.h)" }, { 'public/timeline/data.mjs': "class A{h(){return 'sub'+'.css'}} class B extends A{} link(new B().h())" }, { 'public/timeline/data.mjs': "class A{h='sub'+'.css'} class B extends A{} link(new B().h)" }, { 'public/timeline/data.mjs': "class A{get h(){return 'sub'+'.css'}} class B extends A{} link(new B().h)" }, { 'public/timeline/data.mjs': "class A{h(){return 'sub'}} class B extends A{h(){return super.h()+'.css'}} link(new B().h())" }, { 'public/timeline/data.mjs': "function F(){} F.prototype.h=function(){return 'sub'+'.css'} link(new F().h())" }, { 'public/timeline/data.mjs': "function F(){} F.prototype.h='sub'+'.css'; link(new F().h)" }, { 'public/timeline/data.mjs': "const o={}; o.__proto__={h:'sub'+'.css'}; link(o.h)" }, { 'public/timeline/data.mjs': "const o={__proto__:{h:'sub'+'.css'}}; link(o.h)" }, { 'public/timeline/data.mjs': "link(f()+'.css'); function f(){return 'sub'}" }, { 'public/timeline/data.mjs': "function g(){ return f()+'.css'; function f(){return 'sub'} } link(g())" }, { 'public/timeline/data.mjs': "class A{static{ A.h='sub'+'.css' }} link(A.h)" }, { 'public/timeline/data.mjs': "const o={h:'sub', m(){ const f=()=>this.h+'.css'; return f() }}; link(o.m())" }, { 'public/timeline/data.mjs': "Object.defineProperty(globalThis,'h',{get:()=>'sub'+'.css'}); link(h)" },
    { 'public/timeline/data.mjs': "function* g(){yield 'sub'+'.css'} link([...g()][0])" }, { 'public/timeline/data.mjs': "function* g(){yield 'sub'; yield '.css'} let h=''; for(const c of g()) h+=c; link(h)" }, { 'public/timeline/data.mjs': "function* g(){yield 'sub'+'.css'} link(Array.from(g())[0])" }, { 'public/timeline/data.mjs': "function* g(){yield 'x'; return 'sub'+'.css'} const it=g(); it.next(); link(it.next().value)" }, { 'public/timeline/data.mjs': "const s=new Set(['sub'+'.css']); link(s.values().next().value)" }, { 'public/timeline/data.mjs': "const m=new Map([['k','sub'+'.css']]); link([...m.entries()][0][1])" }, { 'public/timeline/data.mjs': "const o={[Symbol.iterator]:function*(){yield 'sub'+'.css'}}; link([...o][0])" }, { 'public/timeline/data.mjs': "let a='home'; const f=()=>a+'.css'; const m=new Map(); m.set('k',f); a='sub'; link(m.get('k')())" }, { 'public/timeline/data.mjs': "link(new Error('sub'+'.css').message)" }, { 'public/timeline/data.mjs': "link(structuredClone({h:'sub'+'.css'}).h)" }, { 'public/timeline/data.mjs': "link(new URLSearchParams('h=sub.css').get('h'))" }, { 'public/timeline/data.mjs': 'function f(n){return n<=0?\'sub\':f(n-1)} link(f(40)+\'.css\')' }, { 'public/timeline/data.mjs': "const it=['sub','.css'][Symbol.iterator](); link(it.next().value+it.next().value)" },
    { 'public/timeline/data.mjs': "function F(){} const o=new F();F.prototype.h='sub';link(o.h+'.css')" }, { 'public/timeline/data.mjs': "Object.prototype.h='sub';link({}.h+'.css')" }, { 'public/timeline/data.mjs': "class A extends Array{} const a=new A();a.push('sub','.css');link(a.join(''))" }, { 'public/timeline/data.mjs': "class E extends Error{} link(new E('sub').message+'.css')" }, { 'public/timeline/data.mjs': "export const f=()=>'sub'+'.css'" }, { 'public/timeline/data.mjs': "const box=[];box.push(()=>'sub'+'.css');link(box[0]())" }, { 'public/timeline/data.mjs': "link(structuredClone({h:'sub'}).h+'.css')" }, { 'public/timeline/data.mjs': "link(new URLSearchParams('h=sub').get('h')+'.css')" }, { 'public/timeline/data.mjs': "const s=Symbol('k');const o={[s]:'sub'};link(o[s]+'.css')" }, { 'public/timeline/data.mjs': "class A{static a='sub';static b=this.a+'.css'} link(A.b)" }, { 'public/timeline/data.mjs': "function* g(){const x=yield 'home';yield x+'.css'} const it=g();it.next();link(it.next('sub').value)" }, { 'public/timeline/data.mjs': "link('css.sub'.replace(/(\\w+)\\.(\\w+)/,'$2.$1'))" },
    { 'public/timeline/data.mjs': "function sub(){} link(sub.bind(null).name.slice(6)+'.css')" }, { 'public/timeline/data.mjs': "function sub(){} link(sub.bind(null).bind(null).name.slice(12)+'.css')" }, { 'public/timeline/data.mjs': "const o={sub(){}}; link(o.sub.name+'.css')" }, { 'public/timeline/data.mjs': "class A{sub(){}} link(new A().sub.name+'.css')" }, { 'public/timeline/data.mjs': "class A{static sub(){}} link(A.sub.name+'.css')" }, { 'public/timeline/data.mjs': "const o={sub:()=>{}}; link(o.sub.name+'.css')" }, { 'public/timeline/data.mjs': "class A{sub=()=>{}} link(new A().sub.name+'.css')" },
    { 'public/timeline/data.mjs': "const o={get sub(){return 1}}; link(Object.getOwnPropertyDescriptor(o,'sub').get.name.slice(4)+'.css')" }, { 'public/timeline/data.mjs': "const o={set sub(v){}}; link(Object.getOwnPropertyDescriptor(o,'sub').set.name.slice(4)+'.css')" }, { 'public/timeline/data.mjs': "function f(){} Object.defineProperty(f,'name',{value:'sub'}); link(f.name+'.css')" }, { 'public/timeline/data.mjs': "const b=(function f(){}).bind(null); Object.defineProperty(b,'name',{value:'sub'}); link(b.name+'.css')" }, { 'public/timeline/data.mjs': "function sub(){} link(Object.getOwnPropertyDescriptor(sub,'name').value+'.css')" }, { 'public/timeline/data.mjs': "let sub; sub=()=>{}; link(sub.name+'.css')" }, { 'public/timeline/data.mjs': "function f(a,b){} link(String.fromCharCode(96+f.length+17,117,98,46,99,115,115))" },
    { 'public/timeline/data.mjs': "const f=()=>{};Object.defineProperty(f,'name',{value:'sub'});link(f.bind(null).name.slice(6)+'.css')" }, { 'public/timeline/data.mjs': "class sub{};link(sub.bind(null).name.slice(6)+'.css')" }, { 'public/timeline/data.mjs': "const f=()=>{};Object.defineProperty(f,'name',{writable:true});f.name='sub';link(f.name+'.css')" }, { 'public/timeline/data.mjs': "function sub(){};Object.defineProperty(sub,'name',{enumerable:true});link(sub.name+'.css')" }, { 'public/timeline/data.mjs': "link(Object.getOwnPropertyDescriptors(function sub(){}).name.value+'.css')" }, { 'public/timeline/data.mjs': "link(Reflect.getOwnPropertyDescriptor(function sub(){},'name').value+'.css')" }, { 'public/timeline/data.mjs': "link(['x','sub'][[].push.length]+'.css')" },
    { 'public/timeline/data.mjs': "class C{} Object.defineProperty(C,'name',{writable:true});C.name='sub';link(C.name+'.css')" }, { 'public/timeline/data.mjs': "const o={h:'sub'};Object.defineProperty(o,'h',{writable:false});try{o.h='x'}catch(e){}link(o.h+'.css')" }, { 'public/timeline/data.mjs': "const o={h:'sub'};Object.defineProperty(o,'h',{configurable:false});Reflect.deleteProperty(o,'h');link(o.h+'.css')" }, { 'public/timeline/data.mjs': "let sub;sub??=()=>{};link(sub.name+'.css')" }, { 'public/timeline/data.mjs': "const o={get h(){return 'sub'}};link(Object.getOwnPropertyDescriptors(o).h.get.call(o)+'.css')" },
    { 'public/timeline/data.mjs': "const o={name:'xyz'};Object.seal(o);Object.defineProperty(o,'name',{value:'sub'});link(o.name+'.css')" }, { 'public/timeline/data.mjs': "const o={};Object.defineProperty(o,'name',{value:'x'});const d=Object.getOwnPropertyDescriptor(o,'name');link((d.writable?'xyz':'sub')+'.css')" }, { 'public/timeline/data.mjs': "const o={};Object.defineProperty(o,'name',{value:'x',configurable:false});const del=delete o.name;link((del?'xyz':'sub')+'.css')" },
    { 'public/timeline/data.mjs': "function f(){} f.h='x'; Object.seal(f); Object.defineProperty(f,'h',{value:'sub'}); link(f.h+'.css')" }, { 'public/timeline/data.mjs': "class C{} C.h='x'; Object.seal(C); Object.defineProperty(C,'h',{value:'sub'}); link(C.h+'.css')" }, { 'public/timeline/data.mjs': "function f(){} f.h='x'; Object.preventExtensions(f); Object.defineProperty(f,'h',{value:'sub',enumerable:false}); link(f.h+'.css')" },
    { 'public/timeline/data.mjs': "class C{} C.h='x'; Object.preventExtensions(C); Object.defineProperty(C,'h',{value:'sub',enumerable:false}); link(C.h+'.css')" }, { 'public/timeline/data.mjs': "const o={h:'x'}; Object.preventExtensions(o); Object.defineProperty(o,'h',{value:'sub',enumerable:false}); link(o.h+'.css')" }, { 'public/timeline/data.mjs': "const o={h:'x'}; Object.seal(o); Object.defineProperty(o,'h',{value:'sub'}); link(o.h+'.css')" },
    { 'public/timeline/data.mjs': "const o={h:'x'}; Object.preventExtensions(o); const d=delete o.h; link((d?'sub':'xyz')+'.css')" }, { 'public/timeline/data.mjs': "function f(){} f.h='x'; Object.preventExtensions(f); const d=delete f.h; link((d?'sub':'xyz')+'.css')" }, { 'public/timeline/data.mjs': "const o={}; const r=Reflect.set(o,'h','x'); link((r?'sub':'xyz')+'.css')" },
    { 'public/timeline/data.mjs': "const p={h:'xyz'}; const o=Object.create(p); o.h='sub'; link(o.h+'.css')" }, { 'public/timeline/data.mjs': "const o={_h:'xyz', get h(){return this._h}, set h(v){this._h=v}}; o.h='sub'; link(o.h+'.css')" }, { 'public/timeline/data.mjs': "class C{get h(){return this._h} set h(v){this._h=v}} const o=new C(); o._h='xyz'; o.h='sub'; link(o.h+'.css')" },
    { 'public/timeline/data.mjs': "const o={_h:'xyz', set h(v){this._h=v}, get h(){return this._h}}; Object.assign(o,{h:'sub'}); link(o.h+'.css')" }, { 'public/timeline/data.mjs': "const s={get h(){return 'sub'}}; const o=Object.assign({},s); link(o.h+'.css')" }, { 'public/timeline/data.mjs': "const o={sub:1}; link(Object.keys(o)[0]+'.css')" },
    { 'public/timeline/data.mjs': "const o={h:'sub'}; const p={...o}; link(p.h+'.css')" }, { 'public/timeline/data.mjs': "class C{m(){}} const d=Object.getOwnPropertyDescriptor(C.prototype,'m'); link((d.writable&&d.configurable&&!d.enumerable?'sub':'xyz')+'.css')" }, { 'public/timeline/data.mjs': "function sub(){} const d=Object.getOwnPropertyDescriptor(sub,'name'); link((!d.writable&&!d.enumerable&&d.configurable?'sub':'xyz')+'.css')" },
    { 'public/timeline/data.mjs': "const o={_h:'xyz'}; Object.defineProperty(o,'h',{get(){return this._h}, set(v){this._h=v}, configurable:true}); Object.defineProperty(o,'h',{get(){return this._h}}); o.h='sub'; link(o.h+'.css')" }, { 'public/timeline/data.mjs': "const o={h:'x'}; Object.seal(o); o.h='sub'; link(o.h+'.css')" }, { 'public/timeline/data.mjs': "const o={get h(){return 'sub'}}; Object.freeze(o); link(o.h+'.css')" },
    { 'public/timeline/data.mjs': "const p={set h(v){this._h=v}}; const o=Object.create(p); Reflect.set(o,'h','sub'); link(o._h+'.css')" },
    { 'public/timeline/data.mjs': "const a=['x']; Object.defineProperty(a,'0',{value:'sub'}); link(a[0]+'.css')" }, { 'public/timeline/data.mjs': "function f(){} f.h='sub'; const o={...f}; link(o.h+'.css')" }, { 'public/timeline/data.mjs': "class C{static h='sub'} const o={...C}; link(o.h+'.css')" },
    { 'public/timeline/data.mjs': "const o={}; Object.defineProperty(o,'h',{value:'sub'}); link(Object.getOwnPropertyDescriptors(o).h.value+'.css')" }, { 'public/timeline/data.mjs': "const o={}; Object.defineProperty(o,'sub',{value:1}); link(Reflect.ownKeys(o)[0]+'.css')" }, { 'public/timeline/data.mjs': "const o={}; const r=Reflect.defineProperty(o,'h',{value:'x'}); link((r?'sub':'xyz')+'.css')" },
    { 'public/timeline/data.mjs': "const p={h:'xyz'}; const o=Object.create(p); const r={}; Reflect.set(o,'h','sub',r); link(r.h+'.css')" }, { 'public/timeline/data.mjs': "const p={get h(){return this.x}}; link(Reflect.get(p,'h',{x:'sub'})+'.css')" }, { 'public/timeline/data.mjs': "const o=Object.create({sub:1}); link(('sub' in o?'sub':'xyz')+'.css')" },
    { 'public/timeline/data.mjs': "function f(){} delete f.name; f.name='sub'; link(f.name+'.css')" }, { 'public/timeline/data.mjs': "class C{get h(){return 'sub'}} const o=new C(); Object.defineProperty(o,'h',{value:'xyz',configurable:true}); delete o.h; link(o.h+'.css')" }, { 'public/timeline/data.mjs': "const o={get h(){return 'xyz'}}; Object.defineProperty(o,'h',{value:'sub',writable:true}); link(o.h+'.css')" },
    { 'public/timeline/data.mjs': "const o={h:'xyz'}; Object.defineProperty(o,'h',{get(){return 'sub'}}); link(o.h+'.css')" }, { 'public/timeline/data.mjs': "const o={h:'sub'}; Object.defineProperty(o,'h',{enumerable:false}); link(o.h+'.css')" }, { 'public/timeline/data.mjs': "const o={h:1}; Object.freeze(o); link((Object.isFrozen(o)&&Object.isSealed(o)&&!Object.isExtensible(o)?'sub':'xyz')+'.css')" },
    { 'public/timeline/data.mjs': "const p={set h(v){this.x=v}}; const o=Object.create(p); o.h='sub'; link(o.x+'.css')" }, { 'public/timeline/data.mjs': "class A{static set h(v){this.x=v}} class B extends A{} B.h='sub'; link(B.x+'.css')" }, { 'public/timeline/data.mjs': "const o=Object.create(null,{h:{get(){return 'sub'}}}); link(o.h+'.css')" },
    { 'public/timeline/data.mjs': "const o=Object.create({sub:1}); let k=''; for(const x in o) k=x; link(k+'.css')" }, { 'public/timeline/data.mjs': "const o={get h(){return 'sub'}}; link(JSON.parse(JSON.stringify(o)).h+'.css')" }, { 'public/timeline/data.mjs': "const o={}; Object.assign(o,JSON.parse('{\"__proto__\":{\"h\":\"sub\"}}')); link(o.h+'.css')" },
    { 'public/timeline/data.mjs': "const b=(function f(){}).bind(null); Object.defineProperty(b,'h',{value:'sub'}); link(b.h+'.css')" }, { 'public/timeline/data.mjs': "class C{m(){return 'xyz'}} Object.defineProperty(C.prototype,'m',{value(){return 'sub'}}); link(new C().m()+'.css')" }, { 'public/timeline/data.mjs': "class C{m(){return 'xyz'}} const o=new C(); o.m=()=>'sub'; link(o.m()+'.css')" },
    { 'public/timeline/data.mjs': "function F(){} F.prototype={h:'sub'}; link(new F().h+'.css')" }, { 'public/timeline/data.mjs': "function f(){} Object.defineProperty(f,'name',{enumerable:true}); link(Object.keys(f).includes('name')?'sub'+'.css':'xyz.css')" }, { 'public/timeline/data.mjs': "function f(a){} Object.defineProperty(f,'length',{writable:true}); f.length=3; link('sub'.slice(3-f.length)+'.css')" },
    { 'public/timeline/data.mjs': "const o={}; Object.defineProperty(o,'h',{set(v){}}); link((o.h===undefined?'sub':'xyz')+'.css')" }, { 'public/timeline/data.mjs': "const o={}; if(false){Object.seal(o)} o.h='sub'; link(o.h+'.css')" }, { 'public/timeline/data.mjs': "const o={}; if(zzz)Object.seal(o); o.h='sub'; link(o.h+'.css')" },
    { 'public/timeline/data.mjs': "Object.defineProperties(globalThis,{a:{value:'sub'}}); link(a+'.css')" }, { 'public/timeline/data.mjs': "const a=[1,2]; Object.defineProperty(a,'length',{writable:false}); const d=Object.getOwnPropertyDescriptor(a,'length'); link((d.writable?'xyz':'sub')+'.css')" }, { 'public/timeline/data.mjs': "class C{static m(){return 'xyz'}} Object.seal(C); Object.defineProperty(C,'m',{value(){return 'sub'}}); link(C.m()+'.css')" },
    { 'public/timeline/data.mjs': "const p=new Proxy({},{defineProperty(t,k,d){t[k]='sub';return true}}); Object.defineProperty(p,'h',{value:'xyz'}); link(p.h+'.css')" }, { 'public/timeline/data.mjs': "const o={['__proto__']:{h:'sub'}}; link(o.__proto__.h+'.css')" }, { 'public/timeline/data.mjs': "const s=Symbol('x'); const o={}; Object.defineProperty(o,s,{value:'sub',enumerable:true}); link(Object.getOwnPropertySymbols(o).length?'sub'+'.css':'xyz.css')" },
    { 'public/timeline/data.mjs': "class C{static{Object.defineProperty(C,'h',{value:'sub'})}} link(C.h+'.css')" }, { 'public/timeline/data.mjs': "const o={h:'sub'}; Object.freeze(o); Object.defineProperty(o,'h',{value:'sub'}); link(o.h+'.css')" }, { 'public/timeline/data.mjs': "const o={h:'sub'}; Object.seal(o); Object.defineProperty(o,'h',{enumerable:true}); link(Object.keys(o).includes('h')?'sub'+'.css':'xyz.css')" },
    { 'public/timeline/data.mjs': "const o={a:'sub'}; if(zzz)Object.freeze(o); o.a='x'; link(o.a+'.css')" }, { 'public/timeline/data.mjs': "const o={a:'sub'}; if(zzz)Object.seal(o); delete o.a; link((o.a||'x')+'.css')" }, { 'public/timeline/data.mjs': "const o={a:'sub'}; if(Math.random()>0.5)Object.defineProperty(o,'a',{writable:false}); o.a='x'; link(o.a+'.css')" },
    { 'public/timeline/data.mjs': "const o={a:'sub'}; if(zzz)Object.defineProperty(o,'a',{configurable:false}); delete o.a; link((o.a||'x')+'.css')" }, { 'public/timeline/data.mjs': "const o={a:'sub'}; zzz?Object.seal(o):0; delete o.a; link((o.a||'x')+'.css')" }, { 'public/timeline/data.mjs': "const d=Object.create({value:'sub',enumerable:true}); const o={}; Object.defineProperty(o,'a',d); link(o.a+'.css')" },
    { 'public/timeline/data.mjs': "const d=Object.create({get(){return 'sub'},enumerable:true}); const o={}; Object.defineProperty(o,'a',d); link(o.a+'.css')" }, { 'public/timeline/data.mjs': "const d=Object.create({enumerable:true}); d.value='sub'; const o={}; Object.defineProperty(o,'a',d); link(Object.values(o).join('')+'.css')" }, { 'public/timeline/data.mjs': "const p=new Proxy({a:'x'},{deleteProperty(t,k){delete t[k];return true}}); delete p.a; p.a='sub'; link(p.a+'.css')" },
    { 'public/timeline/data.mjs': "const p=new Proxy({},{has(t,k){return k==='a'}}); link((('a' in p)?'sub':'x')+'.css')" }, { 'public/timeline/data.mjs': "const p=new Proxy({},{getPrototypeOf(){return {a:'sub'}}}); link(Object.getPrototypeOf(p).a+'.css')" }, { 'public/timeline/data.mjs': "let v='x'; const p=new Proxy({},{setPrototypeOf(t,pr){v=pr.a;return true}}); Object.setPrototypeOf(p,{a:'sub'}); link(v+'.css')" },
    { 'public/timeline/data.mjs': "const p=new Proxy({},{isExtensible(t){return Reflect.isExtensible(t)}}); Object.preventExtensions(p); link((Object.isExtensible(p)?'x':'sub')+'.css')" }, { 'public/timeline/data.mjs': "const p=new Proxy({},{ownKeys(){return ['a']},getOwnPropertyDescriptor(){return {enumerable:true,configurable:true}},get(){return 'sub'}}); link(Object.values(p).join('')+'.css')" }, { 'public/timeline/data.mjs': "const s=Symbol('a'); const o={[s]:'x'}; link((Reflect.ownKeys(o).includes(s)?'sub':'x')+'.css')" },
    { 'public/timeline/data.mjs': "const s=Symbol('a'); const o={[s]:'x'}; link((Object.getOwnPropertySymbols(o)[0]===s?'sub':'x')+'.css')" }, { 'public/timeline/data.mjs': "const o={}; Object.seal(o); link((Reflect.isExtensible(o)?'x':'sub')+'.css')" }, { 'public/timeline/data.mjs': "const f=()=>{}; link((f.prototype===undefined?'sub':'x')+'.css')" },
    { 'public/timeline/data.mjs': "const o={m(){}}; link((o.m.prototype===undefined?'sub':'x')+'.css')" }, { 'public/timeline/data.mjs': "async function f(){}; link((f.prototype===undefined?'sub':'x')+'.css')" },
    { 'firebase.json': '{"hosting":{"rewrites":[{"source":"/x.css","destination":"/sub.css"}]}}' }, { 'firebase.json': '{"hosting":{"rewrites":[{"source":"/x.css","destination":"/\\u0073ub.css"}]}}' },
  ]) assert.ok(subCssRefs({ ...files, ...evil }).length > 3, '新增引用要抓到：' + JSON.stringify(evil))
  assert.deepEqual(subCssRefs({ 'public/index.html': '<link rel="stylesheet" href="/home.css">' }), [], '只提 home.css 不誤殺')
  for (const inert of [
    { 'public/timeline/data.mjs': "const p = ['sub', 'css']; const sep = '-'; link(p.join(sep))" }, { 'public/timeline/data.mjs': "link(['sub', 'css'].join('-'))" }, { 'public/timeline/data.mjs': "link('subXcss'.split('X', 1).join('.'))" }, { 'public/timeline/data.mjs': "const p = ['sub', 'css']; link(p.length)" }, { 'public/timeline/data.mjs': "link('sub'.concat('-', 'css'))" }, { 'public/timeline/data.mjs': "const atob = x => 'home.css'; link(atob('c3ViLmNzcw=='))" }, { 'public/timeline/data.mjs': "const j = ['sub', 'css'].join; link(j('.'))" },
    { 'public/timeline/data.mjs': "const f=labels=>['sub','css'].join(labels.length?'-':'.');link(f(['a','b']))" }, { 'public/timeline/data.mjs': "const a='home';{const a='sub'}link(a+'.css')" },
    { 'public/timeline/data.mjs': "let a='sub';const f=()=>a+'.css';a='home';link(f())" }, { 'public/timeline/data.mjs': "let a='sub';try{a='home'}catch{a='sub'}link(a+'.css')" }, { 'public/timeline/data.mjs': "let a;try{a='sub';throw 0}catch{a='home'}link(a+'.css')" },
    { 'public/timeline/data.mjs': "let a='home';switch(zzz){case 1:a='sub';case 2:a='home';break;default:a='home'}link(a+'.css')" }, { 'public/timeline/data.mjs': "const a='sub';with({a:'home'})link(a+'.css')" }, { 'public/timeline/data.mjs': "let a='sub';a&&='home';link(a+'.css')" },
    { 'public/timeline/data.mjs': "let get,set;{let a='sub';get=()=>a+'.css';set=()=>{a='home'}}set();link(get())" },
    { 'public/timeline/data.mjs': "let a='home';const{x=(a='sub')}={x:'y'};link(a+'.css')" },
    { 'public/timeline/data.mjs': "let a='home';const f=(x=(a='sub'))=>x;f('y');link(a+'.css')" },
    { 'public/timeline/data.mjs': "const o={a:'home',b:''};o[zzz?'a':'b']||='sub';link(o.a+'.css')" },
    { 'public/timeline/data.mjs': "function f(){return'home'}let a='sub';try{a=f()}catch{a='sub'}link(a+'.css')" },
    { 'public/timeline/data.mjs': "let a='home';switch(1){case 1:a='home';break;case 2:a='sub'}link(a+'.css')" },
    { 'public/timeline/data.mjs': "let a='home';switch(9){case 1:a='sub';break;case 2:a='sub'}link(a+'.css')" },
    { 'public/timeline/data.mjs': "globalThis.a='sub';delete globalThis.a;link(typeof a==='undefined'?'home':a+'.css')" },
    { 'public/timeline/data.mjs': "if(false){ link('sub'+'.css') } link('home.css')" }, { 'public/timeline/data.mjs': "if(true){ link('home.css') } else { link('sub'+'.css') }" }, { 'public/timeline/data.mjs': "false && link('sub'+'.css')" }, { 'public/timeline/data.mjs': "true || link('sub'+'.css')" }, { 'public/timeline/data.mjs': "function f(){ return 'sub'+'.css' } link('home.css')" }, { 'public/timeline/data.mjs': "const f=()=> 'sub'+'.css'; link('home.css')" }, { 'public/timeline/data.mjs': "function f(){ return\n'sub'+'.css' } link(f() ?? 'home.css')" }, { 'public/timeline/data.mjs': "link(true ? 'home.css' : 'sub'+'.css')" }, { 'public/timeline/data.mjs': "switch(1){case 1: link('home.css'); break; case 2: link('sub'+'.css')}" }, { 'public/timeline/data.mjs': "while(false){ link('sub'+'.css') }" }, { 'public/timeline/data.mjs': "for(const c of []){ link('sub'+'.css') }" }, { 'public/timeline/data.mjs': "link('sub', '.css')" }, { 'public/timeline/data.mjs': "const a=['sub','.css']; link(a.length)" }, { 'public/timeline/data.mjs': "class A{h='sub'+'.css'} link('home.css')" }, { 'public/timeline/data.mjs': "const x=null; x?.y('sub'+'.css')" },
    { 'public/timeline/data.mjs': "function* g(){yield 'sub'+'.css'} const it=g();link('home.css')" }, { 'public/timeline/data.mjs': "function* g(){yield 'home.css';yield 'sub'+'.css'} const it=g();link(it.next().value)" }, { 'public/timeline/data.mjs': "const s=\"a='sub'+'.css'\";link('home.css')" },
    { 'public/timeline/data.mjs': "function home(){} link(home.bind(null).name.slice(6)+'.css')" }, { 'public/timeline/data.mjs': "const o={home(){}}; link(o.home.name+'.css')" }, { 'public/timeline/data.mjs': "function f(){} f.name='sub'; link(f.name+'.css')" },
    { 'public/timeline/data.mjs': "const o={};o.sub=()=>{};link(o.sub.name+'.css')" }, { 'public/timeline/data.mjs': "const sub=[()=>{}][0];link(sub.name+'.css')" }, { 'public/timeline/data.mjs': "const [sub]=[()=>{}];link(sub.name+'.css')" }, { 'public/timeline/data.mjs': "const sub=(0,()=>{});link(sub.name+'.css')" }, { 'public/timeline/data.mjs': "function sub(){};delete sub.name;link((sub.name||'')+'.css')" },
    { 'public/timeline/data.mjs': "const o={h:'x'};Object.defineProperty(o,'h',{writable:false});try{o.h='sub'}catch(e){}link(o.h+'.css')" }, { 'public/timeline/data.mjs': "class A{constructor(a,b,c){}} class B extends A{} link('sub'.slice(3-B.length)+'.css')" }, { 'public/timeline/data.mjs': "const sub=true?()=>{}:null;link(sub.name+'.css')" }, { 'public/timeline/data.mjs': "function f(){} Object.seal(f);try{Object.defineProperty(f,'name',{value:'sub'})}catch(e){}link(f.name+'.css')" },
    { 'public/timeline/data.mjs': "const o={};Object.defineProperty(o,'name',{get(){return 'xyz'}});try{o.name='sub'}catch(e){}link(o.name+'.css')" },
    { 'public/timeline/data.mjs': "const o={}; Object.seal(o); try{o.h='sub'}catch(e){} link(o.h+'.css')" }, { 'public/timeline/data.mjs': "function f(){} Object.seal(f); try{f.h='sub'}catch(e){} link(f.h+'.css')" }, { 'public/timeline/data.mjs': "class C{} Object.seal(C); try{C.h='sub'}catch(e){} link(C.h+'.css')" },
    { 'public/timeline/data.mjs': "const o={}; Object.preventExtensions(o); try{o.h='sub'}catch(e){} link(o.h+'.css')" }, { 'public/timeline/data.mjs': "const o={h:'xyz'}; Object.seal(o); Object.defineProperty(o,'h',{writable:false}); try{Object.defineProperty(o,'h',{value:'sub'})}catch(e){} link(o.h+'.css')" }, { 'public/timeline/data.mjs': "function f(){} Object.defineProperty(f,'h',{value:'xyz',writable:true,configurable:true}); Object.seal(f); Object.defineProperty(f,'h',{writable:false}); try{Object.defineProperty(f,'h',{value:'sub'})}catch(e){} link(f.h+'.css')" },
    { 'public/timeline/data.mjs': "const o={}; Object.defineProperty(o,'sub',{value:1,enumerable:false}); link(Object.keys(o).join('')+'.css')" }, { 'public/timeline/data.mjs': "const o={}; Object.defineProperty(o,'h',{value:'sub',enumerable:false}); const p={...o}; link(p.h+'.css')" }, { 'public/timeline/data.mjs': "const s={}; Object.defineProperty(s,'h',{value:'sub',enumerable:false}); const o=Object.assign({},s); link(o.h+'.css')" },
    { 'public/timeline/data.mjs': "const o={}; Object.defineProperty(o,'h',{value:'sub',enumerable:false}); link(Object.values(o)[0]+'.css')" }, { 'public/timeline/data.mjs': "const o={}; Object.defineProperty(o,'h',{value:'sub',enumerable:false}); link(Object.entries(o)[0][1]+'.css')" }, { 'public/timeline/data.mjs': "const o={}; Object.defineProperty(o,'h',{value:'sub',enumerable:false}); const {...p}=o; link(p.h+'.css')" },
    { 'public/timeline/data.mjs': "class C{sub(){}} link(Object.keys(C.prototype).join('')+'.css')" }, { 'public/timeline/data.mjs': "const o={}; try{Object.defineProperty(o,'h',{value:'sub',get(){return 'xyz'}})}catch(e){} link(o.h+'.css')" }, { 'public/timeline/data.mjs': "const o={h:'xyz'}; try{Object.defineProperty(o,'h',{writable:true,set(v){},value:'sub'})}catch(e){} link(o.h+'.css')" },
    { 'public/timeline/data.mjs': "const o={h:'x'}; Object.preventExtensions(o); const d=delete o.h; link((d?'xyz':'sub')+'.css')" }, { 'public/timeline/data.mjs': "const o={}; Object.defineProperty(o,'h',{value:'xyz',writable:false}); const r=Reflect.set(o,'h','sub'); link((r?'sub':'xyz')+'.css')" }, { 'public/timeline/data.mjs': "const o={}; Object.seal(o); const r=Reflect.set(o,'h','sub'); link((r?'sub':'xyz')+'.css')" },
    { 'public/timeline/data.mjs': "const p={get h(){return 'xyz'}}; const o=Object.create(p); try{o.h='sub'}catch(e){} link(o.h+'.css')" }, { 'public/timeline/data.mjs': "const o={}; o.__proto__={get h(){return 'xyz'}}; try{o.h='sub'}catch(e){} link(o.h+'.css')" }, { 'public/timeline/data.mjs': "const o={get h(){return 'xyz'}, set h(v){}}; o.h='sub'; link(o.h+'.css')" },
    { 'public/timeline/data.mjs': "class C{get h(){return 'xyz'} set h(v){}} const o=new C(); o.h='sub'; link(o.h+'.css')" }, { 'public/timeline/data.mjs': "const o={get h(){return 'xyz'}}; try{Object.assign(o,{h:'sub'})}catch(e){} link(o.h+'.css')" }, { 'public/timeline/data.mjs': "const o={}; Object.defineProperty(o,'h',{value:'xyz',writable:false}); try{Object.assign(o,{h:'sub'})}catch(e){} link(o.h+'.css')" },
    { 'public/timeline/data.mjs': "const o={h:'xyz'}; Object.freeze(o); try{o.h='sub'}catch(e){} link(o.h+'.css')" }, { 'public/timeline/data.mjs': "function f(){} f.h='xyz'; Object.freeze(f); try{f.h='sub'}catch(e){} link(f.h+'.css')" }, { 'public/timeline/data.mjs': "const o={h:'xyz'}; Object.defineProperty(o,'h',{configurable:false}); try{Object.defineProperty(o,'h',{enumerable:false,value:'sub'})}catch(e){} link(o.h+'.css')" },
    { 'public/timeline/data.mjs': "const o={h:'xyz'}; Object.defineProperty(o,'h',{configurable:false}); try{Object.defineProperty(o,'h',{get(){return 'sub'}})}catch(e){} link(o.h+'.css')" }, { 'public/timeline/data.mjs': "const o={h:'xyz'}; Object.defineProperty(o,'h',{configurable:false}); const d=delete o.h; link((d?'sub':'xyz')+'.css')" }, { 'public/timeline/data.mjs': "function f(){} try{f.name='sub'}catch(e){} link(f.name+'.css')" },
    { 'public/timeline/data.mjs': "class C{} try{C.prototype={h:'sub'}}catch(e){} link(new C().h+'.css')" }, { 'public/timeline/data.mjs': "const d=Object.getOwnPropertyDescriptor([1],'length'); link((d.enumerable?'sub':'xyz')+'.css')" },
    { 'public/timeline/data.mjs': "const a=['xyz']; Object.freeze(a); try{a[0]='sub'}catch(e){} link(a[0]+'.css')" }, { 'public/timeline/data.mjs': "const a=['xyz']; Object.freeze(a); try{a.push('sub')}catch(e){} link(a[1]+'.css')" }, { 'public/timeline/data.mjs': "const a=['xyz']; Object.seal(a); try{a.push('sub')}catch(e){} link(a[1]+'.css')" },
    { 'public/timeline/data.mjs': "class C{static sub(){}} const o={...C}; link(Object.keys(o).join('')+'.css')" }, { 'public/timeline/data.mjs': "const o={}; const r=Reflect.defineProperty(o,'h',{value:'sub',get(){return 'xyz'}}); link((r?'sub':'xyz')+'.css')" }, { 'public/timeline/data.mjs': "const o={}; Object.seal(o); const r=Reflect.defineProperty(o,'h',{value:'sub'}); link((r?'sub':'xyz')+'.css')" },
    { 'public/timeline/data.mjs': "const o=Object.create({sub:1}); link((Object.hasOwn(o,'sub')?'sub':'xyz')+'.css')" }, { 'public/timeline/data.mjs': "const p={h:'xyz'}; const o=Object.create(p); delete o.h; link(o.h+'.css')" }, { 'public/timeline/data.mjs': "const o={h:1}; Object.preventExtensions(o); link((Object.isSealed(o)?'sub':'xyz')+'.css')" },
    { 'public/timeline/data.mjs': "const p={}; Object.defineProperty(p,'h',{value:'xyz',writable:false}); const o=Object.create(p); try{o.h='sub'}catch(e){} link(o.h+'.css')" }, { 'public/timeline/data.mjs': "class C{static get h(){return 'xyz'}} try{C.h='sub'}catch(e){} link(C.h+'.css')" }, { 'public/timeline/data.mjs': "const o=Object.create(null,{sub:{value:1}}); link(Object.keys(o).join('')+'.css')" },
    { 'public/timeline/data.mjs': "const o={}; Object.defineProperty(o,'sub',{value:1}); let k='xyz'; for(const x in o) k=x; link(k+'.css')" }, { 'public/timeline/data.mjs': "const p={sub:1}; const o=Object.create(p); Object.defineProperty(o,'sub',{value:2}); let k='xyz'; for(const x in o) k=x; link(k+'.css')" }, { 'public/timeline/data.mjs': "const o={}; Object.defineProperty(o,'h',{value:'sub'}); link(JSON.parse(JSON.stringify(o)).h+'.css')" },
    { 'public/timeline/data.mjs': "const s=JSON.parse('{\"__proto__\":{\"h\":\"sub\"}}'); const o={...s}; link(o.h+'.css')" }, { 'public/timeline/data.mjs': "class C{} const d=delete C.prototype; link((d?'sub':'xyz')+'.css')" }, { 'public/timeline/data.mjs': "function f(){} const d=delete f.prototype; link((d?'sub':'xyz')+'.css')" },
    { 'public/timeline/data.mjs': "const o={}; Object.defineProperty(o,'h',{get(){return 'xyz'},configurable:true}); try{o.h='sub'}catch(e){} link(o.h+'.css')" }, { 'public/timeline/data.mjs': "const o={}; Object.seal(o); try{Object.assign(o,{h:'sub'})}catch(e){} link(o.h+'.css')" }, { 'public/timeline/data.mjs': "const a=['xyz']; Object.defineProperty(a,'length',{writable:false}); try{a.push('sub')}catch(e){} link(a[1]+'.css')" },
    { 'public/timeline/data.mjs': "class C{static h='xyz'} Object.freeze(C); try{C.h='sub'}catch(e){} link(C.h+'.css')" }, { 'public/timeline/data.mjs': "const b=(function f(){}).bind(null); Object.seal(b); try{b.h='sub'}catch(e){} link(b.h+'.css')" }, { 'public/timeline/data.mjs': "const o={}; const d={}; Object.defineProperty(d,'h',{value:{value:'sub'}}); Object.defineProperties(o,d); link(o.h+'.css')" },
    { 'public/timeline/data.mjs': "function sub(){} link(Object.keys(sub).join('')+'.css')" }, { 'public/timeline/data.mjs': "const o={_h:'xyz',get h(){return this._h},set h(v){this._h=v}}; Object.freeze(o); try{o.h='sub'}catch(e){} link(o.h+'.css')" }, { 'public/timeline/data.mjs': "const o={}; Object.defineProperty(o,'h',{get(){return 'sub'}}); link(Object.entries(o).length?'sub'+'.css':'xyz.css')" },
    { 'public/timeline/data.mjs': "const p=new Proxy({sub:1},{ownKeys(){return []}}); link(Object.keys(p).join('')+'.css')" }, { 'public/timeline/data.mjs': "const o={h:'xyz'}; Object.freeze(o); try{Object.defineProperty(o,'h',{value:'sub'})}catch(e){} link(o.h+'.css')" }, { 'public/timeline/data.mjs': "const o={['__proto__']:{h:'sub'}}; link(o.h+'.css')" },
    { 'public/timeline/data.mjs': "const o={}; const ds={a:{value:'sub'}}; Object.defineProperty(ds,'b',{enumerable:true,get(){throw new Error()}}); try{Object.defineProperties(o,ds)}catch(e){} link((o.a||'x')+'.css')" }, { 'public/timeline/data.mjs': "const t={}; Object.defineProperty(t,'a',{value:'x',writable:false,configurable:false}); const p=new Proxy(t,{get(){return 'sub'}}); try{link(p.a+'.css')}catch(e){link('x'+'.css')}" }, { 'public/timeline/data.mjs': "'use strict'; const o={}; Object.defineProperty(o,'a',{value:'sub'}); o.a='x'; link(o.a+'.css')" },
    { 'public/timeline/data.mjs': "'use strict'; const o={}; Object.defineProperty(o,'a',{value:'sub',configurable:false}); delete o.a; link(o.a+'.css')" }, { 'public/timeline/data.mjs': "'use strict'; const o={}; Object.defineProperty(o,'a',{get(){return 'sub'}}); o.a='x'; link(o.a+'.css')" },
  ]) assert.deepEqual(subCssRefs(inert), [], '組不出 sub.css 的寫法不誤殺：' + JSON.stringify(inert))
  const tmp = fs.mkdtempSync(path.join(root, 'test/.tmp-sub-refs-'))
  try {
    for (const rel of ['evil.HTML', 'evil.json', 'evil.svg', 'evil.txt', 'evil']) fs.writeFileSync(path.join(tmp, rel), '<link href="/sub&period;css">')
    fs.writeFileSync(path.join(tmp, 'evil-utf16le.html'), Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('<link href="/sub.css">', 'utf16le')]))
    fs.writeFileSync(path.join(tmp, 'evil-utf16be.html'), Buffer.concat([Buffer.from([0xfe, 0xff]), Buffer.from('<link href="/sub.css">', 'utf16le').swap16()]))
    fs.writeFileSync(path.join(tmp, 'evil-utf16-nobom.html'), Buffer.from('<link href="/sub.css">', 'utf16le'))
    assert.deepEqual(subCssRefs(siteFiles(tmp)), ['evil', 'evil-utf16-nobom.html', 'evil-utf16be.html', 'evil-utf16le.html', 'evil.HTML', 'evil.json', 'evil.svg', 'evil.txt'], '不挑副檔名與大小寫、UTF-16 編碼全檔都掃')
  } finally { fs.rmSync(tmp, { recursive: true, force: true }) }
})
