import test from 'node:test'
import assert from 'node:assert/strict'
import { IMG_C, act, backend, mountPane, settle } from '../helpers/saved-loc-pane.mjs'
import { SHARE_FAILED, SHARE_NO_SUPPORT } from '../../ui/lib/photo/photo-inline.mjs'

test('#8259 手機分享附件失敗：代碼和英文不給人看，有白話原因的照原樣，原文留在記錄檔', async t => {
  const info = []
  t.mock.method(console, 'info', (...a) => { info.push(a.join(' ')) })
  const said = async error => {
    const b = backend({ phone: true })
    b.api.share = async () => { throw new Error(error) }
    const m = await mountPane(b, [IMG_C], { phone: true })
    try {
      await m.trigger(act(m, IMG_C, 'share'), 'click')
      await settle(m)
      return m.find('.typing').textContent
    } finally { m.unmount() }
  }
  for (const raw of ['attach_url HTTP 500 internal', 'Permission denied']) {
    const text = await said(raw)
    assert.ok(text.includes(SHARE_FAILED) && !text.includes(raw), text)
    assert.ok(info.splice(0).some(l => l.includes('附件分享失敗') && l.includes(raw)))
  }
  assert.ok((await said(SHARE_NO_SUPPORT)).includes(SHARE_NO_SUPPORT))
})
