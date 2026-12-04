// #2708 用量列的計時器：伺服端渲染（沒有掛上、也不會卸載）不得留下沒關的計時器，否則整支測試行程結束不了（CI 逾時）。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as Vue from 'vue'
import { renderToString } from 'vue/server-renderer'

globalThis.Vue = Vue
const { ChatPane } = await import('../../ui/lib/chat/chatpane.mjs')

test('伺服端渲染對話框不留下沒關的計時器', async () => {
  const open = new Set()
  const realSet = globalThis.setInterval, realClear = globalThis.clearInterval
  globalThis.setInterval = (...a) => { const t = realSet(...a); open.add(t); return t }
  globalThis.clearInterval = t => { open.delete(t); return realClear(t) }
  try {
    const friend = { id: 'p1', nick: '財務', partnerId: 'P1', status: 'online', kind: 'window' }
    await renderToString(Vue.createSSRApp({ render: () => Vue.h(ChatPane, { friend, log: [], dpMode: 'inline' }) }))
    assert.deepEqual([...open].length, 0, '渲染後不得留下沒關的 setInterval')
  } finally {
    for (const t of open) realClear(t)
    globalThis.setInterval = realSet; globalThis.clearInterval = realClear
  }
})
