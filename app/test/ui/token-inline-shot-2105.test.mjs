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

const styleBlocks = html => [...html.matchAll(/<style(?:\s[^>]*)?\/?>([\s\S]*?)<\/style\s*>/gi)].map(m => m[1])
const declPairs = decls => decls.map(d => [d.prop, d.value.replace(/[ \t\n\r\f]+/g, ' ').trim()])
const pxPairs = list => list.map(d => [d.prop, d.px])

function measure(html, js) {
  const blocks = styleBlocks(html)
  const css = blocks.join('\n')
  const masked = maskCommentsAndStrings(css)
  const outside = html.replace(/<style(?:\s[^>]*)?\/?>[\s\S]*?<\/style\s*>/gi, '')
  const font = scanFont(css)
  const radius = scanRadius(css)
  const spacing = scan(css)
  const jsTokens = lexJs(js).tokens
  const jsStyleWrites = []
  jsTokens.forEach((token, idx) => {
    if (token.kind !== 'name' || token.value !== 'style') return
    const next = jsTokens[idx + 1], after = jsTokens[idx + 2]
    if ((next?.value === '.' || next?.value === '?.') && after?.kind === 'name') jsStyleWrites.push(after.value)
    else if (next?.value === '[' || (next?.value === '?.' && after?.value === '[')) jsStyleWrites.push('[]')
    else jsStyleWrites.push('(style)')
  })
  const jsStyleApiNames = new Set(['cssText', 'setProperty', 'removeProperty', 'adoptedStyleSheets', 'insertRule', 'deleteRule', 'replaceSync', 'registerProperty', 'setAttribute', 'setAttributeNS', 'getAttributeNode', 'attributes', 'classList', 'innerHTML', 'outerHTML', 'insertAdjacentHTML', 'textContent', 'innerText', 'styleSheets', 'CSSStyleSheet', 'createElement', 'querySelector', 'querySelectorAll', 'assign', 'Reflect', 'Proxy', 'defineProperty', 'defineProperties', 'getOwnPropertyDescriptor', 'setPrototypeOf', '__lookupGetter__', 'eval', 'Function', 'require', 'removeAttribute', 'toggleAttribute', 'className', 'hidden', 'id', 'remove', 'appendChild', 'append', 'prepend', 'before', 'after', 'insertBefore', 'replaceWith', 'replaceChildren', 'animate', 'attachShadow', 'FontFace', 'sheet', 'disabled', 'write', 'writeln', 'setTimeout', 'setInterval', 'setHTML', 'setHTMLUnsafe', 'createContextualFragment', 'createElementNS', 'importNode', 'adoptNode', 'execCommand', 'showPopover', 'hidePopover', 'togglePopover', '__defineSetter__', '__defineGetter__', 'Worker', 'importScripts', 'designMode', 'contentEditable', 'attributeStyleMap', 'createAttribute', 'createAttributeNS', 'setAttributeNode', 'setAttributeNodeNS', 'removeChild', 'replaceChild', 'insertAdjacentElement', 'insertAdjacentText', 'insertNode', 'cloneNode', 'DOMParser', 'Animation', 'KeyframeEffect', 'timeline', 'customElements', 'constructor', 'globalThis', 'getOwnPropertyDescriptors', 'getOwnPropertySymbols', 'data', 'nodeValue', 'appendData', 'firstChild', 'firstElementChild', 'childNodes', 'children', 'parentNode', 'parentElement', 'ownerDocument', 'documentElement', 'head', 'createRange', 'extractContents', 'surroundContents', 'deleteContents', 'getElementsByTagName', 'getElementsByClassName', 'getElementsByName'])
  return {
    htmlTags: [...html.matchAll(/<[^>]*>/g)].map(m => m[0]),
    styleBlocks: blocks.length,
    styleOpenTags: [...html.matchAll(/<style(?:\s[^>]*)?\/?>/gi)].map(m => m[0]),
    scriptTags: [...outside.matchAll(/<script\b[^>]*>/gi)].map(m => m[0]),
    inlineHandlers: [...outside.matchAll(/[\s\/]on[a-z]+\s*=/gi)].length,
    hintTags: [...outside.matchAll(/<div\b[^>]*>/gi)].map(m => m[0]),
    canvasTags: [...outside.matchAll(/<canvas\b[^>]*>/gi)].map(m => m[0]),
    cssSelectors: [...masked.matchAll(/(?:^|})([^{}]+)\{/g)].map(m => m[1].trim()),
    stylesheetLinks: [...outside.matchAll(/<link\b[^>]*>/gi)].map(m => m[0]),
    styleAttrs: [...outside.matchAll(/[\s\/]style\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi)].map(m => m[1]),
    imports: [...masked.matchAll(/@import\b/gi)].length,
    customProps: [...masked.matchAll(/(?:^|[;{])[ \t\n\r\f]*(--[\w-]+)[ \t\n\r\f]*:/g)].map(m => m[1]),
    varRefs: [...masked.matchAll(/(?<![\w-])var\([ \t\n\r\f]*(--[\w-]+)/gi)].map(m => m[1]),
    fontDecls: declPairs(font.font).map(([prop, value]) => [prop, value.replace(/" +"/g, '""')]),
    spacingDecls: declPairs(spacing.decls),
    radiusDecls: declPairs(radius.radius),
    allDecls: [...masked.matchAll(/(?:^|[;{])[ \t\n\r\f]*([-\w\\]+)[ \t\n\r\f]*:([^;}]+)/g)].map(m => [m[1].toLowerCase(), m[2].replace(/[ \t\n\r\f]+/g, ' ').trim()]),
    insetDecls: [...masked.matchAll(/(?:^|[;{])[ \t\n\r\f]*(top|right|bottom|left|inset(?:-[a-z]+)*)[ \t\n\r\f]*:([^;}]+)/gi)].map(m => [m[1].toLowerCase(), m[2].trim()]),
    fontPx: pxPairs(font.px),
    spacingPx: pxPairs(spacing.px),
    radiusPx: pxPairs(radius.px),
    fontExact: font.exact.length,
    spacingExact: spacing.exact.length,
    radiusExact: radius.exact.length,
    tokenUses: font.tokenUses + spacing.tokenUses + radius.tokenUses,
    jsStyleWrites,
    jsStyleApis: jsTokens.filter(token => token.kind === 'name' && jsStyleApiNames.has(token.value)).map(token => token.value),
    jsComputedAccess: jsTokens.filter((token, idx) => token.value === '[' && (jsTokens[idx - 1]?.cat === 'value' || jsTokens[idx - 1]?.value === '?.' || jsTokens[idx - 1]?.value === '}')).length,
    jsImports: js.split(/\r\n|[\n\r\u2028\u2029]/).filter(line => /^import\s/.test(line)),
    jsStrings: [...lexJs(js).masked.matchAll(/'[^'\n]*'|"[^"\n]*"/g)].map(m => js.slice(m.index, m.index + m[0].length)),
    jsTemplates: jsTokens.filter(token => token.kind === 'templateStart').length,
    jsModuleTokens: jsTokens.filter(token => token.kind === 'name' && (token.value === 'import' || token.value === 'export')).map(token => token.value),
    jsDynamicImports: jsTokens.filter((token, idx) => token.value === 'import' && jsTokens[idx + 1]?.value === '(').length,
  }
}

const EXPECTED = {
  htmlTags: ['<!doctype html>', '<html lang="zh-Hant">', '<head>', '<meta charset="utf-8">', '<meta name="viewport" content="width=device-width,initial-scale=1">', '<title>', '</title>', '<style>', '</style>', '</head>', '<body>', '<canvas id="cv" aria-label="截圖框選區域">', '</canvas>', '<div id="hint" role="status">', '</div>', '<script type="module" src="shot.js">', '</script>', '</body>', '</html>'],
  styleBlocks: 1,
  styleOpenTags: ['<style>'],
  scriptTags: ['<script type="module" src="shot.js">'],
  inlineHandlers: 0,
  hintTags: ['<div id="hint" role="status">'],
  canvasTags: ['<canvas id="cv" aria-label="截圖框選區域">'],
  cssSelectors: ['html,body', 'canvas', '#hint'],
  stylesheetLinks: [],
  styleAttrs: [],
  imports: 0,
  customProps: [],
  varRefs: [],
  fontDecls: [['font', '14px "","",sans-serif']],
  spacingDecls: [['margin', '0'], ['padding', '6px 14px']],
  radiusDecls: [['border-radius', '4px']],
  allDecls: [['margin', '0'], ['width', '100%'], ['height', '100%'], ['overflow', 'hidden'], ['background', '#000'], ['cursor', 'crosshair'], ['user-select', 'none'], ['display', 'block'], ['width', '100vw'], ['height', '100vh'], ['position', 'fixed'], ['top', '14px'], ['left', '50%'], ['transform', 'translateX(-50%)'], ['padding', '6px 14px'], ['border-radius', '4px'], ['background', 'rgba(10,24,40,.82)'], ['color', '#fff'], ['font', '14px " "," ",sans-serif'], ['pointer-events', 'none']],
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
  jsComputedAccess: 0,
  jsImports: [
    "import { dragRect, physicalToCss, selectionToPhysical, sizeLabelPos, validSelection } from '../../lib/photo/shot.mjs'",
    "import { shotOverlayApi as api } from '../../lib/core/tauri.mjs'",
    "import { installUiLog } from '../../lib/core/ui-log.mjs'",
    "import { winSize as view } from '../../lib/core/win-size.mjs'",
  ],
  jsStrings: ["'../../lib/photo/shot.mjs'", "'../../lib/core/tauri.mjs'", "'../../lib/core/ui-log.mjs'", "'../../lib/core/win-size.mjs'", "'shot'", "'m'", "'cv'", "'hint'", "'2d'", "'rgba(0,0,0,.45)'", "'#1e88e5'", "'rgba(10,24,40,.85)'", "'#fff'", "'middle'", "'image/png'", "'pointerdown'", "'none'", "'pointermove'", "'pointerup'", "'contextmenu'", "'keydown'", "'Escape'"],
  jsTemplates: 2,
  jsModuleTokens: ['import', 'import', 'import', 'import'],
  jsDynamicImports: 0,
}

test('#2105 shot 內嵌樣式：全樹唯一 <style> 表面恰釘，字級 font 14px 一條、間距 margin 0 與 padding 6px 14px 兩條、圓角 4px 一條、定位 position fixed、top 14px、left 50%、transform translateX(-50%)，全部宣告逐條恰釘，token 用處零（此頁不載 kit.css，var 引用無定義），JS 改樣式恰一處 hint.style.display，新增寫死／間接引用／第二個樣式來源都要更新守門', () => {
  const html = read('ui/pages/shot/shot.html')
  const js = read('ui/pages/shot/shot.js')
  assert.deepEqual(measure(html, js), EXPECTED)
  assert.match(html, /font:14px "Microsoft JhengHei","Segoe UI",sans-serif/, '提示字型串恰釘，換字型要在同一張 PR 更新這支守門')
  assert.ok(!/kit\.css/.test(html), 'shot 是獨立覆蓋視窗、不載 kit.css；要改用 token 先載入並在同一張 PR 更新這支守門')
})

test('#2105 shot 內嵌樣式掃描規則：加宣告、改值、自訂變數間接寫死、假 var、廠商前綴、第二個 <style>、style 屬性、stylesheet link、@import、JS 改樣式的等價寫法（setAttribute、括號存取、Object.assign、間接變數、計算式成員、unicode 跳脫、行內處理器、額外 script／import）都抓得到，註釋裡的假宣告不誤殺', () => {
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
  drift(html, js + "\nhint.setAttribute('style', 'padding:8px;font-size:99px')\n")
  drift(html, js + "\nhint.setAttributeNS(null, 'style', 'padding:8px')\n")
  drift(html, js + "\nhint.setAttribute('sty' + 'le', 'padding:8px')\n")
  drift(html, js + "\nhint.style['padding'] = '8px'\n")
  drift(html, js + "\nhint.style[`padding`] = '8px'\n")
  drift(html, js + "\nObject.assign(hint.style, { padding: '8px' })\n")
  drift(html, js + "\nconst s = hint.style; s.padding = '8px'\n")
  drift(html, js + "\nconst { style } = hint; style.padding = '8px'\n")
  drift(html, js + "\nhint['style'].padding = '8px'\n")
  drift(html, js + "\nconst k = 'style'; hint[k].padding = '8px'\n")
  drift(html, js + "\nhint?.['style'] && (hint.style.padding = '8px')\n")
  drift(html, js + "\nhint.st\\u0079le.padding = '8px'\n")
  drift(html, js + "\nhint /*x*/ . style /*x*/ . padding = '8px'\n")
  drift(html, js + "\nReflect.set(hint, 'style', 'padding:8px')\n")
  drift(html, js + "\nhint.innerHTML = '<span style=\"padding:8px\"></span>'\n")
  drift(html, js + "\ndocument.querySelector('style').textContent = '#hint{padding:8px}'\n")
  drift(html, js + "\nconst el = document.createElement('style'); document.head.appendChild(el)\n")
  drift(html, js + "\neval(\"hint.style.padding = '8px'\")\n")
  drift(html, "import './evil.mjs'\n" + js)
  drift(html, js + "\nimport('./evil.mjs')\n")
  drift(html.replace('<div id="hint"', '<div onclick="this.style.padding=\'8px\'" id="hint"'))
  drift(html.replace('</body>', '<script>hint.style.padding = "8px"</script></body>'))
  drift(html.replace('<style>', '<style id="s">'))
  drift(html.replace('#hint{', '#nope{'))
  drift(html.replace('id="hint"', 'id="hint2"'))
  drift(html, js + "\nhint.id = ''\n")
  drift(html, js + "\nhint.hidden = true\n")
  drift(html, js + "\nhint.className = 'x'\n")
  drift(html, js + "\nhint.remove()\n")
  drift(html, js + "\nhint.animate([{ padding: '8px' }], { fill: 'forwards' })\n")
  drift(html, js + "\ndocument.head.firstElementChild.sheet.disabled = true\n")
  drift(html.replace('position:fixed', 'position:absolute'))
  drift(html.replace('transform:translateX(-50%)', 'transform:translateX(0)'))
  drift(html.replace('</head>', '<style/>#hint{padding:8px}</style></head>'))
  drift(html.replace('<body>', '<body/style="padding:8px">'))
  drift(html.replace('<body>', '<body/onload="hint.style.padding=\'8px\'">'))
  drift(html.replace('</style>', '#hint{all:initial}</style>'))
  drift(html, js + "\nsetTimeout(\"hint.style.padding = '8px'\", 0)\n")
  drift(html, js + "\ndocument.write('<style>#hint{padding:8px}</style>')\n")
  drift(html, js + "\nhint.setHTMLUnsafe('<span style=\"padding:8px\"></span>')\n")
  drift(html, js + "\nhint.attributeStyleMap.set('padding', '99px')\n")
  drift(html, js + "\nconst a = document.createAttribute('style'); a.value = 'padding:99px'; hint.setAttributeNode(a)\n")
  drift(html, js + "\ndocument.head.firstElementChild.firstChild.data = '#hint{padding:99px}'\n")
  drift(html, js + "\nhint.parentNode.removeChild(hint)\n")
  drift(html, js + "\nnew Animation(new KeyframeEffect(hint, [{ padding: '99px' }], { fill: 'forwards' }), document.timeline).play()\n")
  drift(html, js + "\nconst { 'style': s } = hint; s.padding = '99px'\n")
  drift(html, js + "\nconst { ['sty' + 'le']: s } = hint; s.padding = '99px'\n")
  drift(html, js + "\nconst { 'setAttribute': sa } = Element.prototype; sa.call(hint, 'style', 'padding:99px')\n")
  drift(html, js + "\n;(() => {}).constructor(\"hint.style.padding = '99px'\")()\n")
  drift(html, "import{evil}from'./evil.mjs'\n" + js)
  drift(html, js + "\nexport * from './evil.mjs'\n")
  drift(html, js.replace("hint.style.display = 'none'", "hint.style.display = 'block'"))
  drift(html.replace('</head>', '<base href="https://example.invalid/"></head>'))
  drift(html.replace('</head>', '<meta http-equiv="refresh" content="0"></head>'))
  drift(html.replace('</body>', '<span id="hint">x</span></body>'))
  drift(html.replace('</body>', '<iframe srcdoc="x"></iframe></body>'))
  drift(html.replace('<style>', '<!--<style>').replace('</style>', '</style>-->'))
  drift(html.replace('<div id="hint"', '<template><div id="hint"'))
  drift(html.replace('</head>', '<style\u200b>#hint{padding:99px}</style></head>'))
  drift(html.replace('<html lang="zh-Hant">', '<html lang="zh-Hant" hidden>'))
  assert.deepEqual(measure(html.replace('</style>', '/* #hint{font-size:99px} */</style>'), js), EXPECTED, '註釋裡的假宣告不算')
  assert.deepEqual(measure(html, js + "\n// hint.style.padding = '8px'\n"), EXPECTED, 'JS 註釋裡的假改樣式不算')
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
