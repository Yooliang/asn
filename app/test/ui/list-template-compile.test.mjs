// list.html 的樣板能被 Vue 編譯（寫錯標籤、v-if/v-for 同層之類的錯，執行時整個名單視窗會空白，所以先在這裡擋）
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const { compile } = require('@vue/compiler-dom')

test('list.html 樣板編譯沒有錯誤', () => {
  const html = readFileSync(new URL('../../ui/pages/list/list.html', import.meta.url), 'utf8')
  const m = html.match(/<div id="app"[^>]*>([\s\S]*)<\/div>\s*<script/)
  assert.ok(m, '找得到 #app 樣板')
  const errs = []
  compile(m[1], { onError: e => errs.push(`${e.message} @${e.loc?.start.line ?? '?'}`) })
  assert.deepEqual(errs, [])
})

const read = f => readFileSync(new URL(`../../${f}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')

const appOf = () => {
  const m = /<div id="app"([^>]*)>([\s\S]*)<\/div>\s*<script src="\.\.\/\.\.\/vendor\//.exec(read('ui/pages/list/list.html'))
  assert.ok(m, '找不到 #app 根元素或它後面的 vue 腳本')
  return { attrs: m[1], body: m[2] }
}

test('list.html：根元素 #app 自己的屬性不含 Vue 指令（只有內容會被編譯；根元素的 :class、v-if 都不會生效）', () => {
  const { attrs } = appOf()
  assert.match(attrs, /v-cloak/, '掛載前要用 v-cloak 藏起來')
  assert.doesNotMatch(attrs, /[:@]|v-(if|show|bind|on)/, `#app 屬性：${attrs.trim()}`)
})

test('list.html：樣板用到的 setup 與模組變數都有放進 list.js 的 return（漏回傳＝真機一開就白屏，電腦看不出來）', () => {
  const { body } = appOf()
  const js = read('ui/pages/list/list.js')
  const ret = /\n    return \{([\s\S]*?)\n    \}\n  \},/.exec(js)
  assert.ok(ret, '找不到 setup 的 return 區塊')
  const returned = new Set(ret[1].match(/[A-Za-z_$][\w$]*/g))
  const setupAt = js.indexOf('\n  setup() {')
  assert.ok(setupAt > 0 && setupAt < ret.index, '找不到 setup 的開頭')
  const setupBody = js.slice(setupAt, ret.index)
  const declared = new Set()
  const declare = name => { if (/^[A-Za-z_$][\w$]*$/.test(name)) declared.add(name) }
  for (const x of js.matchAll(/^import ([\s\S]*?) from /gm)) for (const part of x[1].replace(/[{}]/g, ' ').split(',')) declare(part.trim().split(/\s+as\s+/).at(-1))
  for (const x of js.matchAll(/^(?:export )?(?:const|let|async function|function) ([A-Za-z_$][\w$]*)/gm)) declare(x[1])
  for (const x of setupBody.matchAll(/^    (?:const|let|async function|function) ([A-Za-z_$][\w$]*)/gm)) declare(x[1])
  for (const x of setupBody.matchAll(/^    const \{([\s\S]*?)\} = /gm)) for (const part of x[1].split(',')) declare(part.split(':').at(-1).trim())
  const exprs = [...body.matchAll(/\{\{([\s\S]*?)\}\}/g)].map(x => x[1])
  for (const a of body.matchAll(/\s(?:v-[\w:.-]+|:[\w.-]+|@[\w.:-]+)="([^"]*)"/g)) exprs.push(a[1])
  const used = new Set()
  for (const e of exprs) for (const t of e.replace(/'[^']*'/g, '').matchAll(/(?<![.\w$])[A-Za-z_$][\w$]*/g)) used.add(t[0])
  const local = new Set()
  for (const f of body.matchAll(/v-for="\(?([^)"]*?)\)? (?:in|of) /g)) for (const t of f[1].matchAll(/[A-Za-z_$][\w$]*/g)) local.add(t[0])
  const missing = [...used].filter(n => declared.has(n) && !returned.has(n) && !local.has(n))
  assert.deepEqual(missing, [], `樣板用到卻沒回傳：${missing.join('、')}`)
})
