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
