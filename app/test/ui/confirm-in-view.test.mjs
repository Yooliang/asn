import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mountComponent } from '../helpers/render.mjs'
import { waitFor } from '../helpers/wait-for.mjs'

globalThis.__TAURI__ = { core: { invoke: async cmd => (cmd === 'auth_status' ? { signed_in: true } : cmd === 'autostart_get' ? false : null) } }
const { LogoutPanel } = await import('../../ui/lib/account/login-panel.mjs')
const { UI_KIT } = await import('../../ui/lib/core/ui-kit.mjs')

async function shownInView(fn) {
  const proto = globalThis.window.HTMLElement.prototype
  const had = Object.getOwnPropertyDescriptor(proto, 'scrollIntoView')
  const seen = []
  Object.defineProperty(proto, 'scrollIntoView', { configurable: true, writable: true, value(o) { seen.push([this.className, o]) } })
  try { await fn(seen) } finally { if (had) Object.defineProperty(proto, 'scrollIntoView', had); else delete proto.scrollIntoView }
}

test('按「登出」：確認的三顆按鈕捲進畫面，不用自己往下找', async () => {
  const m = mountComponent(LogoutPanel)
  try {
    const btn = await waitFor(() => m.findAll('.logout-set button').find(b => b.textContent.trim() === '登出'), { what: '登出鈕出現' })
    await shownInView(async seen => {
      await m.trigger(btn, 'click')
      await waitFor(() => seen.length > 0, { what: '捲進畫面' })
      assert.deepEqual(seen, [['logout-ask', { block: 'nearest' }]])
    })
  } finally { m.unmount() }
})

test('共用的確認區塊一出現就捲進畫面；已經看得到就不動（nearest）', async () => {
  const first = mountComponent(UI_KIT.AsnButton)
  try {
    await shownInView(async seen => {
      const m = mountComponent(UI_KIT.AsnConfirm, { text: '要移除嗎？', yes: '移除' })
      try { assert.deepEqual(seen, [['asn-confirm', { block: 'nearest' }]]) } finally { m.unmount() }
    })
  } finally { first.unmount() }
})
