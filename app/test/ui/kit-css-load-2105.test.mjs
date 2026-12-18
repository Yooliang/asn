import { test } from 'node:test'
import assert from 'node:assert/strict'
import { loadsKitCss } from '../helpers/kit-css-load.mjs'

const kit = '../../themes/base/kit.css'
const real = `<link rel="stylesheet" href="${kit}">`

test('#2105 kit.css 載入判定：註釋與不會被瀏覽器當元素解析的內容裡的假連結不算載入', () => {
  for (const html of [
    `<!-- ${real} -->`,
    `<!-- ${real}`,
    ...['noscript', 'template', 'script', 'style', 'textarea', 'title', 'xmp', 'iframe', 'noembed', 'noframes', 'svg', 'math'].map(t => `<${t}>${real}</${t}>`),
    `<template><template></template>${real}</template>`,
    `<template><script>const s = "</template>"</script>${real}</template>`,
    `<template><noscript></template>${real}</noscript></template>`,
    `<script>const s = "${real}"</script>`,
    `<plaintext>${real}`,
    `<div title="${real}"></div>`,
    `<svg><svg></svg>${real}</svg>`,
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
    `<link rel="stylesheet" media="only screen" href="${kit}">`,
    `<link rel="stylesheet" media="not print" href="${kit}">`,
    `<link rel="stylesheet" type="text/css" href="${kit}">`,
    `<link rel="stylesheet" href="other.css">${real}`,
    `<noscript>${real}</noscript>${real}`,
    `<svg/>${real}`,
    `${real}<base href="https://example.com/">`,
  ]) assert.equal(loadsKitCss(html), true, html)
})
