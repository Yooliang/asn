import fs from 'node:fs'
import path from 'node:path'
import { scanTextCounts, HINT_RE } from './hint-classes-scan.mjs'
import { stripHtmlComments, stripSlashComments } from './name-key-strip.mjs'

export const KIT_EXT = new Set(['.html', '.js', '.mjs'])
const SKIP_DIRS = new Set(['vendor', 'node_modules'])

const walk = dir => fs.readdirSync(dir, { withFileTypes: true }).flatMap(e =>
  e.isDirectory() ? (SKIP_DIRS.has(e.name) ? [] : walk(path.join(dir, e.name))) : KIT_EXT.has(path.extname(e.name)) ? [path.join(dir, e.name)] : [])

export const withoutComments = (text, ext) => (ext === '.html' ? stripHtmlComments(text) : stripSlashComments(text, { htmlInStrings: true }))

export function uiEntries(appRoot) {
  return walk(path.join(appRoot, 'ui')).map(f => ({
    rel: path.relative(appRoot, f).split(path.sep).join('/'),
    text: fs.readFileSync(f, 'utf8').replace(/\r\n/g, '\n'),
  }))
}

const TAG = String.raw`(?:"[^"]*"|'[^']*'|[^<>"'])*`
const BLOCK_RE = new RegExp(String.raw`<asn-actions\b${TAG}>([\s\S]*?)</asn-actions>`, 'g')
const BUTTON_RE = new RegExp(String.raw`<asn-button\b(${TAG})>([\s\S]*?)</asn-button>`, 'g')
const CANCEL_CLICK = /^(?:\$emit\('(?:no|[\w-]*(?:cancel|dismiss)[\w-]*)'\)|(?:act|emit)\('[\w-]*(?:cancel|dismiss)[\w-]*'\)|(?:on)?(?:cancel|dismiss)\w{0,12}(?:\(\))?)$/i
const CANCEL_TEXT = /^(?:取消|先不要|不要)$/
const clickOf = attrs => (attrs.match(/@click(?:\.\w+)*="([^"]*)"/) ?? [])[1]?.trim() ?? ''
const isCancel = (attrs, inner) => {
  const label = inner.replace(/<[^>]*>/g, '').trim()
  if (/^取消.+/.test(label)) return false
  return CANCEL_CLICK.test(clickOf(attrs)) || CANCEL_TEXT.test(label)
}

export function buttonsOf(block) {
  return [...block.matchAll(BUTTON_RE)].map(m => ({
    cancel: isCancel(m[1], m[2]),
    primary: /level="primary"/.test(m[1]),
    label: m[2].trim(),
  }))
}

export function orderProblems(buttons) {
  const out = []
  if (!buttons.some(b => b.cancel) || !buttons.some(b => !b.cancel)) return out
  const firstOther = buttons.findIndex(b => !b.cancel)
  if (buttons.some((b, i) => b.cancel && i > firstOther)) out.push('取消要在所有其他按鈕的左邊')
  if (buttons.some(b => b.cancel && b.primary)) out.push('取消不能是主要鈕')
  const lastPrimary = buttons.map(b => b.primary).lastIndexOf(true)
  if (lastPrimary >= 0 && (lastPrimary !== buttons.length - 1 || buttons.filter(b => b.primary).length > 1)) out.push('主要鈕要在最右邊，而且只有一顆')
  return out
}

export function scanActions(entries) {
  const blocks = []
  for (const { rel, text } of entries) {
    const clean = withoutComments(text, path.extname(rel))
    for (const m of clean.matchAll(BLOCK_RE)) {
      const buttons = buttonsOf(m[1])
      blocks.push({ at: `${rel}:${clean.slice(0, m.index).split('\n').length}`, buttons, problems: orderProblems(buttons) })
    }
  }
  return blocks
}

const CONFIRM_CLASS = { test: n => /^(?!asn-|is-|has-)(?:.*-)?[a-z]*confirm[a-z]*(?:-.*)?$/.test(n) }
const CONFIRM_TEXT = /(?<=>\s*)確定要[^"'`<>{}\n]{0,40}[嗎？?]/g
const CONFIRM_CALL = /\b(?:window|globalThis)\.confirm\s*\(/g

const blankKitConfirm = text => text.replace(new RegExp(String.raw`<asn-confirm\b${TAG}>`, 'g'), s => ' '.repeat(s.length))

const bump = (map, key, n = 1) => { if (n > 0) map.set(key, (map.get(key) ?? 0) + n) }

export function scanConfirm(entries) {
  const out = new Map()
  for (const { rel, text } of entries) {
    const ext = path.extname(rel)
    const plain = blankKitConfirm(text)
    for (const [n, c] of scanTextCounts(plain, ext, { re: CONFIRM_CLASS, roleAny: false })) bump(out, `class:${n}（${rel}）`, c)
    const clean = withoutComments(plain, ext)
    bump(out, `text:確定要…嗎（${rel}）`, (clean.match(CONFIRM_TEXT) ?? []).length)
    bump(out, `call:window.confirm（${rel}）`, (clean.match(CONFIRM_CALL) ?? []).length)
  }
  return out
}

export const STATUS_CATEGORIES = Object.freeze({
  error: { label: '錯誤字', segments: ['err', 'error', 'errors', 'bad', 'fail', 'failed'] },
  empty: { label: '空狀態', segments: ['empty'] },
  loading: { label: '載入中', segments: ['loading', 'loader', 'spin', 'spinner'] },
})
const LOADING_TEXT = /(?:載入|讀取)中(?![斷止])|請稍候|稍等(?!\s*[一二兩三四五六七八九十\d])/g
const statusClass = segs => ({ test: n => !/^(?:asn|is|has)-/.test(n) && !HINT_RE.test(n) && n.split('-').some(s => segs.includes(s)) })

export function scanStatus(entries) {
  const out = new Map()
  for (const { rel, text } of entries) {
    const ext = path.extname(rel)
    for (const cat of Object.values(STATUS_CATEGORIES)) {
      for (const [n, c] of scanTextCounts(text, ext, { re: statusClass(cat.segments), roleAny: false })) bump(out, `${cat.label}：class:${n}（${rel}）`, c)
    }
    bump(out, `載入中：text:不是「正在讀取…」的寫法（${rel}）`, (withoutComments(text, ext).match(LOADING_TEXT) ?? []).length)
  }
  return out
}

export const sumOf = map => [...map.values()].reduce((a, b) => a + b, 0)
export const sumWhere = (map, prefix) => sumOf(new Map([...map].filter(([k]) => k.startsWith(prefix))))

export function compareCounts(baseline, actual) {
  const base = baseline instanceof Map ? baseline : new Map(Object.entries(baseline ?? {}))
  const grew = []
  const stale = []
  for (const [k, n] of actual) if (n > (base.get(k) ?? 0)) grew.push(`${k}：${base.get(k) ?? 0} → ${n}`)
  for (const [k, n] of base) if ((actual.get(k) ?? 0) < n) stale.push(`${k}：${n} → ${actual.get(k) ?? 0}`)
  return { grew: grew.sort(), stale: stale.sort() }
}

export function lowered(baseline, actual) {
  const out = {}
  for (const k of Object.keys(baseline).sort()) {
    const n = Math.min(baseline[k], actual.get(k) ?? 0)
    if (n > 0) out[k] = n
  }
  return out
}

const section = obj => `{\n${Object.keys(obj).sort().map(k => `  ${JSON.stringify(k)}: ${obj[k]}`).join(',\n')}\n }`

export const serializeGolden = g => `{\n "note": ${JSON.stringify(g.note)},\n "confirm": ${section(g.confirm)},\n "status": ${section(g.status)}\n}\n`
