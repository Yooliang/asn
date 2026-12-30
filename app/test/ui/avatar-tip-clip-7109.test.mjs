import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const css = rel => readFileSync(new URL('../../ui/' + rel, import.meta.url), 'utf8')
const bodyOf = (text, sel) => [...text.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter(m => m[1].split(',').some(s => s.trim() === sel)).map(m => m[2]).join(';')
const MENU = '.av-menu', TIP = '.me-dp::after'

test('#7109 大頭貼的說明框：字長會換行、寬度有上限，不會被名單欄右邊切掉', () => {
  const tip = bodyOf(css('parts/style-shell.css'), TIP)
  assert.match(tip, /content:attr\(data-tip\)/)
  assert.doesNotMatch(tip, /white-space:nowrap/)
  assert.match(tip, /max-width:200px/)
})

test('#7109 名牌在最下面的外觀，說明框往上開；清新主視窗的名牌在最上面，往下開；都跟換圖選單同一邊', () => {
  const skin = css('themes/shared/skin-common.css'), line = css('themes/line/line.css')
  for (const s of ['modern', 'line']) for (const el of [MENU, TIP]) assert.match(bodyOf(skin, `:root[data-skin="${s}"] .list-pane > .me ${el}`), /top:auto;bottom:calc\(100% \+ 4px\)/, s + ' ' + el)
  for (const el of [MENU, TIP]) assert.match(bodyOf(line, `:root[data-skin="line"] #app.win .list-pane > .me ${el}`), /top:calc\(100% \+ 4px\);bottom:auto/, el)
})
