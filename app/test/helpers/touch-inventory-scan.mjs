import fs from 'node:fs'
import path from 'node:path'
import { walk } from './hint-classes-scan.mjs'

export const TOUCH_KINDS = Object.freeze(['contextmenu', 'hover', 'title', 'drag'])
export const TOUCH_STATUSES = Object.freeze(['已有觸控替代', '變灰說明', '例外', '待補'])

const clean = s => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, 90)
const isCommentLine = line => /^\s*(\/\/|\*|\/\*)/.test(line)

function contextmenuAnchors(text) {
  const out = []
  for (const line of text.split('\n')) {
    if (isCommentLine(line)) continue
    for (const m of line.matchAll(/@contextmenu((?:\.[\w]+)*)(?:="([^"]*)")?/g)) out.push(clean(`@contextmenu${m[1]}${m[2] ? `="${m[2]}"` : ''}`))
    for (const m of line.matchAll(/onContextmenu:\s*([^,}]+)/g)) out.push(clean(`onContextmenu: ${m[1]}`))
    for (const m of line.matchAll(/addEventListener\('contextmenu',\s*(.+)$/g)) out.push(clean(`addEventListener('contextmenu', ${m[1]}`))
    for (const m of line.matchAll(/blockContextMenu\(document\)/g)) out.push('blockContextMenu(document)')
    for (const m of line.matchAll(/v-bind="(\w*PressOf\([^"]*)"/g)) out.push(clean(`v-bind="${m[1]}"`))
  }
  return out
}

function hoverAnchors(text, file) {
  const out = []
  if (file.endsWith('.css')) {
    const stripped = text.replace(/\/\*[\s\S]*?\*\//g, '')
    for (const m of stripped.matchAll(/([^{}]*:hover[^{}]*)\{([^{}]*)\}/g)) {
      if (/(display|visibility|opacity|content|pointer-events)\s*:/.test(m[2])) out.push(clean(m[1]))
    }
    return out
  }
  for (const line of text.split('\n')) {
    if (isCommentLine(line)) continue
    for (const m of line.matchAll(/@(pointerenter|mouseenter|mouseover)="([^"]*)"/g)) out.push(clean(`@${m[1]}="${m[2]}"`))
  }
  return out
}

function titleAnchors(text) {
  const out = []
  for (const m of text.matchAll(/<([a-z][a-z0-9-]*)((?:[^>"']|"[^"]*"|'[^']*')*?)>/g)) {
    const [, tag, attrs] = m
    if (tag.includes('-') && tag !== 'asn-button') continue
    const title = attrs.match(/(?<![:\w-]):?title="([^"]*)"/)
    if (!title) continue
    if (/(?<![:\w-]):?aria-label=/.test(attrs)) continue
    const cls = attrs.match(/(?<![:\w-])class="([^"]*)"/)?.[1] ?? ''
    out.push(clean(`<${tag}${cls ? ` class="${cls}"` : ''} title="${title[1]}">`))
  }
  return out
}

function dragAnchors(text) {
  const out = []
  for (const line of text.split('\n')) {
    if (isCommentLine(line)) continue
    for (const m of line.matchAll(/@(dragstart|dragover|drop|dragend|auxclick)((?:\.[\w]+)*)="([^"]*)"/g)) out.push(clean(`@${m[1]}${m[2]}="${m[3]}"`))
    for (const m of line.matchAll(/:draggable="([^"]*)"/g)) out.push(clean(`:draggable="${m[1]}"`))
    for (const m of line.matchAll(/draggable="true"/g)) {
      const cls = line.slice(0, m.index).match(/class="([^"]*)"(?![\s\S]*class=")/)?.[1] ?? ''
      out.push(clean(`draggable="true"${cls ? ` class="${cls}"` : ''}`))
    }
    for (const m of line.matchAll(/onDragstart:\s*([^,}]+)/g)) out.push(clean(`onDragstart: ${m[1]}`))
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
