import { test } from 'node:test'
import assert from 'node:assert/strict'
import { loadsKitCss } from '../helpers/kit-css-load.mjs'

const kit = '../../themes/base/kit.css'
const real = `<link rel="stylesheet" href="${kit}">`

test('#2105 kit.css 載入判定：註釋與不會被瀏覽器當元素解析的內容裡的假連結不算載入', () => {
  for (const html of [
    `<!-- ${real} -->`,
    `<!-- ${real}`,
    ...['noscript', 'template', 'script', 'style', 'textarea', 'title', 'xmp', 'iframe', 'noembed', 'noframes', 'svg', 'math', 'select', 'frameset'].map(t => `<${t}>${real}</${t}>`),
    `<template><template></template>${real}</template>`,
    `<template><script>const s = "</template>"</script>${real}</template>`,
    `<template><noscript></template>${real}</noscript></template>`,
    `<script>const s = "${real}"</script>`,
    `<script><!--<script></script>${real}</script>`,
    `<plaintext>${real}`,
    `<div title="${real}"></div>`,
    `<svg><svg></svg>${real}</svg>`,
    `<?xml ${real} ?>`,
    `<!foo ${real}>`,
    `<![CDATA[${real}]]>`,
    `<!DOCTYPE foo ${real}>`,
    `<!DOCTYPE html [ <!ENTITY x "${real}"> ]>`,
    `</ foo ${real}>`,
    `<template><div title="</template>">${real}</template>`,
    `<svg><g title="</svg>">${real}</svg>`,
    `<math><mi title='</math>'>${real}</math>`,
    `<select><option title="</select>">${real}</select>`,
    `<svg title=x/>${real}</svg>`,
    `<math title=x/>${real}</math>`,
    `<svg><![CDATA[</svg>]]>${real}</svg>`,
    `<frameset></frameset>${real}`,
  ]) assert.equal(loadsKitCss(html), false, html)
})

test('#2105 kit.css 載入判定：rel 不是 stylesheet、alternate、disabled、type 不對、media 不是畫面都不算載入', () => {
  for (const html of [
    `<link href="${kit}">`,
    `<link rel="icon" href="${kit}">`,
    `<link rel="preload" as="style" href="${kit}">`,
    `<link rel="alternate stylesheet" href="${kit}">`,
    `<link rel="stylesheet alternate" href="${kit}">`,
    `<link data-rel="stylesheet" href="${kit}">`,
    `<link rel="stylesheet" disabled href="${kit}">`,
    `<link rel="stylesheet" disabled="false" href="${kit}">`,
    `<link rel="stylesheet" type="text/plain" href="${kit}">`,
    `<link rel="stylesheet" media="print" href="${kit}">`,
    `<link rel="stylesheet" media="not screen" href="${kit}">`,
    `<link rel="stylesheet" media="speech" href="${kit}">`,
    `<link rel="stylesheet" media="screen-foo" href="${kit}">`,
    `<link rel="stylesheet" media="screen and (max-width: 0px)" href="${kit}">`,
    `<link rel="stylesheet" media="screen and (min-width: 99999px)" href="${kit}">`,
    `<link rel="stylesheet" media="all and (width: 0px)" href="${kit}">`,
    `<link rel="stylesheet" media="not print and (width: 0px)" href="${kit}">`,
    `<link rel="stylesheet" media="only screen and (max-width: 0px)" href="${kit}">`,
    `<link rel="stylesheet" media="screen and" href="${kit}">`,
    `<link rel="stylesheet" media="screen;" href="${kit}">`,
    `<link rel="stylesheet" media="print, screen and (max-width: 0px)" href="${kit}">`,
    `<link rel="stylesheet" integrity="sha256-AAAA" href="${kit}">`,
  ]) assert.equal(loadsKitCss(html), false, html)
})

test('#2105 kit.css 載入判定：重複屬性瀏覽器只認第一個，後面補的真值不算', () => {
  for (const html of [
    `<link rel="stylesheet" href="other.css" href="${kit}">`,
    `<link rel="icon" rel="stylesheet" href="${kit}">`,
    `<link rel="stylesheet" media="print" media="screen" href="${kit}">`,
    `<link rel="stylesheet" type="text/plain" type="text/css" href="${kit}">`,
  ]) assert.equal(loadsKitCss(html), false, html)
  assert.equal(loadsKitCss(`<link rel="stylesheet" href="${kit}" href="other.css">`), true)
})

test('#2105 kit.css 載入判定：href 不是站內相對路徑的 kit.css 不算載入', () => {
  for (const html of [
    'themes/base/kit.css',
    `<link data-href="${kit}">`,
    `<link rel="stylesheet" href="${kit}.evil">`,
    `<link rel="stylesheet" href="${kit}/">`,
    `<link rel="stylesheet" href="https://example.com/themes/base/kit.css">`,
    `<link rel="stylesheet" href="//example.com/themes/base/kit.css">`,
    `<link rel="stylesheet" href="foo/themes/base/kit.css">`,
    `<link rel="stylesheet" href="/themes/base/kit.css">`,
    `<base href="https://example.com/">${real}`,
  ]) assert.equal(loadsKitCss(html), false, html)
})

test('#2105 kit.css 載入判定：真 link 各種寫法都算載入', () => {
  for (const html of [
    real,
    `<link rel='stylesheet' href='${kit}'>`,
    `<LINK REL=stylesheet HREF=${kit}>`,
    `<link href="${kit}" rel="stylesheet">`,
    `<link rel="stylesheet" href="${kit}"/>`,
    `<link rel=stylesheet href=${kit} />`,
    `<link rel="stylesheet" href="./themes/base/kit.css">`,
    `<link rel="stylesheet" href="themes/base/kit.css">`,
    `<link rel="stylesheet" href="${kit}?v=1">`,
    `<link rel="stylesheet" media="screen, print" href="${kit}">`,
    `<link rel="stylesheet" media="print, screen" href="${kit}">`,
    `<link rel="stylesheet" media="all" href="${kit}">`,
    `<link rel="stylesheet" media="only all" href="${kit}">`,
    `<link rel="stylesheet" media="only screen" href="${kit}">`,
    `<link rel="stylesheet" media=" ONLY  SCREEN " href="${kit}">`,
    `<link rel="stylesheet" media="not print" href="${kit}">`,
    `<link rel="stylesheet" media="not speech" href="${kit}">`,
    `<link rel="stylesheet" type="text/css" href="${kit}">`,
    `<link rel="stylesheet" href="other.css">${real}`,
    `<noscript>${real}</noscript>${real}`,
    `<svg/>${real}`,
    `<svg title="x"/>${real}`,
    `<svg title='x'/>${real}`,
    `<math a=b />${real}`,
    `<?xml version="1.0"?>${real}`,
    `<!DOCTYPE html>${real}`,
    `<!DOCTYPE html [ <!ENTITY x "y"> ]>${real}`,
    `<svg><![CDATA[x]]></svg>${real}`,
    `<select></select>${real}`,
    `<select><select>${real}`,
    `<select><input>${real}`,
    `<select><textarea></textarea>${real}`,
    `<script><!-- ${real} --></script>${real}`,
    `${real}<base href="https://example.com/">`,
  ]) assert.equal(loadsKitCss(html), true, html)
})

test('#2105 kit.css 載入判定：剝除拼接假標籤、titled stylesheet set、integration point 內 base、Unicode 小寫化冒充都不算載入', () => {
  const fakeLinkText = `link rel="stylesheet" href="${kit}">`
  for (const html of [
    `<<!--x-->${fakeLinkText}`,
    `<<template></template>${fakeLinkText}`,
    `<<script></script>${fakeLinkText}`,
    `<<svg></svg>${fakeLinkText}`,
    `<<!foo>${fakeLinkText}`,
    `<<!DOCTYPE html>${fakeLinkText}`,
    `<</div>${fakeLinkText}`,
    `<<![CDATA[x]]>${fakeLinkText}`,
    `<link rel="stylesheet" title="A" href="other.css"><link rel="stylesheet" title="B" href="${kit}">`,
    `<style title="A">x</style><link rel="stylesheet" title="B" href="${kit}">`,
    `<meta http-equiv="default-style" content="A"><link rel="stylesheet" title="B" href="${kit}">`,
    `<link rel="stylesheet" title="B" href="${kit}"><meta http-equiv="default-style" content="A">`,
    `<svg><foreignObject><base href="https://example.com/"></foreignObject></svg>${real}`,
    `<svg><desc><base href="https://example.com/"></desc></svg>${real}`,
    `<svg><title><base href="https://example.com/"></title></svg>${real}`,
    `<math><annotation-xml encoding="text/html"><base href="https://example.com/"></annotation-xml></math>${real}`,
    `<math><annotation-xml encoding="application/xhtml+xml"><base href="https://example.com/"></annotation-xml></math>${real}`,
    ...['mi', 'mo', 'mn', 'ms', 'mtext'].map(t => `<math><${t}><base href="https://example.com/"></${t}></math>${real}`),
    `<lin\u212a rel="stylesheet" href="${kit}">`,
  ]) assert.equal(loadsKitCss(html), false, html)
  for (const html of [
    `<<!--x-->base href="https://example.com/">${real}`,
    `<<template></template>base href="https://example.com/">${real}`,
    `<link rel="stylesheet" title="B" href="${kit}">`,
    `<link rel="stylesheet" title="A" href="other.css"><link rel="stylesheet" title="A" href="${kit}">`,
    `<link rel="stylesheet" title="A" href="other.css">${real}`,
    `<link rel="alternate stylesheet" title="A" href="other.css"><link rel="stylesheet" title="B" href="${kit}">`,
    `<link rel="stylesheet" title="A"><link rel="stylesheet" title="B" href="${kit}">`,
    `<link rel="stylesheet" title="A" href="other.css"><link rel="stylesheet" title="" href="${kit}">`,
    `<link rel="stylesheet" title="A" href="other.css"><meta http-equiv="default-style" content="B"><link rel="stylesheet" title="B" href="${kit}">`,
    `<meta http-equiv="default-style" content="B"><link rel="alternate stylesheet" title="B" href="${kit}">`,
    `<svg><base href="https://example.com/"></svg>${real}`,
    `<math><base href="https://example.com/"></math>${real}`,
    `<math><annotation-xml encoding="text/plain"><base href="https://example.com/"></annotation-xml></math>${real}`,
    `<svg><foreignObject><svg><base href="https://example.com/"></svg></foreignObject></svg>${real}`,
    `<svg><foreignObject><template><base href="https://example.com/"></template></foreignObject></svg>${real}`,
    `${real}<svg><foreignObject><base href="https://example.com/"></foreignObject></svg>`,
    `<link rel="stylesheet" href="${kit}" data-\u212a="x">`,
  ]) assert.equal(loadsKitCss(html), true, html)
})

test('#2105 kit.css 載入判定：foreign content 內 HTML 名稱分 namespace、結束標籤不穿 template 邊界、template 內 plaintext、SVG style 定義 stylesheet set', () => {
  const base = '<base href="https://example.com/">'
  const kitB = `<link rel="stylesheet" title="B" href="${kit}">`
  for (const html of [
    ...['template', 'select', 'frameset', 'textarea', 'noscript', 'script', 'style', 'xmp', 'iframe', 'noembed', 'noframes', 'plaintext'].map(t => `<svg><${t}><foreignObject>${base}</foreignObject></${t}></svg>${real}`),
    ...['title', 'template', 'select', 'frameset', 'textarea', 'noscript', 'script', 'style', 'xmp', 'iframe', 'noembed', 'noframes', 'plaintext', 'desc', 'foreignObject'].map(t => `<math><${t}><mi>${base}</mi></${t}></math>${real}`),
    `<math><annotation-xml encoding="text/plain"><mi>${base}</mi></annotation-xml></math>${real}`,
    `<svg><template/><foreignObject>${base}</foreignObject></svg>${real}`,
    `<svg><template><div>${base}</div></template></svg>${real}`,
    `<select><template></select>${real}</template></select>`,
    `<svg><foreignObject><template></foreignObject></template>${base}</foreignObject></svg>${real}`,
    `<math><mi><template></mi></template>${base}</mi></math>${real}`,
    `<frameset><template></frameset>${real}</template></frameset>`,
    `<select><template><select></select>${real}</template></select>`,
    `<svg><foreignObject><select></foreignObject></select>${base}</foreignObject></svg>${real}`,
    `<template><template></template>${real}</template>`,
    `<template><plaintext></template>${real}`,
    `<select><template><plaintext></template></select>${real}`,
    `<template><svg><foreignObject><plaintext></foreignObject></svg></template>${real}`,
    `<svg><foreignObject><template><plaintext></template></foreignObject></svg>${real}`,
    `<svg><style title="A">x</style></svg>${kitB}`,
    `<svg><template><style title="A">x</style></template></svg>${kitB}`,
    `<svg><foreignObject><svg><style title="A">x</style></svg></foreignObject></svg>${kitB}`,
    `<svg><style title="A"/></svg>${kitB}`,
    `<svg><template><math><mi>${base}</mi></math></template></svg>${real}`,
    `<math><title><svg><foreignObject>${base}</foreignObject></svg></title></math>${real}`,
    `<svg><foreignObject><svg><template><div>${real}</div></template></svg></foreignObject></svg>`,
    `<math><mi><svg><template><div>${real}</div></template></svg></mi></math>`,
  ]) assert.equal(loadsKitCss(html), false, html)
  for (const html of [
    ...['template', 'select', 'frameset', 'textarea', 'noscript'].map(t => `<svg><${t}>${base}</${t}></svg>${real}`),
    ...['template', 'select', 'frameset', 'textarea', 'noscript'].map(t => `<svg><${t}></${t}>${base}</svg>${real}`),
    `<math><title>${base}</title></math>${real}`,
    `<template><svg><foreignObject>${base}</foreignObject></svg></template>${real}`,
    `<template><select></select></template>${real}`,
    `<template><select></template>${real}`,
    `<svg><foreignObject><template>${base}</template></foreignObject></svg>${real}`,
    `<select><template></template></select>${real}`,
    `<template><select><plaintext></select></template>${real}`,
    `<template><svg><plaintext></plaintext></svg></template>${real}`,
    `<svg><plaintext></plaintext></svg>${real}`,
    `<math><plaintext></plaintext></math>${real}`,
    `<select><plaintext></select>${real}`,
    `<svg><style title="A">x</style></svg><link rel="stylesheet" title="A" href="${kit}">`,
    `<svg><style>x</style></svg>${kitB}`,
    `<svg><style title="A" type="text/plain">x</style></svg>${kitB}`,
    `<template><svg><style title="A">x</style></svg></template>${kitB}`,
    `<math><style title="A">x</style></math>${kitB}`,
    `<select><svg><style title="A">x</style></svg></select>${kitB}`,
    `${kitB}<svg><style title="A">x</style></svg>`,
    `<meta http-equiv="default-style" content="B"><svg><style title="A">x</style></svg>${kitB}`,
    `<svg><template><div>${real}</div></template></svg>`,
  ]) assert.equal(loadsKitCss(html), true, html)
})

test('#2105 kit.css 載入判定：integration point 內未關閉 HTML 元素擋 ancestor 結束標籤、MathML text integration 內 mglyph 與 malignmark 分 namespace', () => {
  const base = '<base href="https://example.com/">'
  const kitB = `<link rel="stylesheet" title="B" href="${kit}">`
  const ancestors = [
    ['<svg><foreignObject>', '</foreignObject>', '</svg>'],
    ['<svg><desc>', '</desc>', '</svg>'],
    ['<math><mi>', '</mi>', '</math>'],
    ['<math><annotation-xml encoding="text/html">', '</annotation-xml>', '</math>'],
  ]
  for (const html of [
    ...ancestors.flatMap(([open, close, outer]) => ['div', 'span', 'foo', 'p'].map(t => `${open}<${t}>${close}${base}${outer}${real}`)),
    `<svg><foreignObject><div><svg></div>${base}</foreignObject></svg>${real}`,
    `<svg><foreignObject><span><svg></span>${base}</foreignObject></svg>${real}`,
    `<math><mi><div><math></div>${base}</mi></math>${real}`,
    `<svg><foreignObject><div/></foreignObject>${base}</svg>${real}`,
    `<math><mi><span/></mi>${base}</math>${real}`,
    ...['mi', 'mo', 'mn', 'ms', 'mtext'].flatMap(t => ['mglyph', 'malignmark'].map(m => `<math><${t}><${m}/>${base}</${t}></math>${real}`)),
    `<math><annotation-xml encoding="text/html"><mglyph>${base}</mglyph></annotation-xml></math>${real}`,
    `<math><annotation-xml encoding="text/html"><mglyph/>${base}</annotation-xml></math>${real}`,
    `<math><annotation-xml encoding="application/xhtml+xml"><malignmark>${base}</malignmark></annotation-xml></math>${real}`,
    `<math><annotation-xml encoding="text/html"><mglyph><style title="A">x</style></mglyph></annotation-xml></math>${kitB}`,
    `<svg><foreignObject><mglyph>${base}</mglyph></foreignObject></svg>${real}`,
    `<math><mi><div><mglyph>${base}</mglyph></div></mi></math>${real}`,
    `<math><mi><mglyph></mglyph>${base}</mi></math>${real}`,
    `<math><mi><mglyph/><style title="A">x</style></mi></math>${kitB}`,
    `<math><mi><mglyph><div>${base}</div></mglyph></mi></math>${real}`,
    `<math><mi><mglyph><span>${base}</span></mglyph></mi></math>${real}`,
    `<math><mi><mglyph><meta http-equiv="default-style" content="A"></mglyph></mi></math>${kitB}`,
    `<svg><title><div></title>${base}</svg>${real}`,
    `<svg><foreignObject><div></foreignObject></svg>${base}${real}`,
    `<math><annotation-xml encoding="text/html"><mglyph></annotation-xml>${base}</math>${real}`,
    `<svg><foreignObject><mglyph></foreignObject>${base}</svg>${real}`,
    `<math><mi><foo/></mi>${base}</math>${real}`,
  ]) assert.equal(loadsKitCss(html), false, html)
  for (const html of [
    ...ancestors.flatMap(([open, close, outer]) => ['div', 'span', 'foo', 'p'].map(t => `${open}<${t}></${t}>${close}${base}${outer}${real}`)),
    `<svg><foreignObject><br></foreignObject>${base}</svg>${real}`,
    `<svg><foreignObject><img src="x"></foreignObject>${base}</svg>${real}`,
    `<svg><foreignObject><div><svg></svg></div></foreignObject>${base}</svg>${real}`,
    `<svg><foreignObject><div><svg></div></foreignObject>${base}</svg>${real}`,
    ...['mi', 'mo', 'mn', 'ms', 'mtext'].flatMap(t => ['mglyph', 'malignmark'].map(m => `<math><${t}><${m}>${base}</${m}></${t}></math>${real}`)),
    `<math><mi><mglyph><style title="A">x</style></mglyph></mi></math>${kitB}`,
    `<math><mtext><malignmark><style title="A">x</style></malignmark></mtext></math>${kitB}`,
    `<math><mi><mglyph><mglyph></mglyph>${base}</mglyph></mi></math>${real}`,
    `<math><mi><malignmark><foo>${base}</foo></malignmark></mi></math>${real}`,
    `<svg><foreignObject><div></foreignObject></div></foreignObject>${base}</svg>${real}`,
    `<svg><foreignObject><wbr></foreignObject>${base}</svg>${real}`,
    `<math><mi><mglyph src=x/>${base}</mglyph></mi></math>${real}`,
    `<math><mi><mglyph><foo><style title="A">x</style></foo></mglyph></mi></math>${kitB}`,
    `<math><mi><mglyph><link rel="stylesheet" title="A" href="other.css"></mglyph></mi></math>${kitB}`,
  ]) assert.equal(loadsKitCss(html), true, html)
})
