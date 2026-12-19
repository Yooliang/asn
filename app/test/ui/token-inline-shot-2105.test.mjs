import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { scanFont } from '../helpers/token-font-scan-2105.mjs'
import { scanRadius } from '../helpers/token-radius-scan-2105.mjs'
import { maskCommentsAndStrings, scan } from '../helpers/token-spacing-relogin-drawer-scan-2105.mjs'
import { boundNames, lexJs } from '../helpers/js-import-guard-2105.mjs'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '../..')
const read = rel => fs.readFileSync(path.join(root, rel), 'utf8')

const styleBlocks = html => [...html.matchAll(/<style(?:\s[^>]*)?>([\s\S]*?)<\/style\s*>/gi)].map(m => m[1])
const declPairs = decls => decls.map(d => [d.prop, d.value.replace(/[ \t\n\r\f]+/g, ' ').trim()])
const pxPairs = list => list.map(d => [d.prop, d.px])

function measure(html, js) {
  const blocks = styleBlocks(html)
  const css = blocks.join('\n')
  const masked = maskCommentsAndStrings(css)
  const outside = html.replace(/<style(?:\s[^>]*)?>[\s\S]*?<\/style\s*>/gi, '')
  const font = scanFont(css)
  const radius = scanRadius(css)
  const spacing = scan(css)
  return {
    styleBlocks: blocks.length,
    stylesheetLinks: [...outside.matchAll(/<link\b[^>]*>/gi)].map(m => m[0]),
    styleAttrs: [...outside.matchAll(/\sstyle\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi)].map(m => m[1]),
    imports: [...masked.matchAll(/@import\b/gi)].length,
    customProps: [...masked.matchAll(/(?:^|[;{])[ \t\n\r\f]*(--[\w-]+)[ \t\n\r\f]*:/g)].map(m => m[1]),
    varRefs: [...masked.matchAll(/(?<![\w-])var\([ \t\n\r\f]*(--[\w-]+)/gi)].map(m => m[1]),
    fontDecls: declPairs(font.font).map(([prop, value]) => [prop, value.replace(/" +"/g, '""')]),
    spacingDecls: declPairs(spacing.decls),
    radiusDecls: declPairs(radius.radius),
    insetDecls: [...masked.matchAll(/(?:^|[;{])[ \t\n\r\f]*(top|right|bottom|left|inset(?:-[a-z]+)*)[ \t\n\r\f]*:([^;}]+)/gi)].map(m => [m[1].toLowerCase(), m[2].trim()]),
    fontPx: pxPairs(font.px),
    spacingPx: pxPairs(spacing.px),
    radiusPx: pxPairs(radius.px),
    fontExact: font.exact.length,
    spacingExact: spacing.exact.length,
    radiusExact: radius.exact.length,
    tokenUses: font.tokenUses + spacing.tokenUses + radius.tokenUses,
    jsStyleWrites: [...js.matchAll(/\.style\.([A-Za-z]+)\s*=/g)].map(m => m[1]),
    jsStyleApis: [...js.matchAll(/\b(cssText|setProperty|adoptedStyleSheets|insertRule|registerProperty)\b/g)].map(m => m[1]),
  }
}

const EXPECTED = {
  styleBlocks: 1,
  stylesheetLinks: [],
  styleAttrs: [],
  imports: 0,
  customProps: [],
  varRefs: [],
  fontDecls: [['font', '14px "","",sans-serif']],
  spacingDecls: [['margin', '0'], ['padding', '6px 14px']],
  radiusDecls: [['border-radius', '4px']],
  insetDecls: [['top', '14px'], ['left', '50%']],
  fontPx: [['font', '14px']],
  spacingPx: [['padding', '6px'], ['padding', '14px']],
  radiusPx: [['border-radius', '4px']],
  fontExact: 1,
  spacingExact: 0,
  radiusExact: 1,
  tokenUses: 0,
  jsStyleWrites: ['display'],
  jsStyleApis: [],
}

test('#2105 shot 內嵌樣式：全樹唯一 <style> 表面恰釘，字級 font 14px 一條、間距 margin 0 與 padding 6px 14px 兩條、圓角 4px 一條、定位 top 14px 與 left 50%，token 用處零（此頁不載 kit.css，var 引用無定義），新增寫死／間接引用／第二個樣式來源都要更新守門', () => {
  const html = read('ui/pages/shot/shot.html')
  const js = read('ui/pages/shot/shot.js')
  assert.deepEqual(measure(html, js), EXPECTED)
  assert.match(html, /font:14px "Microsoft JhengHei","Segoe UI",sans-serif/, '提示字型串恰釘，換字型要在同一張 PR 更新這支守門')
  assert.ok(!/kit\.css/.test(html), 'shot 是獨立覆蓋視窗、不載 kit.css；要改用 token 先載入並在同一張 PR 更新這支守門')
})

test('#2105 shot 內嵌樣式掃描規則：加宣告、改值、自訂變數間接寫死、假 var、廠商前綴、第二個 <style>、style 屬性、stylesheet link、@import、JS 改樣式都抓得到，註釋與字串裡的假宣告不誤殺', () => {
  const html = read('ui/pages/shot/shot.html')
  const js = read('ui/pages/shot/shot.js')
  const drift = (mutatedHtml, mutatedJs = js) => assert.notDeepEqual(measure(mutatedHtml, mutatedJs), EXPECTED)
  drift(html.replace('</style>', '#hint{font-size:16px}</style>'))
  drift(html.replace('font:14px', 'font:15px'))
  drift(html.replace('padding:6px 14px', 'padding:8px 14px'))
  drift(html.replace('border-radius:4px', 'border-radius:8px'))
  drift(html.replace('top:14px', 'top:16px'))
  drift(html.replace('</style>', '#hint{--x:16px;font-size:var(--x)}</style>'))
  drift(html.replace('font:14px', 'font:var(--fs-2)'))
  drift(html.replace('</style>', '#hint{-webkit-border-radius:8px;-moz-padding-start:8px}</style>'))
  drift(html.replace('</head>', '<style>#hint{margin:8px}</style></head>'))
  drift(html.replace('<div id="hint"', '<div style="padding:8px" id="hint"'))
  drift(html.replace('</head>', '<link rel="stylesheet" href="../../themes/base/kit.css"></head>'))
  drift(html.replace('<style>', '<style>@import "x.css";'))
  drift(html, js + "\nhint.style.padding = '8px'\n")
  drift(html, js + "\nhint.style.setProperty('--fs-2', '99px')\n")
  assert.deepEqual(measure(html.replace('</style>', '/* #hint{font-size:99px} */</style>'), js), EXPECTED, '註釋裡的假宣告不算')
})

const EXACT_IMPORTS = [
  "import { scanFont } from '../helpers/token-font-scan-2105.mjs'",
  "import { scanRadius } from '../helpers/token-radius-scan-2105.mjs'",
  "import { maskCommentsAndStrings, scan } from '../helpers/token-spacing-relogin-drawer-scan-2105.mjs'",
  "import { boundNames, lexJs } from '../helpers/js-import-guard-2105.mjs'",
]
const BANNED_NAMES = ['scanFont', 'scanRadius', 'maskCommentsAndStrings', 'scan', 'boundNames', 'lexJs', 'measure', 'styleBlocks', 'EXPECTED']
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

test('#2105 shot 守門掃描器只有一份：匯入行完整釘住且不准本地遮蔽，假匯入藏在註釋／字串也不算', () => {
  const self = read('test/ui/token-inline-shot-2105.test.mjs')
  const own = importViolations(self).filter(v => !v.startsWith('local redefinition: measure') && !v.startsWith('local redefinition: styleBlocks') && !v.startsWith('local redefinition: EXPECTED'))
  assert.deepEqual(own, [])
  for (const name of ['scanFont', 'scanRadius', 'scan', 'maskCommentsAndStrings']) {
    assert.ok(importViolations(self + `\nconst ${name} = evil\n`).length > 0, `本地遮蔽 ${name} 要抓到`)
  }
  const faked = self.replace(EXACT_IMPORTS[0], `/* ${EXACT_IMPORTS[0]} */`)
  assert.ok(importViolations(faked).some(v => v.startsWith('missing exact import')), '註釋裡的假匯入不算')
})
