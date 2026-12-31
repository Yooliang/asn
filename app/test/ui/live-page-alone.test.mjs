import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mountComponent } from '../helpers/render.mjs'
import { openPage } from '../helpers/live-page.mjs'

test('掛元件的假畫面還在時不能開真頁面：收尾會拆掉 document，頁面的定時檢查會在測試結束後紅', async () => {
  const probe = mountComponent({ render() { return globalThis.Vue.h('i') } })
  try { await assert.rejects(openPage('pages/list/list.html'), /已經有一個畫面/) } finally { probe.unmount() }
})
