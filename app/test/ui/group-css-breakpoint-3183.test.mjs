import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const GROUP_CSS = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'ui', 'themes', 'base', 'group.css')
const css = fs.readFileSync(GROUP_CSS, 'utf8').replace(/\r\n/g, '\n').replace(/\/\*[\s\S]*?\*\//g, '')

function mediaBlocks(text) {
  const out = []
  const re = /@media\s*([^{]*)\{/g
  for (let m; (m = re.exec(text));) {
    let depth = 1, i = re.lastIndex
    while (i < text.length && depth > 0) { if (text[i] === '{') depth++; else if (text[i] === '}') depth--; i++ }
    out.push({ cond: m[1].trim(), body: text.slice(re.lastIndex, i - 1) })
  }
  return out
}

const widthsOf = cond => [...cond.matchAll(/\b(min|max)-width\s*:\s*([\d.]+)px/g)].map(w => ({ kind: w[1], value: Number(w[2]) }))

test('群組面板是抽屜還是小窗由頁面的窄版判斷決定，group.css 不再自己放斷點', () => {
  const html = fs.readFileSync(new URL('../../ui/pages/list/list.html', import.meta.url), 'utf8')
  assert.match(html, /<group-sheet [^>]*:layout="paneOnly \? 'stack' : 'split'"/)
  assert.deepEqual(mediaBlocks(css).filter(b => b.body.includes('.gs-panel')).map(b => b.cond), [])
})

test('group.css 的寬度斷點裡沒有 560', () => {
  const stale = mediaBlocks(css).filter(b => widthsOf(b.cond).some(w => w.value === 560)).map(b => b.cond)
  assert.deepEqual(stale, [])
})

test('貼齊下緣與圓角交給共用抽屜，group.css 不自己排群組面板的位置', () => {
  assert.doesNotMatch(css, /:has\(> \.gs-panel\)/)
  for (const [, body] of css.matchAll(/\.gs-panel(?:\.[\w-]+)?\{([^}]*)\}/g)) assert.doesNotMatch(body, /border-radius|align-items|position/)
})
