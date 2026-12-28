import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const read = (...p) => fs.readFileSync(path.join(root, 'site_official', 'public', ...p), 'utf8').replace(/\r\n/g, '\n')
const html = read('i', 'index.html')
const SHEETS = ['style.css', 'i/i.css']

const cssRules = text => {
  const flat = text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/@media[^{]*\{((?:[^{}]*\{[^{}]*\})*)\s*\}/g, '$1')
  return [...flat.matchAll(/([^{}]+)\{([^{}]*)\}/g)].flatMap(([, sel, body]) => sel.split(',').map(s => ({ sel: s.trim(), body })))
}

const compounds = sel => sel.replace(/\s*[>+~]\s*/g, ' ').split(/\s+/).filter(Boolean)
const specificity = sel => {
  const s = sel.replace(/::?[a-z-]+(\([^)]*\))?/g, m => (m.startsWith('::') ? ' el' : ' .p'))
  return [(s.match(/#[\w-]+/g) ?? []).length, (s.match(/\.[\w-]+|\[[^\]]+\]/g) ?? []).length, (s.match(/(^|[\s>+~])[a-z][\w-]*/gi) ?? []).length]
}
const beats = (a, b) => (a.important !== b.important ? a.important : a.spec.join() !== b.spec.join() ? a.spec.some((v, i) => v > b.spec[i] && a.spec.slice(0, i).every((w, j) => w === b.spec[j])) : a.order > b.order)

const hiddenElements = () => [...html.matchAll(/<([a-z]+)\b([^>]*\shidden\b[^>]*)>/g)].map(([, tag, attrs]) => ({
  tag,
  id: /\sid="([^"]+)"/.exec(attrs)?.[1] ?? '',
  classes: (/\sclass="([^"]+)"/.exec(attrs)?.[1] ?? '').split(/\s+/).filter(Boolean),
}))

const matchesLast = (compound, el) => {
  if (compound === '*') return true
  const tag = /^[a-z][\w-]*/i.exec(compound)?.[0]
  if (tag && tag !== el.tag) return false
  const id = /#([\w-]+)/.exec(compound)?.[1]
  if (id && id !== el.id) return false
  for (const [, c] of compound.matchAll(/\.([\w-]+)/g)) if (!el.classes.includes(c)) return false
  for (const [, a] of compound.matchAll(/\[([^\]=]+)(?:=[^\]]*)?\]/g)) if (a !== 'hidden') return false
  return !/:(?!not\b)/.test(compound.replace(/::?[a-z-]+\([^)]*\)/g, ''))
}
const ancestorsExist = parts => parts.every(p => [...p.matchAll(/\.([\w-]+)/g)].every(([, c]) => new RegExp(`class="[^"]*\\b${c}\\b`).test(html)))

function shownDisplay(el) {
  let order = 0
  const decl = []
  for (const sheet of SHEETS) {
    for (const { sel, body } of cssRules(read(...sheet.split('/')))) {
      order += 1
      const m = /(?:^|;)\s*display\s*:\s*([^;!]+)(!\s*important)?/.exec(body)
      if (!m) continue
      const parts = compounds(sel)
      if (!matchesLast(parts.at(-1), el) || !ancestorsExist(parts.slice(0, -1))) continue
      decl.push({ sel, value: m[1].trim(), important: Boolean(m[2]), spec: specificity(sel), order })
    }
  }
  const win = decl.reduce((best, d) => (best && !beats(d, best) ? best : d), null)
  return win ? win.value : 'none'
}

test('#8600 官網邀請頁：帶 hidden 的元素（連結不完整時的三顆按鈕、邀請碼那行、提示）樣式不會把它們又顯示出來', () => {
  const els = hiddenElements()
  assert.deepEqual(els.map(e => e.id).sort(), ['bad', 'code-row', 'copy', 'no-app', 'open', 'web'])
  for (const el of els) assert.equal(shownDisplay(el), 'none', `#${el.id} 有 hidden 卻還看得到`)
})

test('#8600 檢查本身：帶 hidden、但樣式寫了 display 而沒有對應的 [hidden] 規則，算看得到', () => {
  const el = { tag: 'a', id: 'x', classes: ['btn'] }
  assert.ok(matchesLast('.btn', el) && matchesLast('a.btn[hidden]', el) && !matchesLast('.ghost', el) && !matchesLast('.btn:hover', el))
  assert.deepEqual(specificity('.invite-actions .btn'), [0, 2, 0])
  assert.deepEqual(specificity('.invite [hidden]'), [0, 2, 0])
  const a = { important: false, spec: [0, 2, 0], order: 1 }, b = { important: true, spec: [0, 1, 0], order: 0 }, c = { important: false, spec: [0, 3, 0], order: 0 }
  assert.ok(beats(b, a) && beats(c, a) && !beats(a, c) && beats({ ...a, order: 2 }, a))
})
