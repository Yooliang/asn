import fs from 'node:fs'
import path from 'node:path'
import { walk } from './hint-classes-scan.mjs'

export const TOUCH_KINDS = Object.freeze(['contextmenu', 'hover', 'title', 'drag'])
export const TOUCH_STATUSES = Object.freeze(['已有觸控替代', '變灰說明', '例外', '待補'])

const clean = s => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, 90)
const isCommentLine = line => /^\s*(\/\/|\*|\/\*)/.test(line)
const quoted = (m, i) => m[i] ?? m[i + 1] ?? ''

function contextmenuAnchors(text) {
  const out = []
  for (const line of text.split('\n')) {
    if (isCommentLine(line)) continue
    for (const m of line.matchAll(/(@|v-on:)contextmenu((?:\.[\w]+)*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'))?/g)) {
      const v = quoted(m, 3)
      out.push(clean(`${m[1]}contextmenu${m[2]}${v ? `="${v}"` : ''}`))
    }
    for (const m of line.matchAll(/\bonContextmenu\s*:\s*([^,}]+)/g)) out.push(clean(`onContextmenu: ${m[1]}`))
    for (const m of line.matchAll(/addEventListener\(\s*(['"])contextmenu\1\s*,\s*(.+)$/g)) out.push(clean(`addEventListener(${m[1]}contextmenu${m[1]}, ${m[2]}`))
    for (const m of line.matchAll(/(?<!function )\bblockContextMenu\s*\(([^)]*)\)/g)) out.push(clean(`blockContextMenu(${m[1]})`))
    for (const m of line.matchAll(/v-bind\s*=\s*(?:"(([A-Za-z_$][\w$]*)\([^"]*)"|'(([A-Za-z_$][\w$]*)\([^']*)')/g)) {
      const name = m[2] ?? m[4]
      const defined = new RegExp(`\\b${name}\\s*=\\s*(?:async\\s*)?(?:\\([^)]*\\)|[A-Za-z_$][\\w$]*)\\s*=>`).exec(text)
      let body = defined ? text.slice(defined.index, defined.index + 600) : ''
      const nextDef = body.slice(1).search(/\n\s*(?:const|let|var|function)\s+[A-Za-z_$]/)
      if (nextDef >= 0) body = body.slice(0, nextDef + 1)
      const returnsContextmenu = defined && /onContextmenu|contextmenu/.test(body)
      if (/(?:^(?:press|hold)|(?:Press|Hold))(?=[A-Z]|$)/.test(name) || returnsContextmenu) out.push(clean(`v-bind="${m[1] ?? m[3]}"`))
    }
  }
  return out
}

function hoverCssAnchors(text) {
  const out = []
  const stripped = text.replace(/\/\*[\s\S]*?\*\//g, '')
  for (const m of stripped.matchAll(/([^{}]*:hover[^{}]*)\{([^{}]*)\}/g)) {
    if (/(display|visibility|opacity|content|pointer-events|transform|max-height)\s*:/.test(m[2])) out.push(clean(m[1]))
  }
  return out
}

function hoverAnchors(text, file) {
  const out = hoverCssAnchors(text)
  if (file.endsWith('.css')) return out
  for (const line of text.split('\n')) {
    if (isCommentLine(line)) continue
    for (const m of line.matchAll(/(@|v-on:)(pointerenter|mouseenter|mouseover)((?:\.[\w]+)*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'))?/g)) {
      const v = quoted(m, 4)
      out.push(clean(`${m[1]}${m[2]}${m[3]}${v ? `="${v}"` : ''}`))
    }
    for (const m of line.matchAll(/\bon(Pointerenter|Mouseenter|Mouseover)\s*:\s*([^,}]+)/g)) out.push(clean(`on${m[1]}: ${m[2]}`))
    for (const m of line.matchAll(/addEventListener\(\s*(['"])(pointerenter|mouseenter|mouseover)\1\s*,\s*(.+)$/g)) out.push(clean(`addEventListener(${m[1]}${m[2]}${m[1]}, ${m[3]}`))
  }
  return out
}

function attrValue(attrs, name) {
  const m = attrs.match(new RegExp(`(?<![:\\w-])(?::|v-bind:)?${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`))
  return m ? quoted(m, 1) : null
}

function titleAnchors(text) {
  const out = []
  for (const m of text.matchAll(/<([a-z][a-z0-9-]*)((?:[^>"']|"[^"]*"|'[^']*')*?)>/g)) {
    const [, tag, attrs] = m
    const title = attrValue(attrs, 'title')
    if (title === null) continue
    const aria = attrValue(attrs, 'aria-label')
    if (aria !== null && clean(aria) === clean(title)) continue
    const clsMatch = attrs.match(/(?<![:\w-])class\s*=\s*(?:"([^"]*)"|'([^']*)')/)
    const cls = clsMatch ? quoted(clsMatch, 1) : ''
    out.push(clean(`<${tag}${cls ? ` class="${cls}"` : ''} title="${title}">`))
  }
  return out
}

const DRAG_EVENTS = 'dragstart|dragover|drop|dragend|dragenter|dragleave|auxclick'

function dragAnchors(text) {
  const out = []
  for (const line of text.split('\n')) {
    if (isCommentLine(line)) continue
    for (const m of line.matchAll(new RegExp(`(@|v-on:)(${DRAG_EVENTS})((?:\\.[\\w]+)*)(?:\\s*=\\s*(?:"([^"]*)"|'([^']*)'))?`, 'g'))) {
      const v = quoted(m, 4)
      out.push(clean(`${m[1]}${m[2]}${m[3]}${v ? `="${v}"` : ''}`))
    }
    for (const m of line.matchAll(/\bon(Dragstart|Dragover|Drop|Dragend|Dragenter|Dragleave|Auxclick)\s*:\s*([^,}]+)/g)) out.push(clean(`on${m[1]}: ${m[2]}`))
    for (const m of line.matchAll(new RegExp(`addEventListener\\(\\s*(['"])(${DRAG_EVENTS})\\1\\s*,\\s*(.+)$`, 'g'))) out.push(clean(`addEventListener(${m[1]}${m[2]}${m[1]}, ${m[3]}`))
    for (const m of line.matchAll(/(?<![:\w-])(?::|v-bind:)draggable\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) out.push(clean(`:draggable="${quoted(m, 1)}"`))
    for (const m of line.matchAll(/(?<![:\w-])draggable\s*=\s*(?:"true"|'true'|true(?![\w-]))/g)) {
      const cls = line.slice(0, m.index).match(/class\s*=\s*"([^"]*)"(?![\s\S]*class\s*=\s*")/)?.[1] ?? ''
      out.push(clean(`draggable="true"${cls ? ` class="${cls}"` : ''}`))
    }
    for (const m of line.matchAll(/(?<![:\w-])draggable(?![\w-])(?!\s*=)/g)) {
      const cls = line.slice(0, m.index).match(/class\s*=\s*"([^"]*)"(?![\s\S]*class\s*=\s*")/)?.[1] ?? ''
      out.push(clean(`draggable${cls ? ` class="${cls}"` : ''}`))
    }
  }
  return out
}

export function scanTouchText(file, text) {
  const byKind = {
    contextmenu: contextmenuAnchors(text),
    hover: hoverAnchors(text, file),
    title: file.endsWith('.css') ? [] : titleAnchors(text),
    drag: file.endsWith('.css') ? [] : dragAnchors(text),
  }
  const items = []
  for (const kind of TOUCH_KINDS) {
    const seen = new Map()
    for (const anchor of byKind[kind]) {
      const n = (seen.get(anchor) ?? 0) + 1
      seen.set(anchor, n)
      const key = `${kind}|${file}|${anchor}${n > 1 ? `#${n}` : ''}`
      items.push({ key, kind, file, anchor })
    }
  }
  return items
}

export function scanTouchUi(appRoot) {
  const uiRoot = path.join(appRoot, 'ui')
  const files = walk(uiRoot)
    .map(f => path.relative(appRoot, f).split(path.sep).join('/'))
    .filter(f => /\.(mjs|js|html|css)$/.test(f) && !f.startsWith('ui/pages/m/'))
    .sort()
  const items = []
  for (const file of files) items.push(...scanTouchText(file, fs.readFileSync(path.join(appRoot, file), 'utf8')))
  items.sort((a, b) => a.key.localeCompare(b.key))
  return { files, items }
}

export function compareTouchInventory(baselineItems, foundItems) {
  const base = new Set(baselineItems.map(i => i.key))
  const found = new Set(foundItems.map(i => i.key))
  return {
    unregistered: [...found].filter(k => !base.has(k)).sort(),
    stale: [...base].filter(k => !found.has(k)).sort(),
  }
}
