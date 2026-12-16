import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { SINGLE_PANE_BELOW } from '../../ui/lib/roster/merge.mjs'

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

test('群組面板的寬版外觀斷點是窄版門檻，不是 560', () => {
  const blocks = mediaBlocks(css).filter(b => b.body.includes('.gs-panel'))
  assert.equal(blocks.length, 1, `group.css 應該剛好有一個寫到 .gs-panel 的 @media，現在有 ${blocks.length} 個`)
  const widths = widthsOf(blocks[0].cond)
  assert.deepEqual(widths, [{ kind: 'min', value: SINGLE_PANE_BELOW }], `群組面板的寬版斷點要是 min-width:${SINGLE_PANE_BELOW}px（窄版＝寬度小於 ${SINGLE_PANE_BELOW}），現在是 ${blocks[0].cond}`)
})

test('group.css 的寬度斷點裡沒有 560', () => {
  const stale = mediaBlocks(css).filter(b => widthsOf(b.cond).some(w => w.value === 560)).map(b => b.cond)
  assert.deepEqual(stale, [])
})

test('窄版（小於門檻）時群組面板是底部升起，寬版才是置中卡片', () => {
  const base = css.match(/:has\(> \.gs-panel\)\{[^}]*\}/)[0]
  assert.match(base, /align-items:flex-end/)
  const wide = mediaBlocks(css).find(b => b.body.includes('.gs-panel'))
  assert.match(wide.body, /:has\(> \.gs-panel\)\{align-items:center;padding:var\(--sp-3\)\}/)
  assert.match(wide.body, /\.gs-panel\{[^}]*border-radius:10px/)
})
