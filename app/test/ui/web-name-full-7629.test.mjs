import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

const css = fs.readFileSync(new URL('../../ui/parts/style-shell.css', import.meta.url), 'utf8')
const rulesOf = id => [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter(m => m[1].split(',').some(s => s.trim() === id)).map(m => m[2]).join(';').replace(/\s/g, '').split(';').filter(Boolean)

test('#7629 網頁版取名那一頁跟登入頁一樣鋪滿整個視窗', () => {
  for (const id of ['#web-login', '#web-name']) {
    const got = rulesOf(id)
    for (const want of ['position:fixed', 'inset:0', 'display:flex', 'flex-direction:column']) assert.ok(got.includes(want), `${id} 少了 ${want}：${got}`)
  }
})
