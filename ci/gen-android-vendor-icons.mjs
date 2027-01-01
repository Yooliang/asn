import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { isMainScript } from '../build/lib/root.mjs'
import { vendorIconSvg } from '../app/ui/lib/roster/vendor-icons.mjs'

const RES = fileURLToPath(new URL('../app/src-tauri/gen/android/app/src/main/res/', import.meta.url))
const VENDORS = ['claude', 'codex', 'gemini', 'grok', 'minimax', 'deepseek']
const PICTURES = ['muse']
const ARGS = { m: 2, l: 2, h: 1, v: 1, c: 6, s: 4, q: 4, t: 2, a: 7, z: 0 }
const NUMBER = /^[\s,]*([+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)/i
const FLAG = /^[\s,]*([01])/

export function spacedPath(d) {
  const out = []
  for (const [, op, tail] of d.matchAll(/([a-z])([^a-z]*(?:e[+-]?\d[^a-z]*)*)/gi)) {
    const size = ARGS[op.toLowerCase()]
    if (size === undefined) throw new Error(`看不懂的路徑指令：${op}`)
    let rest = tail
    let now = op
    if (!size) out.push(op)
    while (size && rest.replace(/[\s,]/g, '')) {
      const nums = []
      for (let i = 0; i < size; i++) {
        const hit = (op.toLowerCase() === 'a' && (i === 3 || i === 4) ? FLAG : NUMBER).exec(rest)
        if (!hit) throw new Error(`路徑的數字不夠：${op}${rest.slice(0, 20)}`)
        nums.push(String(Number(hit[1])))
        rest = rest.slice(hit[0].length)
      }
      out.push(`${now}${nums.join(',')}`)
      if (op === 'm') now = 'l'
      if (op === 'M') now = 'L'
    }
  }
  return out.join(' ')
}

const attr = (tag, name) => new RegExp(`\\b${name}="([^"]*)"`).exec(tag)?.[1]
const colorOf = (paint, svg) => {
  if (!paint || paint === 'currentColor') return '@color/qw_fg'
  const id = /^url\(#(.+)\)$/.exec(paint)?.[1]
  return id ? null : paint.toUpperCase()
}

function gradient(paint, svg) {
  const id = /^url\(#(.+)\)$/.exec(paint)[1]
  const tag = new RegExp(`<linearGradient\\b[^>]*\\bid="${id}"[^>]*>.*?</linearGradient>`).exec(svg)?.[0]
  if (!tag) throw new Error(`找不到漸層：${id}`)
  const at = name => { const v = attr(tag, name) ?? '0'; return v.endsWith('%') ? Number((parseFloat(v) * 0.24).toFixed(3)) : Number(v) }
  const stops = [...tag.matchAll(/<stop\b[^>]*>/g)].map(([s]) => {
    const alpha = attr(s, 'stop-opacity')
    const hex = attr(s, 'stop-color').slice(1).toUpperCase()
    const at = String(attr(s, 'offset') ?? '0')
    return `                <item android:color="#${alpha === undefined ? '' : Math.round(Number(alpha) * 255).toString(16).padStart(2, '0').toUpperCase()}${hex}" android:offset="${at.endsWith('%') ? parseFloat(at) / 100 : Number(at)}" />`
  })
  return `        <aapt:attr name="android:fillColor">
            <gradient android:type="linear" android:startX="${at('x1')}" android:startY="${at('y1')}" android:endX="${at('x2')}" android:endY="${at('y2')}">
${stops.join('\n')}
            </gradient>
        </aapt:attr>`
}

export function vectorOf(svg) {
  const whole = attr(/<svg[^>]*>/.exec(svg)[0], 'fill')
  const paths = [...svg.matchAll(/<path\b[^>]*>/g)].map(([tag]) => {
    const paint = attr(tag, 'fill') ?? whole
    const rule = (attr(tag, 'fill-rule') ?? attr(/<svg[^>]*>/.exec(svg)[0], 'fill-rule')) === 'evenodd' ? ' android:fillType="evenOdd"' : ''
    const d = spacedPath(attr(tag, 'd'))
    const color = colorOf(paint, svg)
    return color ? `    <path android:fillColor="${color}"${rule} android:pathData="${d}" />` : `    <path${rule} android:pathData="${d}">\n${gradient(paint, svg)}\n    </path>`
  })
  const space = paths.some(p => p.includes('aapt:')) ? ' xmlns:aapt="http://schemas.android.com/aapt"' : ''
  return `<?xml version="1.0" encoding="utf-8"?>
<vector xmlns:android="http://schemas.android.com/apk/res/android"${space} android:width="18dp" android:height="18dp" android:viewportWidth="24" android:viewportHeight="24">
${paths.join('\n')}
</vector>
`
}

export const vendorFiles = () => [
  ...VENDORS.map(v => [`drawable/qw_${v}.xml`, Buffer.from(vectorOf(vendorIconSvg(v)))]),
  ...PICTURES.map(v => [`drawable-nodpi/qw_${v}.png`, Buffer.from(/base64,([^"]+)/.exec(vendorIconSvg(v))[1], 'base64')]),
]

if (isMainScript(import.meta.url)) {
  for (const [file, bytes] of vendorFiles()) fs.writeFileSync(RES + file, bytes)
  console.log(`已寫入 ${vendorFiles().length} 個廠牌圖示`)
}
