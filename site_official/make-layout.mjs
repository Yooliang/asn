import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { isMainScript } from '../build/lib/root.mjs'

export const NAV = [
  { key: 'home', label: '首頁', href: '/' },
  { key: 'features', label: '功能', href: '/#features' },
  { key: 'screens', label: '畫面', href: '/#screens' },
  { key: 'download', label: '下載', href: '/#download' },
  { key: 'roadmap', label: '藍圖', href: '/roadmap' },
  { key: 'log', label: '版本更新', href: '/log' },
  { key: 'privacy', label: '隱私權政策', href: '/privacy' },
  { key: 'terms', label: '服務條款', href: '/terms' },
]
export const BRAND = { name: 'Agent Sync Network Messenger', logo: '/img/logo.svg', alt: 'ASN 小機器人' }
export const FOOTER_NAV = ['home', 'roadmap', 'log', 'privacy', 'terms']

export const PAGES = {
  'index.html': { current: null, parts: ['head'] },
  'privacy.html': { current: 'privacy', parts: ['head', 'header', 'footer'] },
  'terms.html': { current: 'terms', parts: ['head', 'header', 'footer'] },
  '404.html': { current: null, parts: ['head', 'header', 'footer'] },
  'roadmap.html': { current: null, parts: ['head'] },
  'log.html': { current: null, parts: ['head'] },
  'skill/index.html': { current: null, parts: ['head', 'header'] },
  'i/index.html': { current: null, parts: ['head', 'header'] },
  'link/index.html': { current: null, parts: ['head'] },
}

const mark = name => ({
  start: `<template data-layout="${name}:start"></template>`,
  end: `<template data-layout="${name}:end"></template>`,
})
export const markers = mark

const link = (n, current) => `<a href="${n.href}"${n.key === current ? ' aria-current="page"' : ''}>${n.label}</a>`

export const renderHead = () => [
  '<link rel="icon" href="/img/logo.svg" type="image/svg+xml">',
  '<link rel="icon" href="/img/favicon-32.png" type="image/png" sizes="32x32">',
  '<link rel="apple-touch-icon" href="/img/apple-touch-icon.png">',
].join('\n')

export const renderHeader = current => [
  '<header class="top">',
  '  <div class="wrap">',
  `    <a class="brand" href="/"><img class="brand-logo" src="${BRAND.logo}" alt="${BRAND.alt}" width="36" height="36">${BRAND.name}</a>`,
  '    <nav class="nav" aria-label="主選單">',
  ...NAV.map(n => `      ${link(n, current)}`),
  '    </nav>',
  '  </div>',
  '</header>',
].join('\n')

export const renderFooterLinks = () =>
  '<div>' + FOOTER_NAV.map(k => link(NAV.find(n => n.key === k), null)).join('') + '</div>'

const RENDER = {
  head: () => renderHead(),
  header: c => renderHeader(c),
  footer: c => renderFooterLinks(c),
}

export function inject(html, name, body) {
  const { start, end } = mark(name)
  const a = html.indexOf(start)
  const b = html.indexOf(end)
  if (a < 0 || b < a) throw new Error(`找不到 layout:${name} 的標記區段`)
  const indent = /[ \t]*$/.exec(html.slice(0, a))[0]
  const pad = body.split('\n').map(l => indent + l).join('\n')
  return html.slice(0, a + start.length) + '\n' + pad + '\n' + indent + html.slice(b)
}

export function applyLayout(html, page) {
  let out = html
  for (const p of page.parts) out = inject(out, p, RENDER[p](page.current))
  return out
}

if (isMainScript(import.meta.url)) {
  const root = new URL('./public/', import.meta.url)
  for (const [file, page] of Object.entries(PAGES)) {
    const f = fileURLToPath(new URL(file, root))
    const before = fs.readFileSync(f, 'utf8')
    const after = applyLayout(before, page)
    if (after !== before) fs.writeFileSync(f, after)
    console.log(`${after !== before ? '已更新' : '沒變　'} ${path.posix.join('site_official/public', file)}`)
  }
}
