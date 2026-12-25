import { test } from 'node:test'
import assert from 'node:assert/strict'
import { AsnMoreMenu } from '../../ui/lib/core/ui-kit.mjs'
import { mountComponent } from '../helpers/render.mjs'

test('帳號的「⋯」：焦點不在按鈕上，按 Esc 也會收；收了就不再攔', async () => {
  const m = mountComponent(AsnMoreMenu, { items: [{ key: 'a', label: '移除' }] })
  const escape = async () => {
    const e = new m.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
    m.document.body.dispatchEvent(e)
    await m.nextTick()
    return e.defaultPrevented
  }
  try {
    await m.trigger(m.find('.asn-more-btn'), 'click')
    assert.ok(m.find('.asn-more-list'))
    assert.equal(await escape(), true)
    assert.equal(Boolean(m.find('.asn-more-list')), false)
    assert.equal(await escape(), false)
    await m.trigger(m.find('.asn-more-btn'), 'click')
  } finally { m.unmount() }
  assert.equal(await escape(), false)
})
