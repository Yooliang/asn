import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const UI = fileURLToPath(new URL('../../ui/', import.meta.url))
const read = f => fs.readFileSync(path.join(UI, f), 'utf8')
const PARTS = ['about-panel', 'account-card', 'ask-box', 'relogin-drawer', 'update-panel']
const LIT = /#[0-9a-fA-F]{3,8}\b|rgba?\([^()]*\)|hsla?\([^()]*\)/g
const withoutComments = s => s.replace(/\/\*[\s\S]*?\*\//g, '')

export function bareColors(css) {
  const out = []
  const re = /([^{}]+)\{([^{}]*)\}/g
  let m
  while ((m = re.exec(withoutComments(css)))) {
    for (const d of m[2].split(';')) {
      const x = /^\s*([\w-]+)\s*:\s*([\s\S]+)$/.exec(d)
      if (!x || x[1].startsWith('--') || /var\(/.test(x[2])) continue
      if (x[1].includes('mask')) continue
      for (const t of x[2].match(LIT) ?? []) out.push(`${m[1].trim().split(',')[0].trim()} { ${x[1]}: ${t} }`)
    }
  }
  return out
}

const defined = () => {
  const root = [...withoutComments(read('themes/base/style.css')).matchAll(/:root\{([^{}]*)\}/g)].flatMap(m => m[1].split(';'))
  return new Map(root.map(d => /^\s*(--col-[\w-]+)\s*:\s*(.+?)\s*$/.exec(d)).filter(Boolean).map(m => [m[1], m[2]]))
}

test('#4420 元件樣式檔的配色宣告不寫死色碼：每個顏色都走 --col- 變數', () => {
  for (const f of PARTS) assert.deepEqual(bareColors(read(`parts/${f}.css`)), [], `${f}.css 有寫死的色碼：新顏色請在 themes/base/style.css 根上加一個 --col- 變數`)
})

test('#4420 用到的 --col- 變數都在基底樣式的根上定義過一次，定義了的也都有人用', () => {
  const defs = defined()
  const used = new Set(PARTS.flatMap(f => [...read(`parts/${f}.css`).matchAll(/var\((--col-[\w-]+)\)/g)].map(m => m[1])))
  assert.deepEqual([...used].filter(n => !defs.has(n)), [], '用了但沒定義')
  assert.deepEqual([...defs.keys()].filter(n => !used.has(n)), [], '定義了但沒人用')
  assert.ok(defs.size >= 30)
  const all = fs.readFileSync(path.join(UI, 'themes/base/style.css'), 'utf8')
  for (const n of defs.keys()) assert.equal(all.split(`${n}:`).length - 1, 1, `${n} 只能定義一次`)
})

test('#4420 三套外觀都不另外定義 --col- 變數：值要換色是下一張的事，這張三外觀零差異', () => {
  for (const f of ['themes/aero/aero.css', 'themes/modern/modern.css', 'themes/line/line.css', 'themes/shared/skin-common.css', 'themes/base/shared-look.css']) assert.equal(read(f).includes('--col-'), false, f)
})

test('#4420 把變數代回原值後，原本的色碼一個都沒變（真資料：這批值取自 main 上的原檔）', () => {
  const defs = defined()
  const back = Object.fromEntries(PARTS.map(f => [f, [...read(`parts/${f}.css`).matchAll(/var\((--col-[\w-]+)\)/g)].map(m => defs.get(m[1]))]))
  assert.deepEqual(back['ask-box'].filter(v => v === '#b3261e').length, 6)
  assert.deepEqual(back['update-panel'], ['#7a9ec4', '#eef5fc', '#d9c26a', '#fff6d6', '#7a9ec4', '#fff', '#c28a00'])
  assert.deepEqual(back['relogin-drawer'], ['rgba(15,30,50,.45)', 'rgba(0,0,0,.25)', '#fff'])
  assert.deepEqual(back['account-card'], ['#9aa5b1'])
  assert.deepEqual(back['about-panel'], ['#6b7a8c', '#6b7a8c'])
  assert.equal(back['ask-box'].length, 19)
})

test('#4420 載入這幾份元件樣式的頁面都載了基底樣式，變數才有值', () => {
  const pages = ['chat/chat.html', 'list/list.html', 'panel/panel.html'].map(p => `pages/${p}`)
  const found = []
  for (const dir of fs.readdirSync(path.join(UI, 'pages'))) for (const file of fs.readdirSync(path.join(UI, 'pages', dir)).filter(x => x.endsWith('.html'))) {
    const html = read(`pages/${dir}/${file}`)
    if (/parts\/(?:about-panel|account-card|ask-box|relogin-drawer|update-panel)\.css/.test(html)) found.push(`pages/${dir}/${file}`)
  }
  assert.ok(found.length >= 1)
  for (const p of found) assert.ok(read(p).includes('themes/base/style.css'), `${p} 用了元件樣式卻沒載基底樣式`)
  for (const p of pages) assert.ok(read(p).includes('themes/base/style.css'), p)
})
