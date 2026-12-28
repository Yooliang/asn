import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'

globalThis.Vue = createRequire(import.meta.url)('vue/dist/vue.cjs.prod.js')
const { ChatPane } = await import('../../ui/lib/chat/chatpane.mjs')
const pascal = t => t.replace(/(^|-)([a-z])/g, (_, _d, c) => c.toUpperCase())

function missing(root) {
  const seen = new Set(), out = [], queue = [root]
  while (queue.length) {
    const c = queue.pop()
    if (!c || typeof c !== 'object' || seen.has(c)) continue
    seen.add(c)
    const own = c.components ?? {}
    for (const [, tag] of String(c.template ?? '').matchAll(/<([a-z][a-z0-9]*(?:-[a-z0-9]+)+)[\s/>]/g)) {
      if (!own[tag] && !own[pascal(tag)]) out.push(`${c.name}：${tag}`)
    }
    queue.push(...Object.values(own))
  }
  return { out: [...new Set(out)], count: seen.size }
}

test('#7548 對話區和裡面每一個元件自己帶齊零件：放到 LINE 入口也畫得出圖示，不靠開它的那一頁幫忙掛', () => {
  const { out, count } = missing(ChatPane)
  assert.ok(count > 20, `只走到 ${count} 個元件`)
  assert.deepEqual(out, [])
  assert.deepEqual(missing({ name: 'X', template: '<div><line-icon name="a"></line-icon></div>', components: {} }).out, ['X：line-icon'])
})
