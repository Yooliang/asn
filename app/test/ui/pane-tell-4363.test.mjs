import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { mountComponent } from '../helpers/render.mjs'
import { PANE_TELL, usePaneTell } from '../../ui/lib/chat/chatpane/pane-bar.mjs'
import { createTermTell } from '../../ui/pages/list/term-tell.mjs'

const UI = fileURLToPath(new URL('../../ui/', import.meta.url))
const walk = d => fs.readdirSync(d, { withFileTypes: true }).flatMap(e => (e.isDirectory() ? (e.name === 'vendor' ? [] : walk(path.join(d, e.name))) : [path.join(d, e.name)]))
const rel = f => path.relative(UI, f).split(path.sep).join('/')

test('#4363 終端分頁的底部條：封存失敗要真的畫得出來，不是只寫 log', async () => {
  const t = createTermTell({ ref: globalThis.Vue?.ref ?? (v => ({ value: v })) })
  const seen = []
  const Probe = { setup() { const { tell } = usePaneTell(); seen.push(tell); return () => globalThis.Vue.h('i') } }
  const m = mountComponent(Probe, {}, { provide: [[PANE_TELL, t.api]] })
  try {
    assert.equal(t.current(), null)
    seen[0]('archive_failed', { text: '封存沒有成功，請稍後再試' })
    assert.deepEqual(t.current(), { text: '封存沒有成功，請稍後再試', kind: 'fail' })
    seen[0]('archive_done', { text: '已封存' })
    assert.deepEqual(t.current(), { text: '已封存', kind: 'ok' })
  } finally { m.unmount(); t.bar.dispose() }
})

test('#4363 用到 usePaneTell 的元件，放進的每個頁面都要有人接：對話窗格自己接，名單頁在根上接並畫出來', () => {
  const users = walk(UI).filter(f => /\.(mjs|js)$/.test(f) && /usePaneTell\(/.test(fs.readFileSync(f, 'utf8'))).map(rel).sort()
  assert.deepEqual(users, ['lib/chat/actionbar.mjs', 'lib/usage/usage-bar.mjs'], '新增使用 usePaneTell 的元件要回頭確認每個放它的頁面都有出口')
  const homes = walk(UI).filter(f => /\.(html|mjs|js)$/.test(f)).map(f => [rel(f), fs.readFileSync(f, 'utf8')]).filter(([r, s]) => r !== 'lib/chat/actionbar.mjs' && (/<action-bar[\s>]|<usage-bar[\s>]/.test(s)))
  assert.deepEqual(homes.map(([r]) => r).sort(), ['lib/chat/chatpane/template.mjs', 'pages/list/list.html'])
  const list = fs.readFileSync(path.join(UI, 'pages/list/list.js'), 'utf8')
  assert.match(list, /app\.provide\(PANE_TELL, termTell\.api\)\s*\nconst root = app\.mount/, '名單頁在掛載前接上出口')
  const html = fs.readFileSync(path.join(UI, 'pages/list/list.html'), 'utf8')
  const pane = html.slice(html.indexOf('<div class="pane term-pane"'))
  assert.match(pane.slice(0, pane.indexOf('tp-input') > 0 ? pane.indexOf('tp-input') + 2000 : 6000), /<asn-status class="tp-status" v-if="termBarMsg" :kind="termBarMsg\.kind" :text="termBarMsg\.text">/, '終端分頁畫出底部條的訊息')
  const bar = fs.readFileSync(path.join(UI, 'lib/chat/chatpane/pane-bar.mjs'), 'utf8')
  assert.match(bar, /globalThis\.Vue\.provide\(PANE_TELL, \{ tell, untell \}\)/, '對話窗格自己接')
})
